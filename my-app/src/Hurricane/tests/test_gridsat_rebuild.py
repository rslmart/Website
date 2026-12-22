"""Offline fake-S3 tests for rebuild_manifest and related fixes."""

from __future__ import annotations

import gzip
import importlib.util
import json
import math
import os
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import pytest

HURRICANE_DIR = Path(__file__).resolve().parents[1]
PUBLIC_HURRICANE = HURRICANE_DIR.parents[1] / "public" / "hurricane"
STORMS_PATH = PUBLIC_HURRICANE / "core.json.gz"
SCRIPT = HURRICANE_DIR / "data" / "buildGridsatWindow.py"


@pytest.fixture(scope="module")
def gridsat():
    spec = importlib.util.spec_from_file_location("buildGridsatWindow_rebuild", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _write_storms(path: Path, payload):
    """Write {sid: {..., track_points}} in the core.json.gz layout."""
    storms = [
        {**{k: v for k, v in storm.items() if k != "track_points"}, "points": {
            name: [point[name] for point in storm["track_points"]]
            for name in ("date_time", "latitude", "longitude")
        }}
        for storm in payload.values()
    ]
    with gzip.open(path, "wb") as handle:
        handle.write(json.dumps({"storms": storms}).encode("utf-8"))


def _one_storm(sid, when, lat, lon):
    return {
        sid: {
            "id": sid,
            "name": "TEST",
            "track_points": [{
                "date_time": when,
                "latitude": lat,
                "longitude": lon,
            }],
        }
    }


class FakePage(dict):
    pass


class FakePaginator:
    def __init__(self, pages):
        self.pages = pages

    def paginate(self, **kwargs):
        return iter(self.pages)


class FakeClient:
    def __init__(self, pages):
        self.pages = pages

    def get_paginator(self, name):
        assert name == "list_objects_v2"
        return FakePaginator(self.pages)


def _make_args(gridsat, tmp_path, storms_path, extra=None):
    argv = [
        "--rebuild-manifest",
        "--dates", "1992-09-25",
        "--out", str(tmp_path / "out"),
        "--storms", str(storms_path),
    ]
    if extra:
        argv.extend(extra)
    args = gridsat.parse_args(argv)
    return args


def _published_key(rel):
    return "hurricane-gridsat/" + rel


def test_rebuild_multipage_listing(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    sid = "1992269S05087"
    when = "1992-09-25 00:00:00"
    stamp = "199209250000"
    rel = f"{sid}/{stamp}.jpg"
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, _one_storm(sid, when, -5.0, 88.0))
    # two pages, with the required object only on the later page
    pages = [
        {"Contents": []},
        {"Contents": [{"Key": _published_key(rel)}]},
    ]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    body = json.loads((out / "manifest.json").read_text())
    assert body["hours"][f"GRIDSAT-B1.1992.09.25.00.v02r01.nc"]["status"] == "uploaded"
    assert body["hours"][f"GRIDSAT-B1.1992.09.25.00.v02r01.nc"]["frames"] == [rel]


def test_rebuild_all_present_vs_one_missing(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    sid1 = "1992269S05087"
    sid2 = "1992268N11193"
    when1 = "1992-09-25 00:00:00"
    when2 = "1992-09-25 03:00:00"
    rel1 = f"{sid1}/199209250000.jpg"
    rel2 = f"{sid2}/199209250300.jpg"
    payload = {}
    payload.update(_one_storm(sid1, when1, -5.0, 88.0))
    payload.update(_one_storm(sid2, when2, 12.5, 186.0))
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, payload)
    # only rel1 published
    pages = [{"Contents": [{"Key": _published_key(rel1)}]}]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    body = json.loads((out / "manifest.json").read_text())
    h1 = "GRIDSAT-B1.1992.09.25.00.v02r01.nc"
    h2 = "GRIDSAT-B1.1992.09.25.03.v02r01.nc"
    assert body["hours"][h1]["status"] == "uploaded"
    assert h2 not in body["hours"]


def test_rebuild_all_polar(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    sid = "1992269S05087"
    when = "1992-09-25 00:00:00"
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, _one_storm(sid, when, 80.0, 88.0))
    pages = [{"Contents": []}]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    body = json.loads((out / "manifest.json").read_text())
    h = "GRIDSAT-B1.1992.09.25.00.v02r01.nc"
    assert body["hours"][h]["status"] == "empty"
    assert body["hours"][h]["frames"] == []


def test_rebuild_mixed_polar_croppable(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    sid1 = "1992269S05087"
    sid2 = "1992268N11193"
    when = "1992-09-25 00:00:00"
    payload = {}
    payload.update(_one_storm(sid1, when, 80.0, 88.0))
    payload.update(_one_storm(sid2, when, -5.0, 88.0))
    # same hour for both -> need one storm with two track points same hour? _one_storm one point.
    # Build manually: two sids same hour
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, payload)
    rel2 = f"{sid2}/199209250000.jpg"
    pages = [{"Contents": [{"Key": _published_key(rel2)}]}]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    body = json.loads((out / "manifest.json").read_text())
    h = "GRIDSAT-B1.1992.09.25.00.v02r01.nc"
    assert body["hours"][h]["status"] == "uploaded"
    assert body["hours"][h]["frames"] == [rel2]


def test_rebuild_preserves_existing_records(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    sid = "1992269S05087"
    when = "1992-09-25 00:00:00"
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, _one_storm(sid, when, -5.0, 88.0))
    h = "GRIDSAT-B1.1992.09.25.00.v02r01.nc"
    existing_record = {"status": "complete", "source": "nodd", "frames": ["x.jpg"]}
    (out / "manifest.json").write_text(json.dumps({"hours": {h: existing_record}}) + "\n")
    pages = [{"Contents": []}]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    body = json.loads((out / "manifest.json").read_text())
    assert body["hours"][h] == existing_record


def test_rebuild_repeated_sid(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    sid = "REPEATSID"
    # repeated storm id: first croppable, later polar
    point = {"date_time": ["1992-09-25 00:00:00"], "longitude": [88.0]}
    first = {"id": sid, "points": {**point, "latitude": [-5.0]}}
    later = {"id": sid, "points": {**point, "latitude": [80.0]}}
    storms = tmp_path / "storms.json.gz"
    with gzip.open(storms, "wt") as fp:
        json.dump({"storms": [first, later]}, fp)
    # publish the croppable frame path (should not matter because later member wins)
    rel = f"{sid}/199209250000.jpg"
    pages = [{"Contents": [{"Key": _published_key(rel)}]}]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    body = json.loads((out / "manifest.json").read_text())
    h = "GRIDSAT-B1.1992.09.25.00.v02r01.nc"
    # last member (polar) wins -> empty, not uploaded
    assert body["hours"][h]["status"] == "empty"


def test_rebuild_nonfinite_latitude(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    sid = "1992269S05087"
    when = "1992-09-25 00:00:00"
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, _one_storm(sid, when, float("nan"), 88.0))
    pages = [{"Contents": []}]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    body = gridsat.load_manifest(out / "manifest.json")
    h = "GRIDSAT-B1.1992.09.25.00.v02r01.nc"
    assert h not in body


def test_rebuild_arithmetic(tmp_path, gridsat, monkeypatch, capsys):
    out = tmp_path / "out"
    out.mkdir()
    sid1 = "1992269S05087"
    sid2 = "1992268N11193"
    sid3 = "1992267N00000"
    sid4 = "1992266N11211"
    payload = {}
    payload.update(_one_storm(sid1, "1992-09-25 00:00:00", -5.0, 88.0))
    payload.update(_one_storm(sid2, "1992-09-25 03:00:00", 80.0, 88.0))
    payload.update(_one_storm(sid3, "1992-09-25 06:00:00", float("nan"), 88.0))
    payload.update(_one_storm(sid4, "1992-09-25 09:00:00", -5.0, 88.0))
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, payload)
    # existing records for one selected hour and one out-of-selection hour
    h1 = "GRIDSAT-B1.1992.09.25.00.v02r01.nc"
    h4 = "GRIDSAT-B1.1992.09.26.09.v02r01.nc"
    (out / "manifest.json").write_text(json.dumps({"hours": {
        h1: {"status": "uploaded", "frames": []},
        h4: {"status": "uploaded", "frames": []},
    }}) + "\n")
    # publish sid1 and sid4 frames; sid1 is kept, sid4 is rebuilt uploaded
    rel1 = f"{sid1}/199209250000.jpg"
    rel4 = f"{sid4}/199209250900.jpg"
    pages = [{"Contents": [{"Key": _published_key(rel1)}, {"Key": _published_key(rel4)}]}]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    captured = capsys.readouterr().out
    assert "rebuilt uploaded=1 empty=1 unrecorded=1 kept=1" in captured
    body = json.loads((out / "manifest.json").read_text())
    # kept hours keep their existing record untouched
    assert body["hours"][h1]["status"] == "uploaded"
    assert body["hours"][h1]["frames"] == []
    assert body["hours"]["GRIDSAT-B1.1992.09.25.09.v02r01.nc"]["status"] == "uploaded"
    assert body["hours"]["GRIDSAT-B1.1992.09.25.09.v02r01.nc"]["frames"] == [rel4]
    assert body["hours"]["GRIDSAT-B1.1992.09.25.03.v02r01.nc"]["status"] == "empty"
    assert "GRIDSAT-B1.1992.09.25.06.v02r01.nc" not in body["hours"]
    # the out-of-selection record is preserved untouched
    assert body["hours"][h4]["status"] == "uploaded"


def test_rebuild_concurrent_worker_write(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    sid = "1992269S05087"
    when = "1992-09-25 00:00:00"
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, _one_storm(sid, when, -5.0, 88.0))
    rel = f"{sid}/199209250000.jpg"
    # concurrent worker writes a different hour after rebuild's initial snapshot
    original_collect = gridsat._collect_hours

    def collect_with_concurrent(*a, **k):
        # simulate worker write between snapshot and rebuild writes
        worker_hour = "GRIDSAT-B1.1992.09.25.03.v02r01.nc"
        gridsat.write_hour_record(str(out / "manifest.json"), worker_hour, {"status": "complete", "frames": ["w.jpg"]})
        return original_collect(*a, **k)

    monkeypatch.setattr(gridsat, "_collect_hours", collect_with_concurrent)
    pages = [{"Contents": [{"Key": _published_key(rel)}]}]
    monkeypatch.setattr(gridsat, "make_s3_client", lambda: FakeClient(pages))
    args = _make_args(gridsat, tmp_path, storms)
    gridsat.rebuild_manifest(args)
    body = json.loads((out / "manifest.json").read_text())
    # rebuild's hour
    h = "GRIDSAT-B1.1992.09.25.00.v02r01.nc"
    assert h in body["hours"]
    # concurrent record preserved
    assert body["hours"]["GRIDSAT-B1.1992.09.25.03.v02r01.nc"]["frames"] == ["w.jpg"]


def test_descendant_cleanup(tmp_path, gridsat):
    script = tmp_path / "worker_desc.py"
    script.write_text(textwrap.dedent("""
        import os, sys, time
        pidfile = sys.argv[1]
        child = os.fork()
        if child == 0:
            time.sleep(30)
            os._exit(0)
        with open(pidfile, "w") as f:
            f.write(str(child))
        time.sleep(30)
    """))
    pidfile = tmp_path / "desc.pid"
    proc = subprocess.Popen(
        [sys.executable, str(script), str(pidfile)],
        start_new_session=True,
    )
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not pidfile.exists():
        time.sleep(0.05)
    assert pidfile.exists()
    child_pid = int(pidfile.read_text())
    # ensure alive
    os.kill(child_pid, 0)
    gridsat._stop_workers([proc])
    time.sleep(0.5)
    with pytest.raises(ProcessLookupError):
        os.kill(child_pid, 0)


def test_process_hour_retries_then_succeeds(tmp_path, gridsat, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, _one_storm("1992269S05087", "1992-09-25 00:00:00", -5.0, 88.0))
    directory = tmp_path / "claims"
    names = gridsat.build_track_index(str(directory), storms, {"1992-09-25"}, None, None)
    gridsat.prepare_claims(str(directory), names)
    args = gridsat.parse_args([
        "--worker", "--claim", str(directory), "--out", str(out),
        "--storms", str(storms), "--dates", "1992-09-25",
    ])
    calls = {"n": 0}

    def flaky(name, fixes, out_dir, source_dir, manifest_path, recheck_absent):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("transient")
        return "empty"

    monkeypatch.setattr(gridsat, "process_hour", flaky)
    monkeypatch.setattr(gridsat.time, "sleep", lambda s: None)
    with __import__("contextlib").closing(gridsat.open_track_index(directory)) as db:
        gridsat._serve_claims(args, db, str(out / "manifest.json"))
    assert calls["n"] == 2


def test_process_hour_permanent_exhaustion(tmp_path, gridsat, monkeypatch, capsys):
    out = tmp_path / "out"
    out.mkdir()
    storms = tmp_path / "storms.json.gz"
    _write_storms(storms, _one_storm("1992269S05087", "1992-09-25 00:00:00", -5.0, 88.0))
    directory = tmp_path / "claims"
    names = gridsat.build_track_index(str(directory), storms, {"1992-09-25"}, None, None)
    gridsat.prepare_claims(str(directory), names)
    args = gridsat.parse_args([
        "--worker", "--claim", str(directory), "--out", str(out),
        "--storms", str(storms), "--dates", "1992-09-25",
    ])
    calls = {"n": 0}

    def always_fail(name, fixes, out_dir, source_dir, manifest_path, recheck_absent):
        calls["n"] += 1
        raise RuntimeError("permanent")

    monkeypatch.setattr(gridsat, "process_hour", always_fail)
    monkeypatch.setattr(gridsat.time, "sleep", lambda s: None)
    with __import__("contextlib").closing(gridsat.open_track_index(directory)) as db:
        gridsat._serve_claims(args, db, str(out / "manifest.json"))
    assert calls["n"] == 3
    captured = capsys.readouterr().out
    assert "hour left" in captured