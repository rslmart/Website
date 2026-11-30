"""Focused tests for the RoyalTree unconnected-node filter and validator invariant.

Run from Data/: uv run pytest tests/test_unconnected_nodes.py
"""
import copy
import gzip
import json
import os

import pytest

import Edges
import SplitDataForFrontend
import validate


def person(qid, **fields):
    rec = {"id": qid, "label": f"Person {qid}", "description": None}
    for key, value in fields.items():
        rec[key.replace("_", " ")] = value
    return rec


def files(**payloads):
    out = {"index.json": sorted(k for k in payloads if k != "H")}
    for name, payload in payloads.items():
        out[f"{name}.json.gz"] = payload
    if "H" in payloads:
        out["houses.json"] = [{"id": "H", "name": "House H"}]
    return out


def rules(payloads):
    return {rule for rule, _ in validate.check_files(payloads).found}


# -- edge helper ---------------------------------------------------------------
def test_edge_helper_parent_requires_both_endpoints():
    people = {"Q1": person("Q1"), "Q2": person("Q2", father="Q1")}
    # Q2 has father Q1 in set -> both qualify
    assert Edges.has_qualifying_edge("Q1", people)
    assert Edges.has_qualifying_edge("Q2", people)
    # father outside set -> neither qualifies via that edge
    people2 = {"Q2": person("Q2", father="Q9")}
    assert not Edges.has_qualifying_edge("Q2", people2)
    assert Edges.orphan_qids(people2) == {"Q2"}


def test_edge_helper_spouse_sibling_reciprocity():
    # reciprocal spouse -> both qualify
    people = {
        "Q1": person("Q1", spouse=["Q2"]),
        "Q2": person("Q2", spouse=["Q1"]),
    }
    assert Edges.has_qualifying_edge("Q1", people)
    assert Edges.has_qualifying_edge("Q2", people)
    # one-sided spouse -> no qualifying edge
    people2 = {
        "Q1": person("Q1", spouse=["Q2"]),
        "Q2": person("Q2"),
    }
    assert not Edges.has_qualifying_edge("Q1", people2)
    assert not Edges.has_qualifying_edge("Q2", people2)
    # reciprocal sibling
    people3 = {
        "Q1": person("Q1", sibling=["Q2"]),
        "Q2": person("Q2", sibling=["Q1"]),
    }
    assert Edges.qualifying_qids(people3) == {"Q1", "Q2"}


# -- filtering + pruning -------------------------------------------------------
def test_orphan_filtering_drops_orphan_prunes_lists():
    data = {
        "Q100": person("Q100"),                      # isolated succession member
        "Q200": person("Q200", father="Q300"),
        "Q300": person("Q300", child=["Q200"]),
    }
    succ = [["Q100"], ["Q100", "Q200"]]
    monarch = ["Q100", "Q200", "Q300"]

    # Before filtering: validate check (nodes = all data) must flag the orphan.
    before_payload = {
        "successionList": copy.deepcopy(succ),
        "monarchList": list(monarch),
        "nodes": copy.deepcopy(data),
    }
    assert "unconnected-node" in rules({"T": before_payload})

    nodes = SplitDataForFrontend._important_nodes(succ, data, monarch)

    # Only the orphan is dropped.
    assert "Q100" not in nodes
    assert set(nodes) == {"Q200", "Q300"}
    # Pruned from succession list; the path that became empty is removed.
    assert succ == [["Q200"]]
    # Pruned from monarch list.
    assert monarch == ["Q200", "Q300"]

    # After filtering: the complete validator rule set is empty.
    after_payload = {
        "successionList": succ,
        "monarchList": monarch,
        "nodes": nodes,
    }
    assert rules(files(T=after_payload)) == set()


def test_pre_existing_empty_succession_path_is_preserved():
    # A succession path that was already empty before filtering is not the
    # orphan fix's business: the payload diff must stay orphan-only.
    data = {
        "Q200": person("Q200", father="Q300"),
        "Q300": person("Q300", child=["Q200"]),
    }
    succ = [[], ["Q200"]]
    monarch = ["Q200", "Q300"]
    nodes = SplitDataForFrontend._important_nodes(succ, data, monarch)
    assert set(nodes) == {"Q200", "Q300"}
    assert succ == [[], ["Q200"]]


def test_keep_monarch_blob_non_singleton():
    # A disconnected two-person group connected by a reciprocal spouse link,
    # shipped as succession members, must be retained (not dropped) alongside
    # an unrelated linked main-lineage pair.
    data = {
        "QA": person("QA", spouse=["QB"]),
        "QB": person("QB", spouse=["QA"]),
        "QM": person("QM", father="QP"),
        "QP": person("QP", child=["QM"]),
    }
    succ = [["QA"], ["QB"], ["QM"]]
    monarch = ["QA", "QB", "QM", "QP"]
    nodes = SplitDataForFrontend._important_nodes(succ, data, monarch)
    assert set(nodes) == {"QA", "QB", "QM", "QP"}
    assert monarch == ["QA", "QB", "QM", "QP"]


def test_full_validator_clean_after_filtering():
    # Build a payload with one orphan and a linked family, run the filter, and
    # assert the complete validator rule set is empty afterwards (no
    # succession-dangling, monarch-missing, empty-succession-path, or
    # unconnected-node violations).
    data = {
        "Q100": person("Q100"),
        "Q200": person("Q200", father="Q300"),
        "Q300": person("Q300", child=["Q200"]),
    }
    succ = [["Q100"], ["Q100", "Q200"]]
    monarch = ["Q100", "Q200", "Q300"]
    nodes = SplitDataForFrontend._important_nodes(succ, data, monarch)
    payload = {
        "successionList": succ,
        "monarchList": monarch,
        "nodes": nodes,
    }
    assert rules(files(T=payload)) == set()


def test_extended_nodes_excluded_from_invariant():
    # An orphan-looking record in extendedNodes must not trigger the invariant.
    payload = {
        "successionList": [["Q1", "Q3"]],
        "monarchList": ["Q1", "Q3"],
        "nodes": {
            "Q1": person("Q1", child=["Q3"]),
            "Q2": person("Q2", child=["Q3"]),
            "Q3": person("Q3", father="Q1", mother="Q2"),
        },
        "extendedNodes": {"Q9": person("Q9")},  # isolated, but excluded
    }
    assert "unconnected-node" not in rules({"T": payload})


def test_house_payloads_excluded():
    # House payloads are excluded from the orphan invariant.
    nodes = {"Q1": person("Q1"), "Q2": person("Q2")}  # no edges -> would be orphans
    import Ranks
    house_payload = {
        "type": "house",
        "monarchList": [],
        "successionList": [],
        "members": {q: Ranks.rank_tier(p) for q, p in nodes.items()},
        "nodes": nodes,
    }
    rep = validate.Report()
    validate.check_payload(rep, "H.json.gz", house_payload, "house")
    found = {rule for rule, _ in rep.found}
    assert "unconnected-node" not in found