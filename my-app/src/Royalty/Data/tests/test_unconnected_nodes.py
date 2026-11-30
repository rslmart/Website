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
        "Qorphan": person("Qorphan"),                       # isolated succession member
        "QLinked": person("QLinked", father="QParent"),
        "QParent": person("QParent", child=["QLinked"]),
    }
    succ = [["Qorphan"], ["Qorphan", "QLinked"]]
    monarch = ["Qorphan", "QLinked", "QParent"]

    # Before filtering: validate check (nodes = all data) must flag the orphan.
    before_payload = {
        "successionList": copy.deepcopy(succ),
        "monarchList": list(monarch),
        "nodes": copy.deepcopy(data),
    }
    assert "unconnected-node" in rules({"T": before_payload})

    nodes = SplitDataForFrontend._important_nodes(succ, data, monarch)

    # Only the orphan is dropped.
    assert "Qorphan" not in nodes
    assert set(nodes) == {"QLinked", "QParent"}
    # Pruned from succession list; empty path removed.
    assert succ == [["QLinked"]]
    # Pruned from monarch list.
    assert monarch == ["QLinked", "QParent"]

    # After filtering: validate check passes.
    after_payload = {
        "successionList": succ,
        "monarchList": monarch,
        "nodes": nodes,
    }
    assert "unconnected-node" not in rules({"T": after_payload})


def test_keep_monarch_blob_non_singleton():
    # A disconnected two-person group connected by a reciprocal spouse link,
    # shipped as succession members, must be retained (not dropped).
    data = {
        "QA": person("QA", spouse=["QB"]),
        "QB": person("QB", spouse=["QA"]),
    }
    succ = [["QA"], ["QB"]]
    monarch = ["QA", "QB"]
    nodes = SplitDataForFrontend._important_nodes(succ, data, monarch)
    assert set(nodes) == {"QA", "QB"}
    assert monarch == ["QA", "QB"]


def test_full_validator_no_dangling_or_empty():
    # A clean payload with derived lists consistent with nodes.
    payload = {
        "successionList": [["Q1", "Q3"]],
        "monarchList": ["Q1", "Q3"],
        "nodes": {
            "Q1": person("Q1", child=["Q3"]),
            "Q2": person("Q2", child=["Q3"]),
            "Q3": person("Q3", father="Q1", mother="Q2"),
        },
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