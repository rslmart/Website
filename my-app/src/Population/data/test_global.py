"""Focused unit tests for the global population asset encoder and aggregation."""
import tempfile
import unittest
from pathlib import Path

import numpy as np

import build_global as build


class GlobalPipelineTests(unittest.TestCase):
    def test_binary_round_trip_sorts_coordinates_and_preserves_zero_nodata(self):
        cells = [[100, 100, 21973.069053364918], [101, 99, None],
                 [100, 99, 0], [99, 99, 1.25]]
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as directory:
            path = Path(directory) / "chunk.bin.gz"
            build.write_chunk(path, 1, 1, 1, cells, halo=True)
            actual = build.read_chunk(path)
        self.assertEqual(actual["cells"], sorted(cells, key=lambda cell: (cell[1], cell[0])))
        self.assertEqual(actual["cells"][0][2], 1.25)
        self.assertEqual(actual["cells"][1][2], 0)
        self.assertIsNone(actual["cells"][2][2])
        self.assertEqual(actual["cells"][3][2], 21973.069053364918)

    def test_chunk_row_ids_match_northern_and_southern_source_frame(self):
        sums = np.ones((1000, 1000), dtype=np.float64)
        masked = np.zeros((1000, 1000), dtype=np.uint8)
        north = build.chunk_entries(sums, masked, 0, 1, 1, 0, 80)
        self.assertEqual(len(north), 10_000)
        self.assertEqual((min(cell[1] for cell in north), max(cell[1] for cell in north)), (8000, 8099))
        south = build.chunk_entries(sums, masked, 0, 18, 1, 0, -90)
        self.assertEqual(len(south), 10_000)
        self.assertEqual((min(cell[1] for cell in south), max(cell[1] for cell in south)), (-9000, -8901))

    def test_aggregation_preserves_unrounded_sums_and_masked_cells(self):
        old_columns, old_x = build.WORLD_COLUMNS, build.X_MIN
        try:
            build.WORLD_COLUMNS, build.X_MIN = 4000, -2000
            data = np.zeros((1000, 4000), dtype=np.float64)
            data[:, 1] = 2.5
            mask = np.zeros(data.shape, dtype=bool)
            mask[0, 0] = True
            sums, missing, cx_start, rows = build.aggregate_row(data, mask, 2)
        finally:
            build.WORLD_COLUMNS, build.X_MIN = old_columns, old_x
        self.assertEqual((rows, cx_start), (500, -1))
        self.assertEqual(sums.shape, (500, 2000))
        self.assertEqual(sums[0, 0], 5)
        self.assertEqual(missing[0, 0], 1)
        self.assertEqual(sums[499, 0], 5)
        self.assertEqual(missing[499, 0], 0)
        self.assertFalse(np.isnan(sums).any())


if __name__ == "__main__":
    unittest.main()
