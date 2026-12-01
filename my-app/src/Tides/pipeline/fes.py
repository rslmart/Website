"""FES2022b Cartesian-grid resampling and browser-texture encoding.

Derived data only: source NetCDF files are never written below public/tides.
The texture stores a 16-bit amplitude and the unit vector of the Greenwich
phase lag. A separate mask prevents interpolation across the non-extrapolated
model's land/no-data cells.
"""

from __future__ import annotations

import lzma
import shutil
from pathlib import Path

import numpy as np
from netCDF4 import Dataset
from PIL import Image

CONSTITUENTS = ("M2", "S2", "N2", "K1", "O1", "P1")
AMPLITUDE_MAX_CM = 2000.0
SOURCE_URL = (
    "https://tds-odatis.aviso.altimetry.fr/thredds/fileServer/"
    "dataset-auxiliary-fes-tide-model/fes2022b/ocean_tide_20241025/"
)


def source_path(name: str) -> str:
    return f"{name.lower()}_fes2022.nc"


def ensure_netcdf(input_dir: Path, scratch_dir: Path, name: str) -> Path:
    """Return a verified NetCDF, decompressing an official .nc.xz if needed."""
    filename = source_path(name)
    direct = input_dir / filename
    if direct.is_file():
        return direct
    compressed = input_dir / f"{filename}.xz"
    if not compressed.is_file():
        raise FileNotFoundError(f"Missing {compressed}")
    scratch_dir.mkdir(parents=True, exist_ok=True)
    output = scratch_dir / filename
    if output.is_file():
        return output
    temporary = output.with_suffix(".nc.part")
    # lzma verifies the xz integrity check while streaming. No raw source is
    # created in the repository or output directory.
    with lzma.open(compressed, "rb") as source, temporary.open("wb") as target:
        shutil.copyfileobj(source, target, length=8 * 1024 * 1024)
    temporary.replace(output)
    return output


def grid_coordinates(resolution: float) -> tuple[np.ndarray, np.ndarray]:
    """Cell-center coordinates, with image rows ordered north to south."""
    if not 0 < resolution <= 90 or not np.isclose(360 / resolution, round(360 / resolution)):
        raise ValueError("Resolution must be positive and divide 360 degrees")
    width = round(360 / resolution)
    height = round(180 / resolution)
    lon = -180.0 + (np.arange(width) + 0.5) * resolution
    lat = 90.0 - (np.arange(height) + 0.5) * resolution
    return lon, lat


def _weights(
    values: np.ndarray, x0: np.ndarray, y0: np.ndarray, fx: np.ndarray, fy: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Bilinearly interpolate complex harmonics using valid corners only.

    Averaging complex amplitudes avoids the 0/360-degree phase seam. A target
    remains masked when none of its four source corners has model coverage;
    no nearest-neighbour extrapolation over land is performed.
    """
    result = np.zeros(x0.shape, dtype=np.complex128)
    coverage = np.zeros(x0.shape, dtype=np.float64)
    for dy, dx, weight in (
        (0, 0, (1 - fx) * (1 - fy)),
        (0, 1, fx * (1 - fy)),
        (1, 0, (1 - fx) * fy),
        (1, 1, fx * fy),
    ):
        corner = values[y0 + dy, x0 + dx]
        valid = np.isfinite(corner)
        w = weight * valid
        result += np.where(valid, corner, 0) * w
        coverage += w
    return result / np.where(coverage > 0, coverage, 1), coverage > 0


def resample_dataset(dataset: Dataset, resolution: float = 0.25, chunk_rows: int = 24):
    """Yield north-to-south chunks of (amplitude_cm, phase_degrees, mask)."""
    required = {"lat", "lon", "amplitude", "phase"}
    if not required.issubset(dataset.variables):
        raise ValueError(f"NetCDF lacks required variables: {sorted(required - set(dataset.variables))}")
    if dataset.variables["amplitude"].units != "cm":
        raise ValueError("Expected FES amplitude units of cm")
    source_lat = np.asarray(dataset.variables["lat"][:], dtype=np.float64)
    source_lon = np.asarray(dataset.variables["lon"][:], dtype=np.float64)
    if source_lat[0] > source_lat[-1]:
        raise ValueError("Expected ascending source latitude")
    if source_lon[0] < 0 or source_lon[-1] > 360:
        raise ValueError("Expected source longitude in [0, 360]")
    lon, lat = grid_coordinates(resolution)
    x = ((lon + 360) % 360 - source_lon[0]) / (source_lon[1] - source_lon[0])
    y = (lat - source_lat[0]) / (source_lat[1] - source_lat[0])
    x0 = np.floor(x).astype(np.int64)
    y0_all = np.floor(y).astype(np.int64)
    fx = x - x0
    fy_all = y - y0_all
    amplitude = dataset.variables["amplitude"]
    phase = dataset.variables["phase"]

    for row0 in range(0, len(lat), chunk_rows):
        row1 = min(row0 + chunk_rows, len(lat))
        # Include both corners for every target in this chunk. Clamping at the
        # South Pole duplicates its final row with zero rather than reading
        # outside the source grid.
        sy0 = max(0, int(y0_all[row1 - 1]) - 1)
        sy1 = min(len(source_lat), int(y0_all[row0]) + 3)
        a = amplitude[sy0:sy1, :]
        p = phase[sy0:sy1, :]
        a = np.ma.filled(a, np.nan).astype(np.float64, copy=False)
        p = np.ma.filled(p, np.nan).astype(np.float64, copy=False)
        radians = np.deg2rad(p)
        values = a * np.exp(1j * radians)
        del a, p, radians

        out_a = np.zeros((row1 - row0, len(lon)), dtype=np.float64)
        out_p = np.zeros_like(out_a)
        out_mask = np.zeros(out_a.shape, dtype=bool)
        for local, target_row in enumerate(range(row0, row1)):
            source_row = min(max(y0_all[target_row], 0), len(source_lat) - 2) - sy0
            source_x = np.minimum(x0, len(source_lon) - 2)
            z, mask = _weights(
                values,
                source_x,
                np.full(len(lon), source_row, dtype=np.int64),
                fx,
                np.full(len(lon), fy_all[target_row]),
            )
            out_a[local] = np.abs(z)
            out_p[local] = np.mod(np.rad2deg(np.angle(z)), 360)
            out_mask[local] = mask & (out_a[local] > 0)
        yield row0, out_a, out_p, out_mask


def encode_texture(amplitude_cm: np.ndarray, phase_deg: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Encode RGBA: amplitude uint16, phase unit vector uint8+uint8."""
    amplitude = np.clip(np.rint(amplitude_cm / AMPLITUDE_MAX_CM * 65535), 0, 65535).astype(np.uint16)
    phase = np.deg2rad(phase_deg)
    rgba = np.zeros((*amplitude.shape, 4), dtype=np.uint8)
    rgba[..., 0] = (amplitude >> 8).astype(np.uint8)
    rgba[..., 1] = (amplitude & 255).astype(np.uint8)
    rgba[..., 2] = np.rint((np.cos(phase) * 0.5 + 0.5) * 255).astype(np.uint8)
    rgba[..., 3] = np.rint((np.sin(phase) * 0.5 + 0.5) * 255).astype(np.uint8)
    rgba[~mask] = 0
    return rgba


def decode_texture(rgba: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return decoded amplitude_cm, cos(phase), sin(phase)."""
    values = np.asarray(rgba, dtype=np.float64)
    amplitude = (values[..., 0] * 256 + values[..., 1]) / 65535 * AMPLITUDE_MAX_CM
    cos_phase = values[..., 2] / 255 * 2 - 1
    sin_phase = values[..., 3] / 255 * 2 - 1
    return amplitude, cos_phase, sin_phase


def save_png(path: Path, rgba: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgba, "RGBA").save(path, format="PNG", optimize=True, compress_level=9)


def bilinear_sample(image: np.ndarray, lon: float, lat: float) -> np.ndarray:
    """Sample a north-up cell-center image using the browser's UV convention."""
    height, width = image.shape[:2]
    x = ((lon + 180) % 360) / 360 * width - 0.5
    y = (90 - lat) / 180 * height - 0.5
    x0 = np.floor(x).astype(int)
    y0 = min(max(np.floor(y).astype(int), 0), height - 2)
    fx = x - x0
    fy = y - y0
    result = np.zeros(image.shape[2:] or (), dtype=np.float64)
    for dy, dx, weight in (
        (0, 0, (1 - fx) * (1 - fy)),
        (0, 1, fx * (1 - fy)),
        (1, 0, (1 - fx) * fy),
        (1, 1, fx * fy),
    ):
        result += image[min(y0 + dy, height - 1), (x0 + dx) % width] * weight
    return result
