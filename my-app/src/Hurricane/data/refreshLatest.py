"""Refresh the Hurricane page's newest storms from IBTrACS last3years.

The daily Lambda (../lambda/template.yaml) runs handler(). It reads the
published hurricane/meta.json, downloads IBTrACS.last3years.v04r01.nc and
compares its SHA-256 with the one meta.json recorded on the last publish. The
same file publishes nothing. A new file is converted with the manual build's
own code (convertIbtracsToJson.read_storms and split_storms) and published:

    hurricane/polygons/live/<key>-<hash>.json.gz  wind polygons, first
    hurricane/latest.json.gz  the newest seasons (fromSeason on)
    hurricane/meta.json       last, with the new dataThrough and source hash

then /hurricane/latest.json.gz and /hurricane/meta.json are invalidated.

latest.json.gz follows the manual build's rule (latest_document): every storm
from the season before dataThrough's year on. Late-year storms therefore stay
fresh through the next year, and NOAA's later revisions of them (best-track
finalization) come through too. The page takes those seasons from this file
alone and older seasons from core.json.gz, because NOAA re-issues a storm's
id when it finalizes the track. Changes to older seasons wait for a manual
core rebuild.

Polygon files are named by their content, so a browser still holding an older
latest.json.gz loads the polygons that match it. They are never overwritten
or deleted, need no invalidation, and stay apart from the core's polygons/.

Nothing is published when the download fails, is cut short, is under
MIN_SOURCE_BYTES or is not a NetCDF4 file, or when the converted file has
fewer than MIN_SEASON_STORMS storms in fromSeason or none in the next season,
runs through an earlier date than the published data, or does not reach back to the start of fromSeason.

Local run, with a folder standing in for the bucket (it must already hold
hurricane/meta.json) and CloudFront invalidations printed:
    uv run --with netCDF4==1.7.5.1.post1 --with numpy==2.5.5 --with geopy==2.5.0 \\
        python refreshLatest.py --local DIR [--source FILE.nc] [--force]
"""
import argparse
import hashlib
import http.client
import json
import os
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timezone

SOURCE_URL = (
    "https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/"
    "v04r01/access/netcdf/IBTrACS.last3years.v04r01.nc"
)
USER_AGENT = "hurricane-data-refresh/1.0"
LATEST_KEY = "hurricane/latest.json.gz"
META_KEY = "hurricane/meta.json"
# polygon_key is the file name under hurricane/polygons/ that the page loads.
POLYGON_PREFIX = "hurricane/polygons/"
LIVE_DIR = "live/"
# The real file is about 1.5 MB. A completed season has had 88 or more storms
# since 1980, and fromSeason is always complete.
MIN_SOURCE_BYTES = 500_000
MIN_SEASON_STORMS = 60
HDF5_MAGIC = b"\x89HDF\r\n\x1a\n"
CACHE_CONTROL = "public, max-age=3600"
INVALIDATE = ["/" + LATEST_KEY, "/" + META_KEY]


class RefreshError(Exception):
    pass


def download(url=SOURCE_URL, opener=urllib.request.urlopen):
    """The source bytes. Raises unless the response is complete and plausible."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with opener(request, timeout=120) as response:
            status = response.status
            length = response.headers.get("Content-Length")
            body = response.read()
    except (OSError, http.client.HTTPException) as err:
        raise RefreshError(f"download failed: {err!r}") from None
    if status != 200:
        raise RefreshError(f"download failed: HTTP {status}")
    if length is not None and int(length) != len(body):
        raise RefreshError(f"download cut short: {len(body)} of {length} bytes")
    return check_source(body)


def check_source(body):
    """The body, if it is big enough and a NetCDF4 (HDF5) file."""
    if len(body) < MIN_SOURCE_BYTES:
        raise RefreshError(f"download too small: {len(body)} bytes")
    if not body.startswith(HDF5_MAGIC):
        raise RefreshError("download is not a NetCDF4 file")
    return body


def convert(body):
    """Convert source bytes as the manual build does. Returns a dict with the
    latest.json.gz bytes, {object key: polygon gzip bytes} for its storms, the
    file's earliest track point, fromSeason, the storm counts of that season
    and the next, and the read_storms summary.
    """
    import convertIbtracsToJson as conv  # numpy and netCDF4 load only here

    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "last3years.nc")
        with open(path, "wb") as handle:
            handle.write(body)
        storms, summary = conv.read_storms(path)
    entries, polygon_lists = conv.split_storms(storms)
    document = conv.latest_document(entries, summary["latest_time"])
    polygons = {}
    for entry in document["storms"]:
        key = entry.get("polygon_key")
        if key is None:
            continue
        data, _raw = conv.gzip_json(polygon_lists[key])
        name = f"{LIVE_DIR}{key}-{hashlib.sha256(data).hexdigest()[:12]}"
        entry["polygon_key"] = name
        polygons[f"{POLYGON_PREFIX}{name}.json.gz"] = data
    latest, _raw = conv.gzip_json(document)
    return {
        "latest": latest,
        "polygons": polygons,
        "storms": len(document["storms"]),
        "earliest": min(entry["points"]["date_time"][0] for entry in entries),
        "fromSeason": document["fromSeason"],
        "seasonStorms": [sum(e["season"] == document["fromSeason"] + n for e in entries) for n in (0, 1)],
        "summary": summary,
    }


def run(store, invalidate, fetch=download, build=convert, force=False, now=None):
    """One refresh. store has get(key) -> bytes and put(key, bytes);
    invalidate takes CloudFront paths. Returns a report dict."""
    published = json.loads(store.get(META_KEY))
    body = fetch()
    digest = hashlib.sha256(body).hexdigest()
    report = {"sourceBytes": len(body), "sourceSha256": digest}
    if not force and published.get("latestSourceSha256") == digest:
        return {**report, "changed": False}

    built = build(body)
    summary = built["summary"]
    data_through = summary["latest_time"].split(" ")[0]
    completed, current = built["seasonStorms"]
    if completed < MIN_SEASON_STORMS or not current:
        raise RefreshError(f"only {completed} and {current} storms in seasons from {built['fromSeason']}")
    if data_through < published.get("dataThrough", ""):
        raise RefreshError(f"source runs through {data_through}, before the published {published['dataThrough']}")
    # The page takes fromSeason on from this file alone, so the file must
    # reach back to that season's start (southern seasons start in July).
    season_start = f"{built['fromSeason'] - 1}-07-01"
    if built["earliest"] > season_start:
        raise RefreshError(f"source starts {built['earliest'][:10]}, after {season_start}")

    moment = now or datetime.now(timezone.utc)
    meta = dict(published)
    meta.update({
        "version": summary["version"],
        "generatedAt": moment.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "dataThrough": data_through,
        "minSeason": min(published.get("minSeason", summary["min_season"]), summary["min_season"]),
        "maxSeason": max(published.get("maxSeason", summary["max_season"]), summary["max_season"]),
        "latestTrackPoint": summary["latest_time"],
        "latestSource": SOURCE_URL,
        "latestSourceSha256": digest,
    })
    # Polygons first and meta.json last: each file published only names files
    # that are already there.
    for key, data in built["polygons"].items():
        store.put(key, data)
    store.put(LATEST_KEY, built["latest"])
    store.put(META_KEY, (json.dumps(meta, indent=2) + "\n").encode("utf-8"))
    invalidate(INVALIDATE)
    return {**report, "changed": True, "fromSeason": built["fromSeason"], "storms": built["storms"],
            "polygonFiles": len(built["polygons"]), "latestBytes": len(built["latest"]),
            "dataThrough": data_through}


class S3Store:
    def __init__(self, s3, bucket):
        self.s3, self.bucket = s3, bucket

    def get(self, key):
        try:
            return self.s3.get_object(Bucket=self.bucket, Key=key)["Body"].read()
        except Exception as err:
            raise RefreshError(f"could not read {key}: {_aws_code(err)}") from None

    def put(self, key, body):
        try:
            self.s3.put_object(Bucket=self.bucket, Key=key, Body=body,
                               ContentType="application/json", CacheControl=CACHE_CONTROL)
        except Exception as err:
            raise RefreshError(f"could not write {key}: {_aws_code(err)}") from None


def _aws_code(err):
    """The AWS error code, never the bucket name."""
    response = getattr(err, "response", None)
    if isinstance(response, dict):
        return response.get("Error", {}).get("Code", "") or type(err).__name__
    return type(err).__name__


def cloudfront_invalidator(cloudfront, distribution_id):
    def invalidate(paths):
        cloudfront.create_invalidation(
            DistributionId=distribution_id,
            InvalidationBatch={
                "Paths": {"Quantity": len(paths), "Items": paths},
                "CallerReference": str(time.time_ns()),
            },
        )
    return invalidate


def handler(event, context):
    """Lambda entry. {"force": true} republishes an unchanged source, for
    example after the converter code changed. Errors raise, so the run counts
    as failed; the next daily run tries again."""
    event = event if isinstance(event, dict) else {}
    force = event.get("force", False)
    if not isinstance(force, bool):
        raise RefreshError("force must be true or false")
    bucket = os.environ.get("BUCKET_NAME")
    distribution_id = os.environ.get("DISTRIBUTION_ID")
    if not bucket or not distribution_id:
        raise RefreshError("BUCKET_NAME and DISTRIBUTION_ID are required")
    import boto3

    store = S3Store(boto3.client("s3"), bucket)
    invalidate = cloudfront_invalidator(boto3.client("cloudfront"), distribution_id)
    result = run(store, invalidate, force=force)
    print(json.dumps(result))
    return result


class LocalStore:
    """A folder standing in for the bucket, for local runs."""

    def __init__(self, root):
        self.root = root

    def get(self, key):
        with open(os.path.join(self.root, key), "rb") as handle:
            return handle.read()

    def put(self, key, body):
        path = os.path.join(self.root, key)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as handle:
            handle.write(body)
        print(f"put {key} ({len(body)} bytes)")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--local", required=True, help="folder standing in for the bucket")
    parser.add_argument("--source", help="a downloaded last3years .nc instead of fetching it")
    parser.add_argument("--force", action="store_true", help="publish even if the source is unchanged")
    args = parser.parse_args(argv)
    fetch = download
    if args.source:
        def fetch():
            with open(args.source, "rb") as handle:
                return check_source(handle.read())
    result = run(LocalStore(args.local), lambda paths: print(f"invalidate {paths}"),
                 fetch=fetch, force=args.force)
    print(json.dumps(result))


if __name__ == "__main__":
    main(sys.argv[1:])
