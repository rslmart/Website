"""Merge WSDOT mountain-pass snowfall into the published season map.

One command, standard library only:

    python -m Snow.pipeline.snow --input EXISTING.json --output UPDATED.json

``--current`` is the default. It requests the active season for each of the
five passes. ``--backfill`` requests each pass from its first year of record
through that season. Point ``--input`` at the dataset being updated (the same
path as ``--output`` for a local file). A run writes that output and a
sibling ``meta.json`` when the season records changed. If that snowfall
file is already current and ``meta.json`` is missing or records another
``version``, the run rewrites ``meta.json``. ``--dry-run`` writes nothing.
``--upload`` is required before any S3 or CloudFront call; ``--upload
--dry-run`` without ``--input`` reads the live S3 object and writes nothing.

``handler`` is the AWS Lambda entry (``lambda/template.yaml``). It runs the
same ``--upload`` flow and raises on any ``SnowError``.

``generatedAt`` and ``lastDate`` sit beside the pass map. Season keys stay
years, which is the shape the page already walks. ``lastDate`` is one ISO
date per pass. A failed read, fetch, or validation writes no dataset. The
log records the error unless the run is a dry run. A local run that writes
the snowfall file also refreshes the sibling ``enso.json`` and ``oni.json``;
a NOAA miss is logged and leaves the previous climate files in place.
"""

import argparse
import datetime
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

SOURCE_URL = (
    "https://wsdot.com/Travel/Real-time/Service/api/MountainPass/SnowFallData"
)
USER_AGENT = "makoa-snow-updater/1.0 (+https://makoa.link/Snow)"
WEEKLY_NINO_URL = "https://www.cpc.ncep.noaa.gov/data/indices/wksst9120.for"
ENSO_DISCUSSION_URL = (
    "https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso_advisory/ensodisc.shtml"
)
_WEEK_MONTHS = {
    name: index for index, name in enumerate(
        ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"],
        start=1,
    )
}
DEFAULT_OBJECT_KEY = "snow/pass_snowfall_data.json"
ACCUMULATED_TOLERANCE = 0.05
METADATA_KEYS = ("generatedAt", "lastDate")
RETRYABLE_STATUS = {429, 500, 502, 503, 504}
# A whole season is tens of KB; anything past this is not a season.
MAX_RESPONSE_BYTES = 4 * 1024 * 1024

# name, WSDOT MountainPassId, first season start year.
PASSES = (
    ("Blewett_Pass_US-97", "1", 2005),
    ("Sherman_Pass_SR-20", "9", 2005),
    ("Stevens_Pass_US-2", "10", 2004),
    ("Snoqualmie_Pass_I-90", "11", 1999),
    ("White_Pass_US-12", "12", 2005),
)

MONTHS = {
    "Jan": 1,
    "Feb": 2,
    "Mar": 3,
    "Apr": 4,
    "May": 5,
    "Jun": 6,
    "Jul": 7,
    "Aug": 8,
    "Sep": 9,
    "Oct": 10,
    "Nov": 11,
    "Dec": 12,
}


class SnowError(Exception):
    """A read, fetch, validation, or publish failure."""


def current_season(today=None):
    """WSDOT Year for the active season.

    Season N runs from October N through the following summer, so October
    onward uses the calendar year and earlier months use the previous year.
    """
    today = today or datetime.date.today()
    return today.year if today.month >= 10 else today.year - 1


def season_window(year):
    """First and last date WSDOT files under season ``year``.

    The request boundary above is October, but WSDOT records early snow from
    August of its Year (history has Aug-Sep dates) through the next summer.
    """
    return datetime.date(year, 8, 1), datetime.date(year + 1, 7, 31)


def _enso_phase(anomaly):
    if anomaly >= 0.5:
        return "El Nino"
    if anomaly <= -0.5:
        return "La Nina"
    return "Neutral"


def parse_weekly_nino34(text):
    """Last week in the CPC table: (date, Niño 3.4 SSTA).

    A negative anomaly is glued to the SST (``25.7-0.9``). Niño 3.4 is the
    third pair.
    """
    last = None
    for line in text.splitlines():
        line = line.strip()
        if len(line) < 9 or not line[:2].isdigit():
            continue
        numbers = re.findall(r"-?\d+\.\d", line[9:])
        if len(numbers) < 6:
            continue
        last = (line[:9], float(numbers[5]))
    if last is None:
        raise SnowError("weekly Niño table has no Niño 3.4 row")
    return last


def _week_date(token):
    try:
        return datetime.date(int(token[5:9]), _WEEK_MONTHS[token[2:5]], int(token[:2]))
    except (KeyError, ValueError) as err:
        raise SnowError(f"unreadable Niño week {token}") from err


def parse_enso_discussion(page):
    """Official alert status, issue date, and the synopsis sentence."""
    text = html.unescape(re.sub(r"<[^>]+>", " ", page))
    text = re.sub(r"\s+", " ", text)
    match = re.search(
        r"(\d{1,2} \w+ \d{4})\s+ENSO Alert System Status:\s*(.+?)\s+Synopsis:\s*(.+?\.)",
        text,
    )
    if not match:
        raise SnowError("ENSO discussion has no alert status")
    issued = datetime.datetime.strptime(match.group(1), "%d %B %Y").date()
    return {
        "issued": issued.isoformat(),
        "status": match.group(2).strip(),
        "summary": match.group(3).strip(),
    }


def current_enso(weekly_text, discussion_html):
    token, anomaly = parse_weekly_nino34(weekly_text)
    week = _week_date(token)
    status = parse_enso_discussion(discussion_html)
    return {
        "season": str(current_season(week)),
        "phase": _enso_phase(anomaly),
        "status": status["status"],
        "anomaly": anomaly,
        "week": week.isoformat(),
        "issued": status["issued"],
        "summary": status["summary"],
        "source": "NOAA CPC weekly Niño 3.4 and ENSO Diagnostic Discussion",
    }


def _read_url(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.read().decode("utf-8", errors="replace")
    except urllib.error.URLError as err:
        raise SnowError(f"could not read {url}: {err}") from err


def refresh_enso(directory):
    """Write enso.json beside the snowfall file. A failure does not wipe it."""
    payload = current_enso(_read_url(WEEKLY_NINO_URL), _read_url(ENSO_DISCUSSION_URL))
    write_text(Path(directory) / "enso.json", json.dumps(payload, indent=2) + "\n")
    return payload


def now():
    return datetime.datetime.now(datetime.timezone.utc)


def _stamp(moment):
    return moment.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def years_for(first_year, season, backfill):
    if not backfill:
        return (season,)
    if season < first_year:
        return ()
    return tuple(range(first_year, season + 1))


def request_plan(today, backfill):
    season = current_season(today)
    plan = []
    for name, pass_id, first_year in PASSES:
        for year in years_for(first_year, season, backfill):
            plan.append((name, pass_id, year))
    return season, plan


def _number(value, label):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise SnowError(f"{label} is not a number")
    if value < 0:
        raise SnowError(f"{label} is negative")
    return value


def validate_season(body, pass_name, year, today=None):
    """Reject a bad WSDOT season. An empty list means no data yet.

    Every date must fall in the season's window and, given ``today``, not
    after it.
    """
    if body == []:
        return
    start, end = season_window(year)
    if not isinstance(body, list):
        raise SnowError(f"{pass_name} {year} is not a season list")
    points = []
    seen = set()
    for month_index, month in enumerate(body):
        if not isinstance(month, dict):
            raise SnowError(f"invalid date for {pass_name} {year}")
        name = month.get("month")
        month_num = month.get("monthNum")
        month_year = month.get("year")
        where = f"{pass_name} {year} month {month_index}"
        if name not in MONTHS or month_num != MONTHS[name]:
            raise SnowError(f"invalid date for {where}")
        if isinstance(month_year, bool) or not isinstance(month_year, int):
            raise SnowError(f"invalid date for {where}")
        for field in ("avgNewSnowfallInches", "avgTotalSnowfallInches"):
            if month.get(field) is not None:
                _number(month[field], f"{where} {field}")
        days = month.get("dailySnowFall")
        if not isinstance(days, list):
            raise SnowError(f"invalid date for {where}")
        for day in days:
            if not isinstance(day, dict):
                raise SnowError(f"invalid date for {where}")
            day_num = day.get("day")
            if isinstance(day_num, bool) or not isinstance(day_num, int):
                raise SnowError(f"invalid date for {where}")
            try:
                observed = datetime.date(month_year, MONTHS[name], day_num)
            except ValueError as err:
                raise SnowError(f"invalid date for {where}") from err
            if not start <= observed <= end:
                raise SnowError(f"date {observed} outside season {year} for {pass_name}")
            if today is not None and observed > today:
                raise SnowError(f"future date {observed} for {pass_name} {year}")
            if observed in seen:
                raise SnowError(f"duplicate date {observed} for {pass_name} {year}")
            seen.add(observed)
            accumulated = _number(
                day.get("accumulatedSnowFall"), f"{where} accumulatedSnowFall"
            )
            _number(day.get("newDailySnowFall"), f"{where} newDailySnowFall")
            _number(day.get("totalSnowFall"), f"{where} totalSnowFall")
            points.append((observed, accumulated))
    previous = None
    for observed, accumulated in sorted(points):
        if previous is not None and accumulated < previous - ACCUMULATED_TOLERANCE:
            raise SnowError(
                f"accumulatedSnowFall decreased for {pass_name} {year} on {observed}"
            )
        previous = accumulated


def fetch_season(pass_id, year, retries):
    url = f"{SOURCE_URL}?MountainPassId={pass_id}&Year={year}"
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    attempt = 0
    while True:
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise SnowError(f"response larger than {MAX_RESPONSE_BYTES} bytes")
            try:
                return json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as err:
                raise SnowError(f"corrupt JSON for pass {pass_id} year {year}") from err
        except SnowError:
            raise
        except urllib.error.HTTPError as err:
            if err.code in RETRYABLE_STATUS and attempt < retries:
                time.sleep(min(8, 2**attempt))
                attempt += 1
                continue
            raise SnowError(f"WSDOT HTTP {err.code} for pass {pass_id} year {year}") from err
        except urllib.error.URLError as err:
            if attempt < retries:
                time.sleep(min(8, 2**attempt))
                attempt += 1
                continue
            raise SnowError(
                f"WSDOT request failed for pass {pass_id} year {year}: {err.reason}"
            ) from err


def parse_document(raw):
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as err:
        raise SnowError(f"corrupt JSON: {err}") from err
    if not isinstance(data, dict):
        raise SnowError("corrupt JSON: input must be an object")
    passes = {}
    for key, value in data.items():
        if key in METADATA_KEYS:
            continue
        if not isinstance(value, dict):
            raise SnowError(f"corrupt JSON: {key} is not a pass")
        for season_year, season in value.items():
            if not isinstance(season, list):
                raise SnowError(f"corrupt JSON: {key} {season_year} is not a season list")
        passes[key] = dict(value)
    return passes


def read_local(path):
    if not path.is_file():
        raise SnowError(f"missing input: {path}")
    try:
        return path.read_bytes()
    except OSError as err:
        raise SnowError(f"missing input: {path}: {err}") from err


def aws_clients():
    """S3 and CloudFront clients. Imported only when ``--upload`` is set."""
    try:
        import boto3
    except ImportError as err:
        raise SnowError("boto3 is required for --upload") from err
    return (
        boto3.client("s3", region_name="us-east-1"),
        boto3.client("cloudfront", region_name="us-east-1"),
    )


def _aws_detail(err):
    """The AWS error code alone. Messages and URLs can name the bucket."""
    response = getattr(err, "response", None)
    code = response.get("Error", {}).get("Code", "") if isinstance(response, dict) else ""
    code = str(code)
    return code if re.fullmatch(r"[A-Za-z0-9.]{1,64}", code) else type(err).__name__


def read_s3(bucket, key):
    s3, _cloudfront = aws_clients()
    try:
        obj = s3.get_object(Bucket=bucket, Key=key)
        return obj["Body"].read()
    except Exception as err:
        # from None: the chained error would print the bucket in Lambda logs.
        raise SnowError(f"could not read {key}: {_aws_detail(err)}") from None


def daily_count(season):
    total = 0
    for month in season:
        days = month.get("dailySnowFall") if isinstance(month, dict) else None
        if isinstance(days, list):
            total += len(days)
    return total


def merge_season(stored, incoming):
    """WSDOT's values win for the dates it sends; stored dates it omits stay."""
    merged = [dict(month, dailySnowFall=list(month["dailySnowFall"])) for month in incoming]
    by_month = {(month["year"], month["monthNum"]): month for month in merged}
    sent = {key + (day["day"],) for key, month in by_month.items() for day in month["dailySnowFall"]}
    for month in stored:
        if not isinstance(month, dict):
            continue
        key = (month.get("year"), month.get("monthNum"))
        for day in month.get("dailySnowFall") or []:
            if isinstance(day, dict) and key + (day.get("day"),) not in sent:
                if key not in by_month:
                    by_month[key] = dict(month, dailySnowFall=[])
                    merged.append(by_month[key])
                by_month[key]["dailySnowFall"].append(day)
    return merged


def merge_passes(existing, fetched, today=None):
    """Add fetched seasons. Never delete a season or a stored observation.

    A WSDOT ``[]`` is no data yet: it does not create a season key and it
    does not remove one that is already stored. A season already stored is
    merged date by date and validated again.
    """
    merged = {name: dict(seasons) for name, seasons in existing.items()}
    for name, year, body in fetched:
        if body == []:
            continue
        seasons = merged.setdefault(name, {})
        key = str(year)
        if key in seasons:
            body = merge_season(seasons[key], body)
            validate_season(body, name, year, today)
            for month in body:
                month["dailySnowFall"].sort(key=lambda day: day["day"])
            body.sort(key=lambda month: (month["year"], month["monthNum"]))
        seasons[key] = body
    return merged


def pass_last_date(seasons):
    latest = None
    for season in seasons.values():
        if not isinstance(season, list):
            continue
        for month in season:
            if not isinstance(month, dict):
                continue
            try:
                year = month["year"]
                month_num = month["monthNum"]
            except KeyError:
                continue
            for day in month.get("dailySnowFall") or []:
                if not isinstance(day, dict):
                    continue
                try:
                    observed = datetime.date(int(year), int(month_num), int(day["day"]))
                except (KeyError, TypeError, ValueError):
                    continue
                if latest is None or observed > latest:
                    latest = observed
    if latest is None:
        return None
    return latest.isoformat()


def canonical(passes):
    return json.dumps(passes, sort_keys=True, separators=(",", ":"))


def version_of(passes):
    digest = hashlib.sha256(canonical(passes).encode("utf-8")).hexdigest()
    return f"sha256:{digest}"


def build_document(passes, generated_at):
    last_date = {}
    for name, seasons in passes.items():
        stamp = pass_last_date(seasons)
        if stamp:
            last_date[name] = stamp
    document = {"generatedAt": generated_at, "lastDate": last_date}
    document.update(passes)
    return document


def meta_document(passes, generated_at):
    dates = [stamp for stamp in (pass_last_date(seasons) for seasons in passes.values()) if stamp]
    if not dates:
        raise SnowError("no observation date to record")
    return {
        "source": SOURCE_URL,
        "version": version_of(passes),
        "generatedAt": generated_at,
        "dataThrough": max(dates),
    }


def render(document):
    """JSON text for publication. Infinity/NaN is not JSON: browsers reject it."""
    try:
        return json.dumps(document, indent=4, allow_nan=False) + "\n"
    except ValueError as err:
        raise SnowError(f"refusing to write a non-finite number: {err}") from None


def meta_key_for(object_key):
    parent, _separator, _name = object_key.rpartition("/")
    return f"{parent}/meta.json" if parent else "meta.json"


def _object_headers():
    return {
        "ContentType": "application/json",
        "CacheControl": "max-age=3600",
    }


def _invalidate(cloudfront, distribution_id, key, meta_key):
    cloudfront.create_invalidation(
        DistributionId=distribution_id,
        InvalidationBatch={
            "Paths": {
                "Quantity": 2,
                "Items": ["/" + key, "/" + meta_key],
            },
            "CallerReference": str(time.time_ns()),
        },
    )


def _error_status(err):
    response = getattr(err, "response", None)
    if not isinstance(response, dict):
        return "", None
    code = response.get("Error", {}).get("Code", "")
    status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    return code, status


def _is_missing(err):
    code, status = _error_status(err)
    return status == 404 or code in {"404", "NoSuchKey", "NotFound"}


def _meta_missing(err):
    """meta.json only. Without s3:ListBucket a missing key reads as 403."""
    code, status = _error_status(err)
    return _is_missing(err) or status == 403 or code in {"403", "AccessDenied"}


def _meta_version(text):
    """The ``version`` recorded in meta.json text, or None if unreadable."""
    try:
        meta = json.loads(text)
    except (TypeError, ValueError):
        return None
    return meta.get("version") if isinstance(meta, dict) else None


def _s3_meta_version(s3, bucket, key):
    """meta.json's recorded version; None when it is missing or unreadable."""
    try:
        raw = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
    except Exception as err:
        if _meta_missing(err):
            return None
        raise SnowError(f"could not read {key}: {_aws_detail(err)}") from None
    return _meta_version(raw.decode("utf-8", errors="replace"))


def upload(bucket, key, document_text, meta_text, distribution_id):
    s3, cloudfront = aws_clients()
    meta_key = meta_key_for(key)
    headers = _object_headers()
    try:
        s3.put_object(Bucket=bucket, Key=key, Body=document_text.encode("utf-8"), **headers)
        s3.put_object(Bucket=bucket, Key=meta_key, Body=meta_text.encode("utf-8"), **headers)
        _invalidate(cloudfront, distribution_id, key, meta_key)
    except Exception as err:
        raise SnowError(f"upload failed: {_aws_detail(err)}") from None


def write_text(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    try:
        temporary.write_text(text, encoding="utf-8")
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            temporary.unlink()


def _log_path(args):
    if args.log:
        return args.log
    if args.output:
        return args.output.parent / "snow-update.log"
    return Path("snow-update.log")


def execute(args, log):
    today = args.today or now().date()  # UTC
    backfill = bool(args.backfill)
    if args.upload and not args.dry_run:
        if not args.bucket or not args.distribution_id:
            raise SnowError("--upload needs --bucket and --distribution-id")
    if not args.input and not args.upload:
        raise SnowError("missing input: --input is required")
    if not args.input and not args.bucket:
        raise SnowError("--upload needs --bucket")
    if not args.dry_run and not args.upload and not args.output:
        raise SnowError("--output is required")
    # --upload without --input reads the live object, dry run included.
    raw = read_local(args.input) if args.input else read_s3(args.bucket, args.key)
    existing = parse_document(raw)
    season, plan = request_plan(today, backfill)
    mode = "backfill" if backfill else "current"
    log.append(f"{mode} season {season}: {len(plan)} requests")
    fetched = []
    report = []
    for name, pass_id, year in plan:
        try:
            body = fetch_season(pass_id, year, args.retries)
            validate_season(body, name, year, today)
        except SnowError as err:
            raise SnowError(f"{name} {year}: {err}") from err
        fetched.append((name, year, body))
        days = daily_count(body)
        through = pass_last_date({str(year): body})
        report.append({"pass": name, "year": year, "days": days, "through": through})
        status = f"{days} days through {through}" if days else "no data yet"
        log.append(f"{name} {year}: {status}")
    merged = merge_passes(existing, fetched, today)
    changed = canonical(existing) != canonical(merged)
    generated_at = _stamp(now())
    document = build_document(merged, generated_at)
    render(document)  # Infinity/NaN fails here, before dry run, repair or publish.
    meta = meta_document(merged, generated_at) if changed else None
    log.append("changed" if changed else "unchanged")
    return changed, document, meta, report


def _write_outputs(args, document, meta):
    document_text = render(document)
    meta_text = render(meta)
    try:
        if args.upload:
            upload(args.bucket, args.key, document_text, meta_text, args.distribution_id)
        if args.output:
            write_text(args.output, document_text)
            write_text(args.output.parent / "meta.json", meta_text)
    except SnowError:
        raise
    except OSError as err:
        raise SnowError(f"could not write output: {err}") from err


def _same_file(left, right):
    try:
        return left.resolve() == right.resolve()
    except OSError:
        return False


def _passes(document):
    return {key: value for key, value in document.items() if key not in METADATA_KEYS}


def _local_meta_current(path, version):
    try:
        return _meta_version(path.read_text(encoding="utf-8")) == version
    except OSError:
        return False


def _repair_meta(args, document):
    """Rewrite meta.json when the snowfall destination is already current.

    A failed publish can replace the snowfall file and then die on meta.json,
    or a stale meta.json can sit beside newer data. The next run sees the same
    seasons and would otherwise skip both writes, so it repairs meta.json
    when it is missing or its ``version`` is not this data's. Returns True
    when it wrote one, or on a dry run when it would; a dry run writes nothing.
    """
    passes = _passes(document)
    version = version_of(passes)
    in_place = (
        args.output
        and args.input
        and args.output.is_file()
        and _same_file(args.output, args.input)
    )
    meta_path = args.output.parent / "meta.json" if in_place else None
    if meta_path and not _local_meta_current(meta_path, version):
        if not args.dry_run:
            try:
                write_text(meta_path, render(meta_document(passes, document["generatedAt"])))
            except OSError as err:
                raise SnowError(f"could not write output: {err}") from err
        return True

    # Without --input the snowfall object just read is the one --upload publishes.
    if args.input or not args.upload:
        return False
    s3, cloudfront = aws_clients()
    meta_key = meta_key_for(args.key)
    if _s3_meta_version(s3, args.bucket, meta_key) == version:
        return False
    if args.dry_run:
        return True
    meta_text = render(meta_document(passes, document["generatedAt"]))
    try:
        s3.put_object(
            Bucket=args.bucket,
            Key=meta_key,
            Body=meta_text.encode("utf-8"),
            **_object_headers(),
        )
        _invalidate(cloudfront, args.distribution_id, args.key, meta_key)
    except Exception as err:
        raise SnowError(f"upload failed: {_aws_detail(err)}") from None
    return True


def _refresh_climate(directory, log):
    """Write enso.json and oni.json. A NOAA miss does not touch the snowfall file."""
    try:
        enso = refresh_enso(directory)
        log.append(
            f"enso {enso['season']} {enso['status']} {enso['anomaly']} week {enso['week']}"
        )
    except Exception as err:
        log.append(f"enso not updated: {err}")
    try:
        from Snow.pipeline.oni import refresh_oni

        oni = refresh_oni(directory)
        latest = oni["latest"]
        log.append(
            f"oni {latest['season']} {latest['year']} {latest['value']} fetched {oni['fetchedAt']}"
        )
    except Exception as err:
        log.append(f"oni not updated: {err}")


def run(args, log):
    """The change/repair flow shared by the CLI and the Lambda handler.

    Raises ``SnowError`` on any read, fetch, validation or publish failure.
    """
    changed, document, meta, report = execute(args, log)
    repaired = False
    if changed and not args.dry_run:
        _write_outputs(args, document, meta)
    else:
        # Unchanged: repair meta.json. Dry run: read it too, report, write nothing.
        repaired = _repair_meta(args, document) and not changed
    if args.output and not args.dry_run:
        # The snowfall file is already written. A NOAA miss stays in the log.
        _refresh_climate(args.output.parent, log)
    return {
        "dryRun": bool(args.dry_run),
        "changed": changed,
        "metaRepaired": repaired,
        "generatedAt": document["generatedAt"],
        "passes": report,
    }


def _parser():
    parser = argparse.ArgumentParser(prog="snow")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--current",
        action="store_true",
        help="request the active season for each pass (default)",
    )
    mode.add_argument(
        "--backfill",
        action="store_true",
        help="request every recorded season through the active one",
    )
    parser.add_argument("--input", type=Path, help="existing snowfall JSON to update")
    parser.add_argument("--output", type=Path, help="merged snowfall JSON")
    parser.add_argument("--log", type=Path, help="log file; omitted on --dry-run")
    parser.add_argument("--today", type=datetime.date.fromisoformat)
    parser.add_argument("--dry-run", action="store_true", help="write nothing")
    parser.add_argument(
        "--upload",
        action="store_true",
        help="read and write S3, then invalidate CloudFront",
    )
    parser.add_argument("--bucket")
    parser.add_argument("--key", default=DEFAULT_OBJECT_KEY)
    parser.add_argument("--distribution-id")
    parser.add_argument("--retries", type=int, default=3)
    return parser


def main(argv=None):
    args = _parser().parse_args(argv)
    if args.retries < 0:
        print("--retries must be zero or greater", file=sys.stderr)
        return 1
    log = []
    try:
        run(args, log)
        if args.dry_run:
            return 0
        write_text(_log_path(args), "\n".join(log) + "\n")
    except SnowError as err:
        message = str(err)
        print(message, file=sys.stderr)
        if not args.dry_run:
            log.append(message)
            try:
                write_text(_log_path(args), "\n".join(log) + "\n")
            except OSError as write_err:
                print(f"could not write log: {write_err}", file=sys.stderr)
        return 1
    return 0


def handler(event, context):
    """AWS Lambda entry: the ``--upload`` flow on the live S3 pair.

    ``{"dryRun": true}`` reads the pair, fetches and validates, and returns
    the per-pass result and change decision without any put or
    invalidation. A scheduled event carries no ``dryRun`` and publishes. Any
    ``SnowError`` is raised so the invocation counts in the ``Errors``
    metric. The log goes to stdout (CloudWatch Logs), never a file.
    """
    event = event if isinstance(event, dict) else {}
    dry_run = event.get("dryRun", False)
    if not isinstance(dry_run, bool):
        raise SnowError("dryRun must be true or false")
    bucket = os.environ.get("BUCKET_NAME")
    distribution_id = os.environ.get("DISTRIBUTION_ID")
    if not bucket or not distribution_id:
        raise SnowError("BUCKET_NAME and DISTRIBUTION_ID are required")
    argv = ["--upload", "--bucket", bucket, "--distribution-id", distribution_id]
    args = _parser().parse_args(argv + (["--dry-run"] if dry_run else []))
    log = []
    try:
        result = run(args, log)
    finally:
        for line in log:
            print(line)
    print(json.dumps(result))
    return result


if __name__ == "__main__":
    raise SystemExit(main())
