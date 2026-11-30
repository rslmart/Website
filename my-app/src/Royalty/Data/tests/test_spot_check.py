"""Spot-check of pinned people. Fixtures only; no network."""
import gzip
import json

import SplitDataForFrontend
import validate
from royaltree import cli, spot_check


def _entity(claims):
    return {"id": "Q1", "claims": claims}


def _qid(qid, rank="normal"):
    return {"rank": rank, "mainsnak": {"snaktype": "value",
                                       "datavalue": {"value": {"id": qid}}}}


def _time(time, precision, rank="normal"):
    return {"rank": rank, "mainsnak": {"snaktype": "value", "datavalue": {
        "value": {"time": time, "precision": precision}}}}


def _person(**fields):
    rec = {"id": "Q1", "label": "Person", "description": None}
    rec.update(fields)
    return rec


def test_pinned_set_covers_the_review_cases():
    assert len(spot_check.PINNED) >= 8
    for qid in ("Q80823", "Q462856", "Q43274", "Q3495067"):
        assert qid in spot_check.PINNED


def test_best_rank_ignores_a_deprecated_and_a_normal_loser():
    claims = [_qid("Q1", "normal"), _qid("Q2", "preferred"), _qid("Q3", "deprecated")]
    assert spot_check.live_parent(claims) == "Q2"
    assert spot_check.live_parent([_qid("Q3", "deprecated")]) is None
    assert spot_check.live_parent([_qid("Q1"), _qid("Q2")]) == ("tie", ("Q1", "Q2"))


def test_year_precision_january_placeholder_is_not_drift():
    person = _person(**{"date of birth": {"time": "1501-01-01T00:00:00Z", "precision": 9}})
    entity = _entity({"P569": [_time("+1501-00-00T00:00:00Z", 9, "preferred"),
                               _time("+1507-00-00T00:00:00Z", 9, "normal")]})
    flags, drifts = spot_check.compare_person("Q80823", person, entity)
    assert flags == [] and drifts == []


def test_drift_and_the_same_parent_flag():
    person = _person(father="Q103560123", mother="Q103560123",
                     **{"date of birth": {"time": "0990-01-01T00:00:00Z", "precision": 8}})
    entity = _entity({
        "P22": [_qid("Q103560123")],
        "P25": [_qid("Q103560123")],
        "P569": [_time("+0990-01-01T00:00:00Z", 8)],
        "P39": [{
            "rank": "normal",
            "mainsnak": {"snaktype": "value", "datavalue": {"value": {"id": "Q1346992"}}},
            "qualifiers": {"P580": [{"snaktype": "value"}]},
        }],
    })
    flags, drifts = spot_check.compare_person("Q3495067", person, entity)
    assert flags == ["Q3495067: father and mother are both Q103560123"]
    assert drifts == ["Q3495067 open reigns missing: Q1346992"]


def test_a_stored_tie_is_not_drift():
    person = _person()
    entity = _entity({"P22": [_qid("Q1"), _qid("Q2")]})
    flags, drifts = spot_check.compare_person("Q1", person, entity)
    assert flags == [] and drifts == []


def test_spot_check_passes_on_a_matching_set_and_fails_when_one_is_missing(capsys):
    people = {qid: _person(id=qid) for qid in spot_check.PINNED}
    entities = {qid: _entity({}) for qid in spot_check.PINNED}
    assert spot_check.run_spot_check("/unused", people=people, entities=entities) == 0
    assert "OK" in capsys.readouterr().out
    del people["Q80823"]
    assert spot_check.run_spot_check("/unused", people=people, entities=entities) == 1
    assert "Q80823" in capsys.readouterr().out


def _public(tmp_path):
    public = tmp_path / "royalty"
    public.mkdir()
    payload = {
        "successionList": [["Q1", "Q2"]],
        "monarchList": ["Q1", "Q2"],
        "nodes": {
            "Q1": {"id": "Q1", "label": "A", "description": None,
                   "date of birth": "+1000-01-01T00:00:00Z",
                   "date of death": "+1050-01-01T00:00:00Z",
                   "spouse": ["Q2"]},
            "Q2": {"id": "Q2", "label": "B", "description": None,
                   "date of birth": "+1002-01-01T00:00:00Z",
                   "date of death": "+1052-01-01T00:00:00Z",
                   "spouse": ["Q1"]},
        },
    }
    SplitDataForFrontend._write_gz(str(public / "T.json.gz"), payload)
    (public / "index.json").write_text(json.dumps(["T"]))
    return public


def test_offline_check_does_not_fetch(tmp_path, monkeypatch):
    public = _public(tmp_path)

    def boom(*_args, **_kwargs):
        raise AssertionError("spot-check ran")

    monkeypatch.setattr(spot_check, "run_spot_check", boom)
    assert cli.main(["check", "--offline", "--out-dir", str(public)]) == 0


def test_check_runs_the_spot_check(tmp_path, monkeypatch):
    public = _public(tmp_path)
    seen = {}

    def fake(path):
        seen["path"] = path
        return 0

    monkeypatch.setattr(spot_check, "run_spot_check", fake)
    assert cli.main(["check", "--out-dir", str(public)]) == 0
    assert seen["path"] == str(public.resolve())


def test_failing_payload_check_still_runs_the_spot_check(tmp_path, monkeypatch):
    """Payload failure still spot-checks. The command fails if either part fails."""
    public = _public(tmp_path)
    raw = gzip.decompress((public / "T.json.gz").read_bytes())
    payload = json.loads(raw)
    payload["nodes"]["Q1"]["father"] = "Q103560123"
    payload["nodes"]["Q1"]["mother"] = "Q103560123"
    SplitDataForFrontend._write_gz(str(public / "T.json.gz"), payload)
    calls = []
    state = {"code": 0}

    def fake(path):
        calls.append(path)
        return state["code"]

    monkeypatch.setattr(spot_check, "run_spot_check", fake)
    resolved = str(public.resolve())

    # Same parent is not allow-listed, so the payload check fails. Spot-check passes.
    assert cli.main(["check", "--out-dir", str(public)]) == 1
    assert calls == [resolved]

    # Both parts fail.
    state["code"] = 1
    assert cli.main(["check", "--out-dir", str(public)]) == 1
    assert calls == [resolved, resolved]

    # Payload passes and the spot-check fails (a missing person).
    payload["nodes"]["Q1"].pop("father")
    payload["nodes"]["Q1"].pop("mother")
    SplitDataForFrontend._write_gz(str(public / "T.json.gz"), payload)
    assert cli.main(["check", "--out-dir", str(public)]) == 1
    assert calls == [resolved, resolved, resolved]


def test_unchanged_directory_diff_reports_zero(tmp_path):
    public = _public(tmp_path)
    other = tmp_path / "copy"
    other.mkdir()
    for path in public.iterdir():
        (other / path.name).write_bytes(path.read_bytes())
    # Touch the gzip mtime header only. The data is the same.
    raw = gzip.decompress((public / "T.json.gz").read_bytes())
    with gzip.GzipFile(other / "T.json.gz", "wb", mtime=99) as handle:
        handle.write(raw)
    assert validate.diff_files(validate.load_dir(public), validate.load_dir(other)) == {}
