#!/usr/bin/env python3
"""Validate decoded browser textures against the official PyFES harmonic sum."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from netCDF4 import Dataset
from PIL import Image
import pyfes

from fes import CONSTITUENTS, bilinear_sample, decode_texture, ensure_netcdf

POINTS = (
    ("North Pacific", -150.0, 35.0),
    ("South Atlantic", -20.0, -35.0),
    ("Indian Ocean", 75.0, -25.0),
    ("Equatorial Pacific", -140.0, 0.0),
)
TIMES = (
    "2024-01-01T00:00:00Z",
    "2026-06-15T06:00:00Z",
    "2026-11-25T00:00:00Z",
)


def source_constituents(dataset: Dataset, lon: float, lat: float) -> tuple[float, float]:
    """Valid-corner bilinear complex interpolation at full source resolution."""
    lons = np.asarray(dataset.variables["lon"][:])
    lats = np.asarray(dataset.variables["lat"][:])
    x = ((lon + 360) % 360) / (lons[1] - lons[0])
    y = (lat - lats[0]) / (lats[1] - lats[0])
    x0 = min(int(np.floor(x)), len(lons) - 2)
    y0 = min(max(int(np.floor(y)), 0), len(lats) - 2)
    fx, fy = x - x0, y - y0
    amplitude = dataset.variables["amplitude"][y0:y0 + 2, x0:x0 + 2]
    phase = dataset.variables["phase"][y0:y0 + 2, x0:x0 + 2]
    a = np.ma.filled(amplitude, np.nan).astype(float)
    p = np.ma.filled(phase, np.nan).astype(float)
    z = a * np.exp(1j * np.deg2rad(p))
    weights = np.array([(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy])
    valid = np.isfinite(z).ravel()
    if not valid.any():
        raise ValueError(f"No source ocean coverage at {lon}, {lat}")
    weights *= valid
    value = np.sum(np.where(valid, z.ravel(), 0) * weights) / weights.sum()
    return float(abs(value)), float(np.rad2deg(np.angle(value)) % 360)


def official_prediction(constituents: dict, iso_time: str, latitude: float, settings) -> float:
    date = np.array([np.datetime64(iso_time.replace("Z", ""))])
    tide, long_period = pyfes.evaluate_tide_from_constituents(
        constituents, date, latitude, settings=settings
    )
    return float(tide[0] + long_period[0])


def official_six_prediction(constituents: dict, iso_time: str) -> float:
    """PyFES prediction from exactly six waves, without minor-wave inference."""
    table = pyfes.wave_table_factory(pyfes.DARWIN, list(constituents))
    amplitude, phase = zip(*(constituents[name] for name in table.constituents))
    wave = (np.asarray(amplitude) * np.exp(1j * np.deg2rad(phase))).reshape((-1, 1))
    date = np.array([np.datetime64(iso_time.replace("Z", ""))])
    return float(table.tide_from_tide_series(
        date, wave, formulae=pyfes.Formulae.SCHUREMAN_ORDER_1
    )[0])


def validate(input_dir: Path, scratch_dir: Path, texture_dir: Path, report_path: Path) -> dict:
    settings = (
        pyfes.FESSettings()
        .with_compute_long_period_equilibrium(False)
        .with_astronomic_formulae(pyfes.Formulae.SCHUREMAN_ORDER_1)
    )
    images = {
        name: np.asarray(Image.open(texture_dir / f"{name.lower()}-elevation.png").convert("RGBA"))
        for name in CONSTITUENTS
    }
    mask = np.asarray(Image.open(texture_dir / "ocean-mask.png").convert("RGBA"))
    sources = {
        name: Dataset(ensure_netcdf(input_dir, scratch_dir, name)) for name in CONSTITUENTS
    }
    cases = []
    try:
        for point_name, lon, lat in POINTS:
            if bilinear_sample(mask, lon, lat)[0] < 127.5:
                raise ValueError(f"Texture mask unexpectedly covers {point_name}")
            samples = []
            texture_constituents = {}
            source_values = {}
            for name in CONSTITUENTS:
                packed = bilinear_sample(images[name], lon, lat)
                amplitude, phase_cos, phase_sin = decode_texture(packed)
                samples.append([float(amplitude), float(phase_cos), float(phase_sin)])
                phase = float(np.rad2deg(np.arctan2(phase_sin, phase_cos)) % 360)
                texture_constituents[name] = (float(amplitude), phase)
                source_values[name] = source_constituents(sources[name], lon, lat)
            for iso_time in TIMES:
                time_ms = int(datetime.fromisoformat(iso_time.replace("Z", "+00:00")).timestamp() * 1000)
                source_cm = official_prediction(source_values, iso_time, lat, settings)
                source_six_cm = official_six_prediction(source_values, iso_time)
                texture_six_cm = official_six_prediction(texture_constituents, iso_time)
                cases.append({
                    "id": f"{point_name} {iso_time}",
                    "point": point_name,
                    "lon": lon,
                    "lat": lat,
                    "time": iso_time,
                    "timeMs": time_ms,
                    "samples": samples,
                    "pyfesSourceCm": source_cm,
                    "pyfesSourceSixCm": source_six_cm,
                    "pyfesTextureSixCm": texture_six_cm,
                })
    finally:
        for dataset in sources.values():
            dataset.close()

    with tempfile.TemporaryDirectory(prefix="tides-validation-") as temporary:
        input_path = Path(temporary) / "cases.json"
        output_path = Path(temporary) / "predictions.json"
        input_path.write_text(json.dumps(cases))
        subprocess.run(
            ["node", str(Path(__file__).with_name("evaluate_elevations.mjs")), str(input_path), str(output_path)],
            check=True,
        )
        predictions = {row["id"]: row["metres"] for row in json.loads(output_path.read_text())}

    for case in cases:
        browser_cm = predictions[case["id"]] * 100
        case["browserCm"] = browser_cm
        case["errorCm"] = browser_cm - case["pyfesSourceCm"]
        case["harmonicErrorCm"] = browser_cm - case["pyfesTextureSixCm"]
        case["gridErrorCm"] = case["pyfesTextureSixCm"] - case["pyfesSourceSixCm"]
        case["omittedInferenceCm"] = case["pyfesSourceCm"] - case["pyfesSourceSixCm"]
        del case["samples"], case["timeMs"]
    maximum = max(abs(case["errorCm"]) for case in cases)
    harmonic_maximum = max(abs(case["harmonicErrorCm"]) for case in cases)
    grid_maximum = max(abs(case["gridErrorCm"]) for case in cases)
    inference_maximum = max(abs(case["omittedInferenceCm"]) for case in cases)
    report = {
        "product": "FES2022b six-constituent ocean-tide elevation",
        "pyfesVersion": pyfes.__version__,
        "settings": "Darwin, SCHUREMAN_ORDER_1, default SPLINE minor-constituent inference, long-period equilibrium off",
        "toleranceCm": 5.0,
        "maxAbsoluteErrorCm": maximum,
        "maxAbsoluteHarmonicErrorCm": harmonic_maximum,
        "maxAbsoluteGridErrorCm": grid_maximum,
        "maxAbsoluteOmittedInferenceCm": inference_maximum,
        "approximation": "The browser sums six waves; official SPLINE inference of additional minor waves is omitted.",
        "passes": maximum <= 5.0,
        "cases": cases,
    }
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2) + "\n")
    print(f"PyFES {pyfes.__version__}: {len(cases)} cases; max error {maximum:.3f} cm; harmonic {harmonic_maximum:.4f} cm; grid {grid_maximum:.4f} cm; omitted inference {inference_maximum:.3f} cm")
    if maximum > 5.0:
        raise SystemExit("Validation exceeds 5 cm; see report for documented spatial/quantization error")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, required=True)
    parser.add_argument("--scratch-dir", type=Path, required=True)
    parser.add_argument("--texture-dir", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    validate(args.input_dir, args.scratch_dir, args.texture_dir, args.report)


if __name__ == "__main__":
    main()
