"""Build the seven Seattle/Puget Sound grids from the pinned JRC tile."""
import argparse
import gzip
from hashlib import file_digest
import json
from pathlib import Path
import sys
from datetime import datetime, timezone

import numpy as np
from pyproj import CRS, Transformer
import rasterio
from rasterio.enums import MaskFlags
from rasterio.windows import Window

SIZES = (1, 2, 5, 10, 20, 50, 100)
TILE = "GHS_POP_E2020_GLOBE_R2023A_54009_1000_V1_0_R4_C9"
TILE_SHA256 = "8682a8c25cd34b9b4029a7baf7c00700719521e2af87648929ffb4b629e568f8"
SOURCE = "https://data.jrc.ec.europa.eu/dataset/2ff68a52-5b5b-4a22-8f40-c41da8332cfe"
COPYRIGHT = "© European Union, 1995–2026"
NOTICE = "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_54009_1000/V1-0/tiles/copyright.txt"
# The JRC tile starts at (-10041000, 6000000). The window and all bins
# are aligned to that source origin, also a corner of the global 100 km lattice.
WINDOW = Window(col_off=300, row_off=300, width=300, height=200)


def read_window(path):
    with path.open("rb") as source:
        if file_digest(source, "sha256").hexdigest() != TILE_SHA256:
            raise ValueError(f"Expected the pinned {TILE}.tif")
    with rasterio.open(path) as src:
        if (src.crs.to_authority(), src.res, src.nodata, src.mask_flag_enums[0]) != (
            ("ESRI", "54009"), (1000, 1000), -200, [MaskFlags.nodata]
        ):
            raise ValueError("Unexpected source projection, grid or mask")
        counts = src.read(1, window=WINDOW, masked=True)
        valid = counts.compressed()
        if counts.shape != (200, 300) or not np.all(np.isfinite(valid) & (valid >= 0)):
            raise ValueError("Unexpected window shape or population values")
        return counts, src.window_transform(WINDOW)


def make_grid(counts, transform, size):
    rows, columns = (length // size for length in counts.shape)
    blocks = counts.reshape(rows, size, columns, size)
    incomplete = np.ma.getmaskarray(blocks).any(axis=(1, 3))
    totals = blocks.filled(0).sum(axis=(1, 3), dtype=np.float64).astype(object)
    totals[incomplete] = None

    # Inverse Mollweide latitude depends only on y. At a given y, longitude
    # is linear in x within this region. Two endpoints encode each vertex row.
    y = transform.f - np.arange(rows + 1) * size * 1000
    inverse = Transformer.from_crs(CRS.from_authority("ESRI", 54009), 4326, always_xy=True)
    west, lat = inverse.transform(np.full_like(y, transform.c), y)
    east, _ = inverse.transform(np.full_like(y, transform.c + columns * size * 1000), y)
    return {
        "rows": np.stack((west, east, lat), axis=1).round(8).tolist(),
        "columns": columns,
        "counts": totals.ravel().tolist(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tile", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--log", required=True, type=Path)
    args = parser.parse_args()

    counts, transform = read_window(args.tile)
    mask = np.ma.getmaskarray(counts)
    log = [
        f"{TILE} sha256 {TILE_SHA256}",
        f"Source window {WINDOW}; origin {transform.c:g}, {transform.f:g}",
        f"{mask.sum()} NoData; {np.count_nonzero(counts.compressed() == 0)} valid zeros",
    ]
    outputs = {}
    for size in SIZES:
        grid = make_grid(counts, transform, size)
        encoded = json.dumps(grid, separators=(",", ":"), allow_nan=False).encode()
        blob = gzip.compress(encoded, mtime=0)
        outputs[f"{size}km.json.gz"] = blob
        log.append(f"{size:3} km | {len(grid['counts']):6} cells | {len(blob):7} gzip bytes")

    metadata = {
        "source": SOURCE,
        "version": TILE,
        "sourceSha256": TILE_SHA256,
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "dataThrough": "2020",
        "copyright": COPYRIGHT,
        "license": "https://creativecommons.org/licenses/by/4.0/",
        "reuseNotice": NOTICE,
        "changes": "Cropped to Puget Sound, aggregated to seven equal-area grid widths, "
                   "and transformed cell corners to WGS84 for display.",
    }
    outputs["meta.json"] = (json.dumps(metadata, indent=2) + "\n").encode()
    args.output.mkdir(parents=True, exist_ok=True)
    for name, blob in outputs.items():
        (args.output / name).write_bytes(blob)
    args.log.write_text("\n".join(log) + "\n")
    print("\n".join(log))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(str(error))
