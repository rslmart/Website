"""Build global GHS-POP 2020 world files and overlapping viewport chunks.

One 1,000 km source row is held in memory at a time. Cells use the global
ESRI:54009 1 km lattice; counts are summed before display projection. A final
one-cell halo duplicates edge cells so independently loaded viewport chunks
exercise stable IDs and browser-side deduplication.
"""
import argparse
from datetime import datetime, timezone
import gzip
import json
import math
from pathlib import Path
import re
import struct
import time

import numpy as np
import rasterio
from rasterio.enums import MaskFlags

SIZES = (1, 2, 5, 10, 20, 50, 100, 200)
CHUNK_KM = {1: 100, 2: 200, 5: 500, 10: 1000, 20: 1000,
            50: 200000, 100: 200000, 200: 200000}
MIN_ZOOM = {1: 10.5, 2: 9, 5: 7, 10: 5.5, 20: 4.5,
            50: 3, 100: 2, 200: 0}
WORLD_SIZES = (50, 100, 200)  # One file each, small enough to load whole.
PREFIX = "GHS_POP_E2020_GLOBE_R2023A_54009_1000_V1_0"
SOURCE = "https://data.jrc.ec.europa.eu/dataset/2ff68a52-5b5b-4a22-8f40-c41da8332cfe"
NOTICE = ("https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/"
          "GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_54009_1000/"
          "V1-0/tiles/copyright.txt")
TILE_RE = re.compile(rf"{PREFIX}_R(\d+)_C(\d+)\.tif$")
X_MIN = -18_041_000
Y_TOP = 9_000_000
ROW_PIXELS = 1000
WORLD_COLUMNS = 36_082  # Five eastern-edge tiles extend 82 km past the regular frame.


def encode_json(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False).encode()


def write_gzip(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    blob = gzip.compress(encode_json(value), mtime=0)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_bytes(blob)
    temporary.replace(path)
    return len(blob)


def write_world(output, size, cells):
    return write_gzip(output / f"world-{size}km.json.gz", {
        "size": size, "cells": sorted(cells, key=lambda cell: (cell[1], cell[0])),
    })


def write_chunk(path, size, chunk_x, chunk_y, cells, halo):
    """Write presence/incomplete bitsets followed by exact little-endian counts."""
    chunk_cells = CHUNK_KM[size] // size
    margin = 1 if halo else 0
    dimension = chunk_cells + 2 * margin
    bit_bytes = (dimension * dimension + 7) // 8
    presence = bytearray(bit_bytes)
    incomplete = bytearray(bit_bytes)
    counts = []
    for cx, cy, count in sorted(cells, key=lambda cell: (cell[1], cell[0])):
        x = cx - chunk_x * chunk_cells + margin
        y = cy - chunk_y * chunk_cells + margin
        assert 0 <= x < dimension and 0 <= y < dimension, (path, cx, cy)
        index = y * dimension + x
        bit = 1 << (index % 8)
        assert not presence[index // 8] & bit, (path, cx, cy, "duplicate")
        presence[index // 8] |= bit
        if count is None:
            incomplete[index // 8] |= bit
        else:
            counts.append(count)
    header = struct.pack("<4siiIII", b"GHS1", chunk_x, chunk_y, size, chunk_cells, int(halo))
    raw = header + presence + incomplete + struct.pack(f"<{len(counts)}d", *counts)
    path.parent.mkdir(parents=True, exist_ok=True)
    blob = gzip.compress(raw, mtime=0)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_bytes(blob)
    temporary.replace(path)
    return len(blob)


def read_chunk(path):
    raw = gzip.decompress(path.read_bytes())
    magic, chunk_x, chunk_y, size, chunk_cells, halo = struct.unpack_from("<4siiIII", raw)
    if magic != b"GHS1" or halo not in (0, 1):
        raise ValueError(f"Unexpected chunk header: {path}")
    margin = halo
    dimension = chunk_cells + 2 * margin
    bit_bytes = (dimension * dimension + 7) // 8
    presence = raw[24:24 + bit_bytes]
    incomplete = raw[24 + bit_bytes:24 + 2 * bit_bytes]
    counts_offset = 24 + 2 * bit_bytes
    cells = []
    complete = 0
    for index in range(dimension * dimension):
        if not presence[index // 8] & (1 << (index % 8)):
            continue
        x, y = index % dimension, index // dimension
        cx = chunk_x * chunk_cells - margin + x
        cy = chunk_y * chunk_cells - margin + y
        if incomplete[index // 8] & (1 << (index % 8)):
            count = None
        else:
            count = struct.unpack_from("<d", raw, counts_offset + 8 * complete)[0]
            complete += 1
        cells.append([cx, cy, count])
    if counts_offset + 8 * complete != len(raw):
        raise ValueError(f"Truncated or trailing chunk data: {path}")
    return {"size": size, "chunk": [chunk_x, chunk_y], "cells": cells}


def read_source_row(tiles_dir, row):
    data = np.zeros((ROW_PIXELS, WORLD_COLUMNS), dtype=np.float64)
    mask = np.ones((ROW_PIXELS, WORLD_COLUMNS), dtype=bool)
    names = []
    for column in range(1, 37):
        stem = f"{PREFIX}_R{row}_C{column}"
        path = tiles_dir / f"{stem}.tif"
        if not path.exists():
            continue
        with rasterio.open(path) as source:
            expected = (("ESRI", "54009"), (1000.0, 1000.0), -200.0)
            actual = (source.crs.to_authority(), source.res, source.nodata)
            expected_shape = (1000, 1082 if column == 36 else 1000)
            if actual != expected or source.shape != expected_shape:
                raise ValueError(f"Unexpected source grid: {path.name}: {actual} {source.shape}")
            if source.mask_flag_enums[0] != [MaskFlags.nodata]:
                raise ValueError(f"Unexpected source mask: {path.name}")
            if (source.transform.c, source.transform.f) != (
                    X_MIN + (column - 1) * 1_000_000,
                    Y_TOP - (row - 1) * 1_000_000):
                raise ValueError(f"Unexpected source origin: {path.name}")
            values = source.read(1)
            valid = source.read_masks(1) != 0
            sample = values[valid]
            if not np.all(np.isfinite(sample) & (sample >= 0)):
                raise ValueError(f"Invalid population values: {path.name}")
            start_column = (column - 1) * 1000
            target = (slice(None), slice(start_column, start_column + source.width))
            data[target] = np.where(valid, values, 0)
            mask[target] = ~valid
        names.append(stem)
    return data, mask, names


def aggregate_row(data, mask, size):
    """Return row-major complete sums and masked-pixel counts on global cells."""
    pixels = size * 1000
    cx_start = math.floor(X_MIN / pixels)
    left = int((X_MIN - cx_start * pixels) / 1000)
    x_end = X_MIN + WORLD_COLUMNS * 1000
    cx_end = math.ceil(x_end / pixels)
    right = int((cx_end * pixels - x_end) / 1000)
    if left or right:
        data = np.pad(data, ((0, 0), (left, right)))
        mask = np.pad(mask, ((0, 0), (left, right)), constant_values=True)
    rows = 1000 // size
    columns = cx_end - cx_start
    shape = (rows, size, columns, size)
    sums = data.reshape(shape).sum(axis=(1, 3), dtype=np.float64)
    if size == 1:
        masked = mask.astype(np.uint8)
    else:
        masked = mask.reshape(shape).sum(axis=(1, 3), dtype=np.int32)
    return sums, masked, cx_start, rows


def chunk_entries(sums, masked, cx_start, row, size, chunk_x, chunk_y):
    rows, columns = sums.shape
    cy_start = (9 - row) * 1000 // size
    chunk_cells = CHUNK_KM[size] // size
    cx0, cx1 = chunk_x * chunk_cells, (chunk_x + 1) * chunk_cells
    cy0, cy1 = chunk_y * chunk_cells, (chunk_y + 1) * chunk_cells
    col0, col1 = max(cx0, cx_start) - cx_start, min(cx1, cx_start + columns) - cx_start
    # Array rows run north to south; source-grid cy runs south to north.
    array_row_for = lambda cy: cy_start + rows - 1 - cy
    r0, r1 = array_row_for(min(cy1, cy_start + rows) - 1), array_row_for(max(cy0, cy_start)) + 1
    if col0 >= col1 or r0 >= r1 or col0 < 0 or r0 < 0:
        return []
    entries = []
    for local_row in range(r0, r1):
        cy = cy_start + rows - 1 - local_row
        for local_column in range(col0, col1):
            missing = int(masked[local_row, local_column])
            valid = size * size - missing
            if valid == 0:
                continue
            count = None if missing else float(sums[local_row, local_column])
            entries.append([cx_start + local_column, cy, count])
    return entries


def primary_path(root, size, chunk_x, chunk_y):
    return root / "primary" / f"{size}km" / f"{chunk_x}_{chunk_y}.bin.gz"


def add_halos(root, output, size, stats):
    paths = sorted((root / "primary" / f"{size}km").glob("*.bin.gz"))
    chunk_cells = CHUNK_KM[size] // size
    final_bytes = 0
    final_cells = 0
    for path in paths:
        chunk_x, chunk_y = map(int, path.stem.split(".")[0].split("_"))
        cx0, cx1 = chunk_x * chunk_cells, (chunk_x + 1) * chunk_cells
        cy0, cy1 = chunk_y * chunk_cells, (chunk_y + 1) * chunk_cells
        cells = {}
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                neighbor = primary_path(root, size, chunk_x + dx, chunk_y + dy)
                if not neighbor.exists():
                    continue
                for cx, cy, count in read_chunk(neighbor)["cells"]:
                    if cx0 - 1 <= cx < cx1 + 1 and cy0 - 1 <= cy < cy1 + 1:
                        cells[(cx, cy)] = [cx, cy, count]
        ordered = sorted(cells.values(), key=lambda cell: (cell[1], cell[0]))
        final_bytes += write_chunk(output / f"{size}km" / path.name, size,
                                   chunk_x, chunk_y, ordered, halo=True)
        final_cells += len(ordered)
    stats["files"] = len(paths)
    stats["bytesWithHalos"] = final_bytes
    stats["cellsWithHalos"] = final_cells


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tiles-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    expected = {int(match.group(1)): [] for path in args.tiles_dir.glob("*.tif")
                if (match := TILE_RE.fullmatch(path.name))}
    for path in args.tiles_dir.glob("*.tif"):
        if match := TILE_RE.fullmatch(path.name):
            expected[int(match.group(1))].append(path.name)
    if set(expected) != set(range(1, 19)) or sum(map(len, expected.values())) != 375:
        raise ValueError(f"Expected all 375 source tiles across 18 rows; found {sum(map(len, expected.values()))}")

    started = time.monotonic()
    generated = datetime.now(timezone.utc).isoformat(timespec="seconds")
    world = {size: [] for size in WORLD_SIZES}
    stats = {str(size): {"cells": 0, "zero": 0, "incomplete": 0} for size in SIZES}
    for row in range(1, 19):
        row_started = time.monotonic()
        data, mask, names = read_source_row(args.tiles_dir, row)
        print(f"row {row:2}/18: {len(names):2} tiles", flush=True)
        for size in SIZES:
            sums, masked, cx_start, rows = aggregate_row(data, mask, size)
            cy_start = (9 - row) * 1000 // size
            chunk_cells = CHUNK_KM[size] // size
            cx_end = cx_start + sums.shape[1]
            for chunk_y in range(math.floor(cy_start / chunk_cells),
                                 math.floor((cy_start + rows - 1) / chunk_cells) + 1):
                for chunk_x in range(math.floor(cx_start / chunk_cells),
                                     math.floor((cx_end - 1) / chunk_cells) + 1):
                    entries = chunk_entries(sums, masked, cx_start, row, size, chunk_x, chunk_y)
                    if not entries:
                        continue
                    level = stats[str(size)]
                    level["cells"] += len(entries)
                    level["zero"] += sum(cell[2] == 0 for cell in entries)
                    level["incomplete"] += sum(cell[2] is None for cell in entries)
                    if size in WORLD_SIZES:
                        world[size].extend(entries)
                    else:
                        level["primaryBytes"] = level.get("primaryBytes", 0) + write_chunk(
                            primary_path(args.scratch, size, chunk_x, chunk_y),
                            size, chunk_x, chunk_y, entries, halo=False)
        del data, mask, sums, masked
        print(f"  {time.monotonic() - row_started:.1f}s; total {time.monotonic() - started:.1f}s", flush=True)

    for size in SIZES:
        if size in WORLD_SIZES:
            stats[str(size)]["bytes"] = write_world(args.output, size, world[size])
        else:
            add_halos(args.scratch, args.output, size, stats[str(size)])
    total_bytes = sum(level.get("bytes", 0) + level.get("bytesWithHalos", 0) for level in stats.values())
    metadata = {
        "format": 2, "year": 2020, "source": SOURCE, "product": "GHS-POP R2023A E2020 V1.0",
        "copyright": "© European Union, 1995–2026",
        "license": "https://creativecommons.org/licenses/by/4.0/", "reuseNotice": NOTICE,
        "changes": "Aggregated unrounded counts on the native equal-area lattice; projected corners for display; omitted all-NoData cells; added one-cell chunk halos.",
        "grid": "ESRI:54009 World Mollweide; 1 km source pixels; global cell IDs floor(x/width), floor(y/width)",
        "generatedAt": generated, "tileCount": 375, "overviewSize": 200,
        "levels": {str(size): {"chunkKm": CHUNK_KM[size], "minZoom": MIN_ZOOM[size]} for size in SIZES},
    }
    (args.output / "meta.json").write_text(json.dumps(metadata, indent=2) + "\n")
    report = {
        "generatedAt": generated, "elapsedSeconds": round(time.monotonic() - started, 3),
        "tileCount": 375, "totalAssetBytes": total_bytes, "levels": stats,
    }
    args.report.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"elapsedSeconds": report["elapsedSeconds"],
                      "totalAssetBytes": total_bytes}))


if __name__ == "__main__":
    main()
