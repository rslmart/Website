#!/usr/bin/env python3
"""Record the pinned CPC ONI excerpt. Maintainer-only.

Fetches https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt and writes
the header, every DJF row from 2000 on (snowfall seasons 1999 onward), the
JFM 2000 control row, and the last 3-month row. The Snow tests read the
committed excerpt. pytest does not collect this file (it is not named
test_*.py) and the suite does not import it.
"""

import urllib.request
from pathlib import Path

SOURCE = "https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt"
OUT = Path(__file__).resolve().parents[1] / "fixtures" / "oni_excerpt.ascii.txt"


def _keep(parts, last):
    if len(parts) < 2 or not parts[1].isdigit():
        return False
    code, year = parts[0], int(parts[1])
    if code == "DJF" and year >= 2000:
        return True
    if (parts[0], parts[1]) == ("JFM", "2000"):
        return True
    return parts[:2] == last


def main():
    with urllib.request.urlopen(SOURCE, timeout=30) as response:
        lines = response.read().decode("utf-8").splitlines()
    data = [line for line in lines[1:] if len(line.split()) >= 2]
    if not data:
        raise SystemExit("ONI table has no rows")
    last = data[-1].split()[:2]
    kept = [lines[0]]
    for line in data:
        if _keep(line.split(), last):
            kept.append(line)
    if not any(line.split()[0] == "DJF" for line in kept[1:]):
        raise SystemExit("missing DJF rows")
    OUT.write_text("\n".join(kept) + "\n")
    print(f"wrote {OUT} ({len(kept) - 1} rows)")


if __name__ == "__main__":
    main()
