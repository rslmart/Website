"""Download the 375 published GHS-POP 2020 source tiles, safely and resumably."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import zipfile

BASE = ("https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/"
        "GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_54009_1000/V1-0/tiles")
PREFIX = "GHS_POP_E2020_GLOBE_R2023A_54009_1000_V1_0"
NAME_RE = re.compile(rf"{PREFIX}_R\d+_C\d+\.zip")


def valid_archive(path, stem):
    try:
        with zipfile.ZipFile(path) as zf:
            return zf.testzip() is None and f"{stem}.tif" in zf.namelist()
    except (OSError, zipfile.BadZipFile):
        return False


def extract_tif(archive, stem, tif):
    with zipfile.ZipFile(archive) as zf:
        temporary = tif.with_suffix(".tif.tmp")
        with zf.open(f"{stem}.tif") as source, temporary.open("wb") as target:
            while chunk := source.read(1024 * 1024):
                target.write(chunk)
    os.replace(temporary, tif)


def download_one(name, directory, retries):
    stem = name[:-4]
    tif = directory / f"{stem}.tif"
    if tif.exists() and tif.stat().st_size > 0:
        return {"tile": stem, "status": "reused-tif", "bytes": 0}
    archive = directory / name
    legacy = directory / "R3_C6.zip" if stem.endswith("_R3_C6") else None
    if legacy and legacy.exists() and not archive.exists():
        archive = legacy
    if archive.exists() and valid_archive(archive, stem):
        extract_tif(archive, stem, tif)
        return {"tile": stem, "status": "reused-archive", "bytes": 0}

    # Resume a partial download. A corrupt trial archive is replaced only after
    # the new file has passed ZIP integrity and member checks.
    part = directory / f"{name}.part"
    destination = legacy if legacy else directory / name
    for attempt in range(retries + 1):
        before = part.stat().st_size if part.exists() else 0
        command = [
            "curl", "-fL", "--fail", "--retry", "2", "--retry-delay", "2",
            "--connect-timeout", "30", "--max-time", "300", "-C", "-",
            f"{BASE}/{name}", "-o", str(part),
        ]
        result = subprocess.run(command, stdout=subprocess.DEVNULL,
                                stderr=subprocess.PIPE, text=True)
        if result.returncode == 0 and valid_archive(part, stem):
            downloaded = max(0, part.stat().st_size - before)
            extract_tif(part, stem, tif)
            os.replace(part, destination)
            return {"tile": stem, "status": "downloaded", "bytes": downloaded}
        if attempt == retries:
            detail = result.stderr[-500:] if result.returncode else "invalid ZIP"
            raise RuntimeError(f"{name}: {detail}")
    raise AssertionError("unreachable")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tiles-dir", type=Path, required=True)
    parser.add_argument("--tile-list", type=Path, required=True,
                        help="Newline-delimited ZIP names captured from the JRC index")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--retries", type=int, default=4)
    parser.add_argument("--log", type=Path, required=True)
    args = parser.parse_args()
    names = sorted(set(args.tile_list.read_text().split()))
    if len(names) != 375 or any(not NAME_RE.fullmatch(name) for name in names):
        raise ValueError(f"Expected the 375 named JRC tiles, found {len(names)}")
    args.tiles_dir.mkdir(parents=True, exist_ok=True)
    started = datetime.now(timezone.utc)
    records = []
    with ThreadPoolExecutor(max_workers=max(1, min(args.workers, 8))) as pool:
        futures = {pool.submit(download_one, name, args.tiles_dir, args.retries): name
                   for name in names}
        for future in as_completed(futures):
            record = future.result()
            records.append(record)
            if len(records) % 20 == 0 or len(records) == len(names):
                print(f"{len(records)}/{len(names)} tiles ready", flush=True)
    report = {
        "startedAt": started.isoformat(timespec="seconds"),
        "finishedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "tileCount": len(records),
        "downloadedBytesThisRun": sum(r["bytes"] for r in records),
        "statuses": {status: sum(r["status"] == status for r in records)
                     for status in sorted({r["status"] for r in records})},
        "records": sorted(records, key=lambda r: r["tile"]),
    }
    args.log.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({key: value for key, value in report.items() if key != "records"}))


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError) as error:
        sys.exit(str(error))
