"""Offline tests for buildMonarchImages.py (small portraits).

The published-data folder is redirected to a temporary folder and every fetch
is faked, so nothing is written under public/royalty/ and no network is used.
"""
import gzip
import io
import json

import pytest
from PIL import Image

import buildMonarchImages as bmi


def jpeg(size=(250, 400)):
    buf = io.BytesIO()
    Image.new("RGB", size, (120, 80, 40)).save(buf, "JPEG")
    return buf.getvalue()


@pytest.fixture
def public(tmp_path, monkeypatch):
    pub = tmp_path / "royalty"
    pub.mkdir()
    monkeypatch.setattr(bmi, "PUBLIC_DIR", str(pub))

    def tree(name, nodes, extended=(), monarchs=()):
        payload = {
            "monarchList": list(monarchs),
            "nodes": {q: {"id": q, "image": [f"{q}.jpg"]} for q in nodes},
            "extendedNodes": {q: {"id": q, "image": [f"{q}.jpg"]} for q in extended},
        }
        payload["nodes"]["Q0"] = {"id": "Q0"}  # no image: never a target
        with gzip.open(pub / f"{name}.json.gz", "wt") as fp:
            json.dump(payload, fp)

    tree("France", ["Q5", "Q4"], extended=["Q9"], monarchs=["Q5"])
    tree("England", ["Q7"], extended=["Q4"])
    return pub


def listed(pub):
    with gzip.open(pub / "portraits.gz") as fp:
        return json.load(fp)


def test_targets_put_england_then_monarchs_then_nodes_then_extended(public):
    assert [q for q, _ in bmi.load_targets()] == ["Q7", "Q5", "Q4", "Q9"]


def test_small_webp_covers_the_box_and_never_upscales():
    tall = Image.open(io.BytesIO(bmi.small_webp(jpeg((250, 400)))))
    assert tall.format == "WEBP" and tall.size == (128, 205)
    tiny = Image.open(io.BytesIO(bmi.small_webp(jpeg((60, 80)))))
    assert tiny.size == (60, 80)


def test_dry_run_makes_no_requests_and_writes_nothing(public, tmp_path, monkeypatch):
    monkeypatch.setattr(bmi, "fetch_source", lambda *a: pytest.fail("fetched"))
    out = tmp_path / "out"
    assert bmi.main(["--out", str(out), "--dry-run", "--limit", "5"]) == 0
    assert not out.exists()
    assert not (public / "portraits.gz").exists()


def test_a_failed_fetch_is_not_done_and_is_retried(public, tmp_path, monkeypatch):
    calls, failed = [], []

    def fake(qid, filename):
        calls.append(qid)
        if qid == "Q4" and not failed:  # only the first try fails
            failed.append(qid)
            raise ValueError("Commons gave HTTP 404")
        return jpeg(), "commons"

    monkeypatch.setattr(bmi, "fetch_source", fake)
    out = tmp_path / "out"
    bmi.main(["--out", str(out), "--workers", "1"])
    assert sorted(p.name for p in out.iterdir()) == ["Q5.webp", "Q7.webp", "Q9.webp"]
    assert listed(public) == ["Q5", "Q7", "Q9"]

    calls.clear()
    bmi.main(["--out", str(out), "--workers", "1"])
    assert calls == ["Q4"]  # done files are skipped; the failure is retried
    assert listed(public) == ["Q4", "Q5", "Q7", "Q9"]


def test_html_in_place_of_an_image_is_rejected():
    class Resp:
        status_code = 200
        headers = {"Content-Type": "text/html"}
        content = b"<!doctype html>"

    assert bmi._image_bytes(Resp()) is None
