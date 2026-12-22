"""Parents follow Wikidata rank, in new fetches, in rebuilds and on the page.

Offline. ``parse_person`` used to take the first father or mother claim
whatever its rank, and those ``person`` rows are still the parent source for
most published people. ``parent_fixes.json`` corrects the ones Wikidata marks
deprecated or outranks (checked 2026-12-22), wherever a legacy row is merged.
"""
import json
import os

import validate
from royaltree import wdqs, wikidata

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")


def _claim(qid, rank="normal", snaktype="value"):
    snak = {"snaktype": snaktype}
    if snaktype == "value":
        snak["datavalue"] = {"value": {"id": qid}}
    return {"rank": rank, "mainsnak": snak}


def _entity(**claims):
    return {"id": "Q1", "labels": {}, "descriptions": {}, "claims": claims}


def test_parse_person_takes_the_best_rank_parent():
    person = wikidata.parse_person(_entity(
        P25=[_claim("Q2", "deprecated"), _claim("Q3")],
        P22=[_claim("Q4"), _claim("Q5", "preferred")],
    ))
    assert person["mother"] == "Q3" and person["father"] == "Q5"
    assert "mother" not in wikidata.parse_person(_entity(P25=[_claim("Q2", "deprecated")]))
    assert "mother" not in wikidata.parse_person(_entity(P25=[_claim("Q2"), _claim("Q3")]))
    unknown = _entity(P25=[_claim(None, "preferred", "somevalue"), _claim("Q3")])
    assert "mother" not in wikidata.parse_person(unknown)


def test_merge_corrects_a_listed_legacy_parent_only():
    # Q462856's legacy row had a deprecated mother; Q259077's had one with no replacement.
    assert wdqs.merge_person(None, {"id": "Q462856", "mother": "Q21155612"})["mother"] == "Q96088549"
    assert "mother" not in wdqs.merge_person({"id": "Q259077"}, {"id": "Q259077", "mother": "Q96075335"})
    # A different stored value is not the listed mistake and stays.
    assert wdqs.merge_person(None, {"id": "Q462856", "mother": "Q7"})["mother"] == "Q7"
    # A typed best-rank parent still wins over the fix.
    typed = {"id": "Q462856", "mother": {"rank": "preferred", "value": {"id": "Q8"}}}
    assert wdqs.merge_person(typed, {"id": "Q462856", "mother": "Q21155612"})["mother"] == "Q8"


def test_published_and_combined_parents_have_every_fix():
    with open(os.path.join(DATA_DIR, "monarchy_data.json"), encoding="utf-8") as handle:
        combined = json.load(handle)
    copies = {"monarchy_data.json": combined}
    for name, payload in validate.load_dir(validate.PUBLIC_DIR).items():
        if isinstance(payload, dict):
            for section in ("nodes", "extendedNodes"):
                copies[f"{name}:{section}"] = payload.get(section) or {}
    fixes = wdqs.parent_fixes()
    assert sum(len(fields) for fields in fixes.values()) == 133
    for qid, fields in fixes.items():
        assert qid in combined
        for where, people in copies.items():
            person = people.get(qid)
            if person is not None:
                for field, (_was, now) in fields.items():
                    assert person.get(field) == now, (qid, field, where)
            # Inverse lists agree: the old parent drops the child unless the
            # child still names it; a corrected parent lists the child.
            for field, (was, now) in fields.items():
                old = people.get(was)
                if old is not None:
                    names = combined[qid].get("mother") == was or combined[qid].get("father") == was
                    assert (qid in (old.get("child") or [])) <= names, (was, qid, where)
                new = people.get(now) if now else None
                if new is not None:
                    assert qid in (new.get("child") or []), (now, qid, where)


def test_fix_children_keeps_a_parent_the_child_still_names():
    # Q1230482's mother Q1528 was deprecated, but Q1528 is still the father.
    people = {"Q1230482": {"father": "Q1528"}, "Q1528": {"child": ["Q1230482"]}}
    assert wdqs.fix_children(people)["Q1528"]["child"] == ["Q1230482"]
    # Arnulf of Carinthia is not Glismut's father.
    people = {"Q545011": {}, "Q154936": {"child": ["Q545011", "Q1"]}}
    assert wdqs.fix_children(people)["Q154936"]["child"] == ["Q1"]
