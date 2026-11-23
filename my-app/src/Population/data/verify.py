"""Check all derived totals independently against the original Seattle raster window."""
import argparse
import gzip
import json
from math import fsum, isclose
from pathlib import Path

import rasterio
from pyproj import Transformer
from rasterio.windows import Window


TOLERANCE = 1e-8  # people, absolute, for float64 summation order


def verify(tile, output):
    with rasterio.open(tile) as source:
        window = Window(300, 300, 300, 200)
        values = source.read(1, window=window)
        valid = source.read_masks(1, window=window) == 255
        assert (valid == (values != -200)).all()
        total = fsum(values[valid])
        # The three southern 100 km cells share fully valid coverage at every scale.
        assert valid[100:, :].all()
        assert all(not valid[:100, col:col+100].all() for col in (0, 100, 200))
        common_total = fsum(values[100:, :].flat)
        project = Transformer.from_crs(source.crs, 4326, always_xy=True)

        # Direct source reads for two coastal situations and a known zero.
        coast = source.read(1, window=Window(450, 378, 2, 2)).tolist()
        assert coast == [[0.0, 14352.589384555817], [121.30077095143497, 7499.178897857666]]
        coastal_count = fsum(value for row in coast for value in row)
        coastal_density = coastal_count / 4
        assert isclose(coastal_count, 21973.069053364918, rel_tol=0, abs_tol=TOLERANCE)
        assert isclose(coastal_density, 5493.267263341229, rel_tol=0, abs_tol=TOLERANCE)
        assert source.read(1, window=Window(456, 365, 1, 1), masked=True).item() == 0
        partial = Window(320, 300, 20, 20)
        partial_values = source.read(1, window=partial)
        assert (source.read_masks(1, window=partial) == 0).sum() == 315
        assert isclose(fsum(partial_values[partial_values >= 0]), 2.288525467738509,
                       rel_tol=0, abs_tol=TOLERANCE)

        print(f"All valid pixels: {total:.12f}; common complete coverage: {common_total:.12f}")
        for size in (1, 2, 5, 10, 20, 50, 100):
            with gzip.open(output / f"{size}km.json.gz", "rt") as asset:
                grid = json.load(asset)
            columns = 300 // size
            rows = 200 // size
            assert grid["columns"] == columns
            assert len(grid["counts"]) == rows * columns
            assert len(grid["rows"]) == rows + 1

            known_counts, hidden_counts, common_counts = [], [], []
            for index, actual in enumerate(grid["counts"]):
                row, col = divmod(index, columns)
                r, c = row * size, col * size
                block = values[r:r+size, c:c+size]
                mask = valid[r:r+size, c:c+size]
                if not mask.all():
                    assert actual is None, (size, row, col)
                    hidden_counts.extend(block[mask])
                    continue
                expected = fsum(block.flat)
                assert actual is not None and isclose(actual, expected, rel_tol=0, abs_tol=TOLERANCE)
                known_counts.append(actual)
                if r >= 100:
                    common_counts.append(actual)

            # Verify conservation both on common coverage and after accounting for
            # real valid population hidden by the incomplete-bin rule at each width.
            assert isclose(fsum(common_counts), common_total, rel_tol=0, abs_tol=TOLERANCE)
            assert isclose(fsum([*known_counts, *hidden_counts]), total, rel_tol=0, abs_tol=TOLERANCE)
            print(f"{size:3} km | {rows * columns - len(known_counts):5} incomplete"
                  f" | complete total {fsum(known_counts):17.9f}"
                  f" | valid population in incomplete cells {fsum(hidden_counts):17.9f}")

            # Check reconstructed corners against a direct projection at an
            # interior column as well as at both map edges.
            for row, (west, east, lat) in enumerate(grid["rows"]):
                for col in (0, columns // 2, columns):
                    x, y = source.transform * (300 + col * size, 300 + row * size)
                    lng_expected, lat_expected = project.transform(x, y)
                    lng = west + (east - west) * col / columns
                    assert abs(lng - lng_expected) < 1e-8
                    assert abs(lat - lat_expected) < 1e-8

            if size == 1:
                assert grid["counts"][65 * columns + 156] == 0
            if size == 2:
                assert isclose(grid["counts"][39 * columns + 75], coastal_count, rel_tol=0,
                               abs_tol=TOLERANCE)
            if size == 20:
                assert grid["counts"][1] is None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tile", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    verify(args.tile, args.output)
