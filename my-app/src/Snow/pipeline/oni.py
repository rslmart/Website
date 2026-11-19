"""Build public/snow/oni.json from the CPC Oceanic Niño Index table.

    python -m Snow.pipeline.oni --output public/snow/oni.json

Snowfall season S is the ANOM on the DJF row whose year is S+1. The
``latest`` block is the last 3-month row in the file (ASO, for example),
which exists before that winter's DJF does. ``fetchedAt`` is the UTC date
of the read. The page loads the file at runtime.

Standard library only. A failed read does not replace an existing file.
"""

import argparse
import datetime
import json
import sys
from pathlib import Path

from Snow.pipeline.snow import SnowError, _read_url, write_text

ONI_URL = "https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt"
# Snoqualmie's first recorded season. Earlier DJF rows are not charted.
FIRST_SEASON = 1999
_CODES = frozenset({
    "DJF", "JFM", "FMA", "MAM", "AMJ", "MJJ",
    "JJA", "JAS", "ASO", "SON", "OND", "NDJ",
})


def enso_strength(anomaly):
    """Same cuts as SnowPage.jsx: weak / moderate / strong / very strong.

    1.0 is moderate and 1.5 is strong, so CPC −1.47 and +1.47 are moderate.
    """
    magnitude = abs(anomaly)
    if magnitude < 0.5:
        return ""
    if magnitude < 1.0:
        return "weak"
    if magnitude < 1.5:
        return "moderate"
    if magnitude < 2.0:
        return "strong"
    return "very strong"


def _parse_rows(text):
    rows = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) != 4 or parts[0] not in _CODES:
            continue
        try:
            year = int(parts[1])
            anomaly = float(parts[3])
        except ValueError:
            continue
        rows.append({"code": parts[0], "year": year, "anom": anomaly})
    if not rows:
        raise SnowError("ONI table has no seasons")
    return rows


def oni_document(text, fetched_at):
    """Season map, latest 3-month row, and the as-of date. No network."""
    rows = _parse_rows(text)
    seasons = {}
    for row in rows:
        if row["code"] != "DJF":
            continue
        season = row["year"] - 1
        if season < FIRST_SEASON:
            continue
        seasons[str(season)] = row["anom"]
    seasons = {key: seasons[key] for key in sorted(seasons, key=int)}
    last = rows[-1]
    return {
        "seasons": seasons,
        "latest": {
            "season": last["code"],
            "value": last["anom"],
            "year": last["year"],
        },
        "fetchedAt": fetched_at,
    }


def _dumps(document):
    return json.dumps(document, indent=2) + "\n"


def refresh_oni(directory, text=None, fetched_at=None):
    """Write oni.json beside the snowfall file. A failure leaves the old one."""
    if text is None:
        text = _read_url(ONI_URL)
    if fetched_at is None:
        fetched_at = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    document = oni_document(text, fetched_at)
    write_text(Path(directory) / "oni.json", _dumps(document))
    return document


def main(argv=None):
    parser = argparse.ArgumentParser(prog="snow-oni")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--input", type=Path, help="recorded oni.ascii.txt; default fetches CPC")
    parser.add_argument("--fetched-at", help="ISO date stored as fetchedAt (default: today UTC)")
    args = parser.parse_args(argv)
    if args.fetched_at:
        try:
            datetime.date.fromisoformat(args.fetched_at)
        except ValueError:
            print("--fetched-at must be YYYY-MM-DD", file=sys.stderr)
            return 1
        fetched_at = args.fetched_at
    else:
        fetched_at = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    try:
        text = args.input.read_text(encoding="utf-8") if args.input else _read_url(ONI_URL)
        document = oni_document(text, fetched_at)
    except (OSError, SnowError) as err:
        print(str(err), file=sys.stderr)
        return 1
    write_text(args.output, _dumps(document))
    latest = document["latest"]
    print(
        f"oni {len(document['seasons'])} seasons, "
        f"latest {latest['season']} {latest['year']} {latest['value']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
