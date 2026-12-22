"""Tests for the daily Lambda in data/refreshLatest.py.

run() is tested in this process with a dict store and a stub converter. The
converter itself needs netCDF4, numpy and geopy, which the locked test
environment does not install, so the comparison with the manual build runs in
a subprocess like test_convert_ibtracs.py.
"""

from __future__ import annotations

import gzip
import hashlib
import importlib.util
import io
import json
import subprocess
import urllib.error
from datetime import datetime, timezone
from pathlib import Path

import pytest

DATA_DIR = Path(__file__).resolve().parents[1] / "data"
FIXTURE_NC = Path(__file__).resolve().parent / "fixtures" / "ibtracs_few_storms.nc"


def load_module():
    spec = importlib.util.spec_from_file_location("refreshLatest", DATA_DIR / "refreshLatest.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


refresh = load_module()

SOURCE = refresh.HDF5_MAGIC + b"\0" * refresh.MIN_SOURCE_BYTES
PUBLISHED = {
    "source": "https://example.invalid/IBTrACS.ALL.v04r01.nc",
    "version": "v04r01",
    "generatedAt": "2026-11-17T22:23:54Z",
    "dataThrough": "2026-11-17",
    "minSeason": 1842,
    "maxSeason": 2027,
    "latestTrackPoint": "2026-11-17 00:00:00",
}
NOW = datetime(2026, 12, 22, 18, 0, tzinfo=timezone.utc)


class Store:
    """The bucket as a dict; every put and invalidation is logged in order."""

    def __init__(self, meta):
        self.objects = {refresh.META_KEY: json.dumps(meta).encode("utf-8")}
        self.log = []

    def get(self, key):
        return self.objects[key]

    def put(self, key, body):
        self.objects[key] = body
        self.log.append(("put", key))

    def invalidate(self, paths):
        self.log.append(("invalidate", tuple(paths)))


def built(**changes):
    result = {
        "latest": b"latest",
        "polygons": {
            "hurricane/polygons/live/A-111.json.gz": b"a",
            "hurricane/polygons/live/B-222.json.gz": b"b",
        },
        "storms": 2,
        "earliest": "2024-01-01 00:00:00",
        "fromSeason": 2025,
        "seasonStorms": [117, 105],
        "summary": {"version": "v04r01", "min_season": 2024, "max_season": 2027,
                    "latest_time": "2026-12-13 00:00:00"},
    }
    result.update(changes)
    return result


def run(store, build=None, fetch=lambda: SOURCE, force=False):
    return refresh.run(store, store.invalidate, fetch=fetch, build=build or (lambda body: built()),
                       force=force, now=NOW)


def test_unchanged_source_writes_nothing():
    store = Store({**PUBLISHED, "latestSourceSha256": hashlib.sha256(SOURCE).hexdigest()})

    def never(body):
        raise AssertionError("an unchanged source must not be converted")

    assert run(store, build=never)["changed"] is False
    assert store.log == []
    # force republishes the same source, for example after a converter change.
    assert run(store, force=True)["changed"] is True
    assert store.log[-1][0] == "invalidate"


class Response:
    def __init__(self, body, status=200, length=None):
        self.body, self.status = body, status
        self.headers = {} if length is None else {"Content-Length": str(length)}

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self):
        return self.body


def refused(*args, **kwargs):
    raise urllib.error.HTTPError("https://example.invalid", 503, "unavailable", {}, io.BytesIO())


@pytest.mark.parametrize("opener", [
    refused,
    lambda request, timeout: Response(SOURCE, status=206),
    lambda request, timeout: Response(SOURCE[:-10], length=len(SOURCE)),
    lambda request, timeout: Response(refresh.HDF5_MAGIC + b"\0" * 1000),
    lambda request, timeout: Response(b"<html>" + b"\0" * refresh.MIN_SOURCE_BYTES),
], ids=["http-error", "not-200", "cut-short", "too-small", "not-netcdf"])
def test_bad_download_writes_nothing(opener):
    store = Store(PUBLISHED)
    with pytest.raises(refresh.RefreshError):
        run(store, fetch=lambda: refresh.download(opener=opener))
    assert store.log == []


@pytest.mark.parametrize("changes", [
    {"seasonStorms": [0, 105]},
    {"seasonStorms": [117, 0]},
    {"summary": {**built()["summary"], "latest_time": "2026-11-01 00:00:00"}},
    {"earliest": "2024-08-01 00:00:00"},
], ids=["missing-fromSeason", "missing-current-season", "older-than-published", "misses-fromSeason-start"])
def test_implausible_conversion_writes_nothing(changes):
    store = Store(PUBLISHED)
    with pytest.raises(refresh.RefreshError):
        run(store, build=lambda body: built(**changes))
    assert store.log == []


def test_writes_polygons_then_latest_then_meta_then_invalidates():
    store = Store(PUBLISHED)
    report = run(store)
    assert store.log == [
        ("put", "hurricane/polygons/live/A-111.json.gz"),
        ("put", "hurricane/polygons/live/B-222.json.gz"),
        ("put", "hurricane/latest.json.gz"),
        ("put", "hurricane/meta.json"),
        ("invalidate", ("/hurricane/latest.json.gz", "/hurricane/meta.json")),
    ]
    meta = json.loads(store.objects[refresh.META_KEY])
    # The core's season range and source stay; the new data and hash are added.
    assert meta == {
        **PUBLISHED,
        "generatedAt": "2026-12-22T18:00:00Z",
        "dataThrough": "2026-12-13",
        "latestTrackPoint": "2026-12-13 00:00:00",
        "latestSource": refresh.SOURCE_URL,
        "latestSourceSha256": hashlib.sha256(SOURCE).hexdigest(),
    }
    assert report["changed"] is True and report["dataThrough"] == "2026-12-13"
    # The next run of the same file is a no-op.
    store.log.clear()
    assert run(store)["changed"] is False
    assert store.log == []


def test_s3_store_puts_json_with_a_short_cache(moto_s3):
    moto_s3.create_bucket(Bucket="site")
    store = refresh.S3Store(moto_s3, "site")
    store.put(refresh.LATEST_KEY, b"\x1f\x8bdata")
    head = moto_s3.head_object(Bucket="site", Key=refresh.LATEST_KEY)
    assert head["ContentType"] == "application/json"
    assert head["CacheControl"] == refresh.CACHE_CONTROL
    assert "ContentEncoding" not in head
    assert store.get(refresh.LATEST_KEY) == b"\x1f\x8bdata"
    with pytest.raises(refresh.RefreshError, match="NoSuchKey") as error:
        store.get(refresh.META_KEY)
    assert "site" not in str(error.value)


_RUNNER = """
import json, os, sys
sys.path.insert(0, sys.argv[1])
import convertIbtracsToJson as conv
import refreshLatest
nc, manual, live = sys.argv[2:5]
conv.main(nc, manual)
with open(nc, "rb") as handle:
    built = refreshLatest.convert(handle.read())
for key, data in [(refreshLatest.LATEST_KEY, built["latest"]), *built["polygons"].items()]:
    os.makedirs(os.path.dirname(os.path.join(live, key)), exist_ok=True)
    with open(os.path.join(live, key), "wb") as handle:
        handle.write(data)
print(json.dumps({k: v for k, v in built.items() if k not in ("latest", "polygons")}))
"""


def test_output_matches_the_manual_converter_for_the_same_storms(tmp_path):
    manual, live = tmp_path / "manual", tmp_path / "live"
    command = [
        "uv", "run", "--offline", "--no-project", "--python", "3.14",
        "--with", "netCDF4==1.7.5.1.post1", "--with", "numpy==2.5.5", "--with", "geopy==2.5.0",
        "python", "-c", _RUNNER, str(DATA_DIR), str(FIXTURE_NC), str(manual), str(live),
    ]
    result = subprocess.run(command, cwd=DATA_DIR, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads(result.stdout.strip().splitlines()[-1])

    def load(path):
        return json.loads(gzip.decompress(path.read_bytes()))

    manual_latest = load(manual / "latest.json.gz")
    live_latest = load(live / "hurricane" / "latest.json.gz")
    assert live_latest["fromSeason"] == manual_latest["fromSeason"] == report["fromSeason"]
    assert report["seasonStorms"] == [
        sum(s["season"] == report["fromSeason"] + n for s in manual_latest["storms"]) for n in (0, 1)]
    assert live_latest["storms"], "the fixture has storms from fromSeason on"
    assert any("polygon_key" in entry for entry in live_latest["storms"])
    assert len(live_latest["storms"]) == len(manual_latest["storms"])
    for ours, theirs in zip(live_latest["storms"], manual_latest["storms"]):
        if "polygon_key" in theirs:
            name = ours.pop("polygon_key")
            assert name.startswith(f"live/{theirs.pop('polygon_key')}-")
            assert load(live / "hurricane" / "polygons" / f"{name}.json.gz") == \
                load(manual / "polygons" / f"{name[5:].rsplit('-', 1)[0]}.json.gz")
        assert ours == theirs
