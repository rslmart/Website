import numpy as np
from netCDF4 import Dataset

from fes import (
    AMPLITUDE_MAX_CM,
    bilinear_sample,
    decode_texture,
    encode_texture,
    grid_coordinates,
    resample_dataset,
)


def test_grid_is_global_north_up_cell_centers():
    lon, lat = grid_coordinates(0.25)
    assert (len(lon), len(lat)) == (1440, 720)
    assert lon[[0, -1]].tolist() == [-179.875, 179.875]
    assert lat[[0, -1]].tolist() == [89.875, -89.875]


def test_texture_round_trip_and_phase_vector():
    rgba = encode_texture(
        np.array([[123.45, 0.0]]), np.array([[359.0, 90.0]]), np.array([[True, True]])
    )
    amplitude, cos_phase, sin_phase = decode_texture(rgba)
    assert abs(amplitude[0, 0] - 123.45) < AMPLITUDE_MAX_CM / 65535
    assert np.hypot(cos_phase, sin_phase).max() <= 1.01
    assert cos_phase[0, 0] > 0.99
    assert abs(sin_phase[0, 1] - 1) < 1 / 255


def test_masked_pixels_are_zero():
    rgba = encode_texture(np.array([[100.0]]), np.array([[30.0]]), np.array([[False]]))
    assert not rgba.any()


def test_source_resampling_uses_circular_phase_and_valid_corners(tmp_path):
    path = tmp_path / "synthetic.nc"
    with Dataset(path, "w") as ds:
        ds.createDimension("lat", 7)
        ds.createDimension("lon", 13)
        lat = ds.createVariable("lat", "f8", ("lat",))
        lon = ds.createVariable("lon", "f8", ("lon",))
        amplitude = ds.createVariable("amplitude", "f4", ("lat", "lon"), fill_value=-9999.0)
        phase = ds.createVariable("phase", "f4", ("lat", "lon"), fill_value=-9999.0)
        amplitude.units = "cm"
        phase.units = "degrees"
        lat[:] = np.arange(-90, 91, 30)
        lon[:] = np.arange(0, 361, 30)
        amplitude[:] = 100
        # Values straddle the phase seam; an arithmetic phase mean would be 180.
        phase[:] = np.where((np.arange(13) % 2)[None, :], 359.0, 1.0)
    with Dataset(path) as ds:
        chunks = list(resample_dataset(ds, resolution=90, chunk_rows=1))
    assert [chunk[0] for chunk in chunks] == [0, 1]
    for _, amplitudes, phases, mask in chunks:
        assert mask.all()
        assert np.allclose(amplitudes, 100, atol=0.1)
        angular_error = np.abs((phases + 180) % 360 - 180)
        assert angular_error.max() < 1.0


def test_browser_uv_sampler_wraps_longitude():
    image = np.zeros((2, 4, 1), dtype=np.uint8)
    image[:, 0, 0] = 255
    assert bilinear_sample(image, -180, 0)[0] > 0
    assert bilinear_sample(image, 180, 0)[0] > 0
