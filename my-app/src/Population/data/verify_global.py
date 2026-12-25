"""Independently verify global population assets against GHS-POP source windows."""
import argparse
from collections import defaultdict
from functools import lru_cache
import gzip
import json
import math
from pathlib import Path

import numpy as np
from pyproj import Transformer
import rasterio
from rasterio.windows import Window

from build_global import CHUNK_KM, MIN_ZOOM, PREFIX, SIZES, WORLD_SIZES, X_MIN, Y_TOP, read_chunk

TOLERANCE = 1e-6  # people; permits NumPy vs math.fsum association differences
FORWARD = Transformer.from_crs("EPSG:4326", "ESRI:54009", always_xy=True)
INVERSE = Transformer.from_crs("ESRI:54009", "EPSG:4326", always_xy=True)


def load(path):
    with gzip.open(path, "rt") as source:
        return json.load(source)


def owner(size, cx, cy):
    cells = CHUNK_KM[size] // size
    return math.floor(cx / cells), math.floor(cy / cells)


def chunk_path(output, size, key):
    if size in WORLD_SIZES:
        return output / f"world-{size}km.json.gz"
    return output / f"{size}km" / f"{key[0]}_{key[1]}.bin.gz"


@lru_cache(maxsize=256)
def get_chunk(output, size, key):
    path = chunk_path(output, size, key)
    if size in WORLD_SIZES:
        return load(path)["cells"]
    return read_chunk(path)["cells"] if path.exists() else []


def get_cell(output, size, cx, cy, key=None):
    for record in get_chunk(output, size, key or owner(size, cx, cy)):
        if record[:2] == [cx, cy]:
            return record
    return None


def direct_cell(tiles, size, cx, cy):
    pixels = size * 1000
    x0, x1 = cx * pixels, (cx + 1) * pixels
    y0, y1 = cy * pixels, (cy + 1) * pixels
    values = []
    total = 0
    masked = 0
    first_column = math.floor((x0 - X_MIN) / 1_000_000) + 1
    last_column = math.floor((x1 - 1 - X_MIN) / 1_000_000) + 1
    first_row = math.floor((Y_TOP - y1) / 1_000_000) + 1
    last_row = math.floor((Y_TOP - y0 - 1) / 1_000_000) + 1
    for row in range(first_row, last_row + 1):
        for column in range(first_column, last_column + 1):
            if not (1 <= row <= 18 and 1 <= column <= 36):
                continue
            path = tiles / f"{PREFIX}_R{row}_C{column}.tif"
            if not path.exists():
                continue
            tile_x = X_MIN + (column - 1) * 1_000_000
            tile_y = Y_TOP - (row - 1) * 1_000_000
            left, right = max(x0, tile_x), min(x1, tile_x + 1_000_000)
            bottom, top = max(y0, tile_y - 1_000_000), min(y1, tile_y)
            window = Window((left - tile_x) / 1000, (tile_y - top) / 1000,
                            (right - left) / 1000, (top - bottom) / 1000)
            with rasterio.open(path) as source:
                block = source.read(1, window=window)
                valid = source.read_masks(1, window=window) == 255
            total += block.size
            masked += int((~valid).sum())
            values.extend(block[valid].flat)
    valid_count = total - masked
    count = None
    if valid_count and total == size * size and masked == 0:
        count = math.fsum(values)
    return {"count": count, "validPixels": valid_count, "maskedPixels": masked,
            "sourcePixels": total, "validSum": math.fsum(values)}


def assert_direct(tiles, output, size, cx, cy, label):
    expected = direct_cell(tiles, size, cx, cy)
    actual = get_cell(output, size, cx, cy)
    if expected["validPixels"] == 0:
        assert actual is None, (label, "all-NoData cell should be omitted")
    else:
        assert actual is not None, (label, "missing cell")
        if expected["count"] is None:
            assert actual[2] is None, (label, "expected incomplete coverage")
        else:
            assert actual[2] is not None and math.isclose(
                actual[2], expected["count"], rel_tol=0, abs_tol=TOLERANCE), (
                    label, actual[2], expected["count"])
    return {"label": label, "id": f"{size}km_{cx}_{cy}", "assetCount": None if actual is None else actual[2], **expected}


def lon_ranges(west, east):
    if east - west >= 360:
        return [(-180, 180)]
    start = ((west + 180) % 360) - 180
    remaining = east - west
    result = []
    while remaining > 1e-9:
        length = min(remaining, 180 - start)
        result.append((start, start + length))
        remaining -= length
        start = -180
    return result


def viewport_boxes(west, south, east, north):
    boxes = []
    for lon0, lon1 in lon_ranges(west, east):
        points = []
        for index in range(13):
            fraction = index / 12
            lon = lon0 + (lon1 - lon0) * fraction
            lat = south + (north - south) * fraction
            points.extend([(lon, south), (lon, north), (lon0, lat), (lon1, lat)])
        projected = [FORWARD.transform(lon, lat) for lon, lat in points]
        xs, ys = zip(*projected)
        boxes.append((min(xs), max(xs), min(ys), max(ys)))
    return boxes


def viewport_chunks(output, size, bounds):
    result = {}
    for xmin, xmax, ymin, ymax in viewport_boxes(*bounds):
        pixels = size * 1000
        cells = CHUNK_KM[size] // size
        for x in range(math.floor(math.floor(xmin / pixels) / cells),
                       math.floor(math.floor(xmax / pixels) / cells) + 1):
            for y in range(math.floor(math.floor(ymin / pixels) / cells),
                           math.floor(math.floor(ymax / pixels) / cells) + 1):
                result[(x, y)] = get_chunk(output, size, (x, y))
    return result


def best_overlap(chunks, label):
    occurrences = defaultdict(list)
    for key, cells in chunks.items():
        for record in cells:
            occurrences[tuple(record[:2])].append((key, record))
    duplicate_ids = {cell: places for cell, places in occurrences.items() if len(places) > 1}
    mismatches = []
    for cell, places in duplicate_ids.items():
        counts = {record[2] for _, record in places}
        if len(counts) > 1:
            mismatches.append(cell)
    assert not mismatches, (label, mismatches[:5])
    best = None
    keys = sorted(chunks)
    for left_index, left in enumerate(keys):
        for right in keys[left_index + 1:]:
            left_cells = {tuple(record[:2]): record for record in chunks[left]}
            right_cells = {tuple(record[:2]): record for record in chunks[right]}
            shared = set(left_cells) & set(right_cells)
            if not shared:
                continue
            score = sum(left_cells[cell][2] not in (None, 0) for cell in shared)
            candidate = (len(shared), score, left, right, left_cells, right_cells, shared)
            if best is None or candidate[:2] > best[:2]:
                best = candidate
    assert best, (label, "no adjacent chunks shared a source cell")
    overlap_count, populated, left, right, left_cells, right_cells, shared = best
    union = set(left_cells) | set(right_cells)
    assert len(union) == len(left_cells) + len(right_cells) - len(shared)
    example = sorted(shared, key=lambda cell: (
        left_cells[cell][2] is None, left_cells[cell][2] == 0))[0]
    left_record, right_record = left_cells[example], right_cells[example]
    assert left_record == right_record
    density = None if left_record[2] is None else left_record[2] / 25
    union_records = [left_cells.get(cell, right_cells.get(cell)) for cell in union]
    union_count = math.fsum(record[2] for record in union_records if record[2] is not None)
    raw_count = math.fsum(record[2] for record in [*left_cells.values(), *right_cells.values()]
                          if record[2] is not None)
    if populated:
        assert raw_count > union_count
    return {"label": label, "chunks": [list(left), list(right)],
            "leftCells": len(left_cells), "rightCells": len(right_cells),
            "sharedCells": len(shared), "unionCells": len(union),
            "duplicateIdsAcrossViewport": len(duplicate_ids), "mismatches": len(mismatches),
            "exampleId": f"5km_{example[0]}_{example[1]}",
            "exampleCount": left_record[2], "exampleDensity5km": density,
            "rawCompletePopulation": raw_count, "unionCompletePopulation": union_count,
            "doubleCountedPopulationExcess": raw_count - union_count}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tiles-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    tile_paths = list(args.tiles_dir.glob(f"{PREFIX}_R*_C*.tif"))
    assert len(tile_paths) == 375, len(tile_paths)
    report = {"tileCount": len(tile_paths), "directChecks": [], "overlapChecks": []}
    metadata = json.loads((args.output / "meta.json").read_text())
    assert metadata["tileCount"] == 375 and metadata["overviewSize"] == 200
    for size in SIZES:
        assert metadata["levels"][str(size)]["chunkKm"] == CHUNK_KM[size]
        assert metadata["levels"][str(size)]["minZoom"] == MIN_ZOOM[size]
    report["world"] = {}
    for size in WORLD_SIZES:
        path = chunk_path(args.output, size, None)
        payload = load(path)
        ids = {tuple(cell[:2]) for cell in payload["cells"]}
        assert payload["size"] == size and len(ids) == len(payload["cells"]), path
        assert path.stat().st_size <= 1024 * 1024, path
        report["world"][str(size)] = {"bytes": path.stat().st_size, "cells": len(ids)}
    chunk_files = defaultdict(int)
    for path in args.output.rglob("*.bin.gz"):
        payload = read_chunk(path)
        size = int(path.parent.name.removesuffix("km"))
        chunk = list(map(int, path.name.split(".")[0].split("_")))
        assert payload["size"] == size and payload["chunk"] == chunk, path
        assert all(count is None or (math.isfinite(count) and count >= 0)
                   for _, _, count in payload["cells"]), path
        chunk_files[str(size)] += 1
    assert set(chunk_files) == {str(size) for size in SIZES if size not in WORLD_SIZES}
    report["chunkFiles"] = dict(chunk_files)
    report["totalAssetBytes"] = sum(path.stat().st_size for path in args.output.rglob("*.gz"))
    assert report["totalAssetBytes"] <= 1024 ** 3, report["totalAssetBytes"]

    # A fully valid global 100 km square in the original Puget Sound crop.
    common = assert_direct(args.tiles_dir, args.output, 100, -97, 55, "Puget common coverage")
    assert common["count"] is not None and common["sourcePixels"] == 10_000
    conservation = {}
    for size in SIZES[:-1]:
        cells = []
        for cy in range(5500 // size, 5600 // size):
            for cx in range(-9700 // size, -9600 // size):
                record = get_cell(args.output, size, cx, cy)
                assert record is not None and record[2] is not None, (size, cx, cy, record)
                cells.append(record[2])
        assert len(cells) == (100 // size) ** 2
        assert math.isclose(math.fsum(cells), common["count"], rel_tol=0, abs_tol=TOLERANCE)
        conservation[str(size)] = {"cells": len(cells), "population": math.fsum(cells)}
    report["conservation"] = conservation

    # Original coastal pixels in global-grid alignment, a valid zero and NoData.
    report["directChecks"].append(assert_direct(args.tiles_dir, args.output, 2, -4796, 2810, "Seattle coast"))
    report["directChecks"].append(assert_direct(args.tiles_dir, args.output, 1, -9585, 5634, "Puget valid zero"))
    assert report["directChecks"][-1]["assetCount"] == 0
    report["directChecks"].append(assert_direct(args.tiles_dir, args.output, 20, -486, 284, "Pacific NoData"))
    assert report["directChecks"][-1]["assetCount"] is None
    assert report["directChecks"][-1]["validPixels"] > 0

    # Tile seams, dense city, high latitude within Web Mercator, and both dateline sides.
    report["directChecks"].append(assert_direct(args.tiles_dir, args.output, 200, -1, 27, "R4_C18/C19 seam"))
    for label, lon, lat, size in [("Tokyo", 139.7, 35.7, 5), ("Lisbon", -9, 39, 5),
                                  ("Svalbard", 20, 80, 10), ("Fiji east", 179.95, -16.85, 5),
                                  ("Fiji west", -179.95, -16.85, 5)]:
        x, y = FORWARD.transform(lon, lat)
        report["directChecks"].append(assert_direct(
            args.tiles_dir, args.output, size, math.floor(x / (size * 1000)),
            math.floor(y / (size * 1000)), label))

    for label in ("Svalbard", "Fiji east", "Fiji west"):
        assert next(case for case in report["directChecks"] if case["label"] == label)["validPixels"] > 0

    for label, bounds in [("Tokyo", (138, 34, 142, 38)), ("Lisbon", (-11, 37, -7, 41)),
                          ("Fiji antimeridian east", (170, -25, 180, -10)),
                          ("Fiji antimeridian west", (-180, -25, -170, -10)),
                          ("NZ antimeridian east", (170, -45, 180, -35)),
                          ("NZ antimeridian west", (-180, -45, -170, -35))]:
        chunks = viewport_chunks(args.output, 5, bounds)
        nonempty = sum(bool(cells) for cells in chunks.values())
        record = {"label": label, "requestedChunks": len(chunks), "nonemptyChunks": nonempty,
                  "uniqueCells": len({tuple(cell[:2]) for cells in chunks.values() for cell in cells})}
        if label.startswith("NZ antimeridian west") and nonempty == 0:
            # JRC publishes no land tile for this open-ocean hemisphere/range.
            record["sourceCoverage"] = "No published land tile intersects this open-ocean range"
        else:
            record.update(best_overlap(chunks, label))
        report["overlapChecks"].append(record)
    assert next(r for r in report["overlapChecks"] if r["label"] == "Fiji antimeridian west")["uniqueCells"] > 0
    assert next(r for r in report["overlapChecks"] if r["label"] == "Fiji antimeridian east")["uniqueCells"] > 0

    report["viewportBudgets"] = []
    for label, bounds in [("Tokyo", (139, 35, 141, 37)), ("Lisbon", (-10, 38, -8, 40)),
                          ("NZ antimeridian", (170, -42, 190, -38))]:
        for size in (5, 10, 20, 50, 100):
            chunks = viewport_chunks(args.output, size, bounds)
            requests = len(chunks)
            bytes_ = sum(chunk_path(args.output, size, key).stat().st_size
                         for key in chunks if chunk_path(args.output, size, key).exists())
            if requests <= 8 and bytes_ <= 1024 * 1024:
                break
        assert 0 < requests <= 8 and 0 < bytes_ <= 1024 * 1024, (label, size, requests, bytes_)
        report["viewportBudgets"].append({"label": label, "requestedSize": 5,
                                          "displayedSize": size, "requests": requests, "bytes": bytes_})

    report["status"] = "PASS"
    args.report.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"status": report["status"], "tileCount": len(tile_paths),
                      "directChecks": len(report["directChecks"]),
                      "overlapChecks": [{key: value for key, value in case.items()
                                         if key in ("label", "sharedCells", "uniqueCells", "sourceCoverage")}
                                        for case in report["overlapChecks"]],
                      "viewportBudgets": report["viewportBudgets"]}, indent=2))


if __name__ == "__main__":
    main()
