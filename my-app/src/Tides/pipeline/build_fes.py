#!/usr/bin/env python3
"""Build the six global FES2022b elevation textures, entirely offline."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

import numpy as np
from netCDF4 import Dataset

from fes import (
    AMPLITUDE_MAX_CM,
    CONSTITUENTS,
    SOURCE_URL,
    encode_texture,
    ensure_netcdf,
    grid_coordinates,
    resample_dataset,
    save_png,
)


def build(input_dir: Path, scratch_dir: Path, output_dir: Path, resolution: float) -> dict:
    started = time.monotonic()
    output_dir.mkdir(parents=True, exist_ok=True)
    lon, lat = grid_coordinates(resolution)
    width, height = len(lon), len(lat)
    mask = np.zeros((height, width), dtype=bool)
    rows = []
    source_files = {}

    for name in CONSTITUENTS:
        path = ensure_netcdf(input_dir, scratch_dir, name)
        print(f"[{name}] reading {path}", flush=True)
        rgba = np.zeros((height, width, 4), dtype=np.uint8)
        constituent_mask = np.zeros((height, width), dtype=bool)
        maximum = 0.0
        with Dataset(path) as dataset:
            if dataset.product_version != "b" or dataset.doi.lower() != "10.24400/527896/a01-2024.004":
                raise ValueError(f"{path} is not FES2022b ocean-tide elevation")
            for row0, amplitude, phase, valid in resample_dataset(dataset, resolution=resolution):
                row1 = min(row0 + amplitude.shape[0], height)
                rgba[row0:row1] = encode_texture(amplitude, phase, valid)
                constituent_mask[row0:row1] = valid
                if valid.any():
                    maximum = max(maximum, float(amplitude[valid].max()))
        if maximum > AMPLITUDE_MAX_CM:
            raise ValueError(f"{name} maximum {maximum:.1f} cm exceeds texture scale")
        save_png(output_dir / f"{name.lower()}-elevation.png", rgba)
        mask |= constituent_mask
        rows.append(
            {
                "name": name,
                "file": f"{name.lower()}-elevation.png",
                "bytes": (output_dir / f"{name.lower()}-elevation.png").stat().st_size,
                "maxResampledAmplitudeCm": round(maximum, 3),
            }
        )
        source_files[name] = hashlib.sha256(path.read_bytes()).hexdigest()
        print(f"[{name}] wrote {rows[-1]['bytes']:,} bytes; max {maximum:.1f} cm", flush=True)

    mask_rgba = np.zeros((height, width, 4), dtype=np.uint8)
    mask_rgba[mask] = (255, 255, 255, 255)
    save_png(output_dir / "ocean-mask.png", mask_rgba)
    metadata = {
        "product": "FES2022b non-extrapolated ocean-tide elevation",
        "doi": "10.24400/527896/A01-2024.004",
        "sourceUrl": SOURCE_URL,
        "sourceChecked": "2026-12-01",
        "grid": {
            "width": width,
            "height": height,
            "resolutionDegrees": resolution,
            "longitudeCenters": [-180 + resolution / 2, 180 - resolution / 2],
            "latitudeCentersNorthToSouth": [90 - resolution / 2, -90 + resolution / 2],
        },
        "encoding": {
            "format": "RGBA8 PNG",
            "amplitude": "R:G uint16, 0..2000 cm",
            "phase": "B:A = (cos(Greenwich phase), sin(Greenwich phase)) mapped from [-1,1] to [0,255]",
            "mask": "ocean-mask.png red channel; all land pixels are zero",
            "amplitudeMaxCm": AMPLITUDE_MAX_CM,
        },
        "resampling": "Bilinear complex amplitude/phase, valid-source-weighted, no land extrapolation",
        "constituents": rows,
        "maskBytes": (output_dir / "ocean-mask.png").stat().st_size,
        "sourceSha256": source_files,
    }
    metadata["textureBytes"] = sum(row["bytes"] for row in rows) + metadata["maskBytes"]
    (output_dir / "elevation-meta.json").write_text(json.dumps(metadata, indent=2) + "\n")
    print(
        f"Built {width}x{height} textures: {metadata['textureBytes']:,} bytes "
        f"in {time.monotonic() - started:.1f}s",
        flush=True,
    )
    return metadata


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, required=True, help="Official .nc.xz or .nc inputs")
    parser.add_argument("--scratch-dir", type=Path, required=True, help="Raw decompression directory outside repo")
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--resolution", type=float, default=0.25)
    args = parser.parse_args()
    metadata = build(args.input_dir, args.scratch_dir, args.output_dir, args.resolution)
    if metadata["textureBytes"] > 12_000_000:
        sys.exit(f"Texture budget exceeded: {metadata['textureBytes']} > 12000000 bytes")


if __name__ == "__main__":
    main()
