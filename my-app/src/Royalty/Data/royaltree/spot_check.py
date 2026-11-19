"""Live spot-check of pinned people against Wikidata.

Adapted from the 2026-11-16 review script ``spot_check.py``: best rank is
preferred claims, otherwise normal, and never a deprecated claim. Dates keep
their precision. A position with a start and no end is an open reign.

``royaltree check`` runs this unless ``--offline``. Differences from the
published trees are drift (the store was not refreshed) and do not fail the
command. A missing person, or a failed fetch, does.
"""
import validate
from royaltree import http, wdqs, wikidata

# The review's accuracy set, plus the open-reign and same-parent cases.
PINNED = (
    "Q80823",     # Anne Boleyn
    "Q462856",    # Ealdgyth (mother rank, century dates)
    "Q43274",     # Charles III (open reign)
    "Q3495067",   # Ealdgyth (father and mother both Q103560123)
    "Q45068",     # Carl XVI Gustaf (open reign)
    "Q38370",     # Henry VIII
    "Q9682",      # Elizabeth II
    "Q7207",      # Elizabeth I
    "Q130005",    # Edward the Confessor
)

_PARENTS = (("P22", "father"), ("P25", "mother"))
_DATES = (("P569", "date of birth"), ("P570", "date of death"))


def best(claims):
    """Preferred claims if any exist, otherwise normal. Deprecated is dropped."""
    kept = []
    for claim in claims or []:
        if not isinstance(claim, dict):
            continue
        rank = claim.get("rank") or "normal"
        if rank == "deprecated":
            continue
        kept.append((rank, claim))
    preferred = [claim for rank, claim in kept if rank == "preferred"]
    return preferred or [claim for _rank, claim in kept]


def _snak_value(claim):
    snak = claim.get("mainsnak") or {}
    if snak.get("snaktype") != "value":
        return None
    return (snak.get("datavalue") or {}).get("value")


def _qid(claim):
    value = _snak_value(claim)
    if isinstance(value, dict) and isinstance(value.get("id"), str):
        return value["id"]
    return None


def live_parent(claims):
    """One best-rank QID, None when Wikidata has none, or ``("tie", ids)``."""
    found = []
    for claim in best(claims):
        qid = _qid(claim)
        if qid and qid not in found:
            found.append(qid)
    if not found:
        return None
    if len(found) > 1:
        return ("tie", tuple(found))
    return found[0]


def _date_fact(time, precision):
    signed = wdqs.published_time(time)
    if signed is None or type(precision) is not int:
        return None
    return (signed, precision)


def live_date(claims):
    """``("none",)``, ``("one", time, precision)`` or ``("tie", pairs)``."""
    found = []
    for claim in best(claims):
        value = _snak_value(claim)
        if not isinstance(value, dict):
            continue
        fact = _date_fact(value.get("time"), value.get("precision"))
        if fact and fact not in found:
            found.append(fact)
    if not found:
        return ("none",)
    if len(found) > 1:
        return ("tie", tuple(sorted(found)))
    return ("one", found[0][0], found[0][1])


def published_date(value):
    if value is None:
        return ("none",)
    if isinstance(value, str):
        signed = wdqs.published_time(value)
        return ("str", signed) if signed else ("none",)
    if isinstance(value, dict) and value.get("tie"):
        pairs = []
        for item in value.get("values") or []:
            if not isinstance(item, dict):
                continue
            fact = _date_fact(item.get("time"), item.get("precision"))
            if fact:
                pairs.append(fact)
        return ("tie", tuple(sorted(pairs))) if pairs else ("none",)
    if isinstance(value, dict) and "time" in value:
        fact = _date_fact(value.get("time"), value.get("precision"))
        if fact:
            return ("one", fact[0], fact[1])
    return ("none",)


def _dates_match(published, live):
    if published == live:
        return True
    if published[0] == "one" and live[0] == "one" and published[2] == live[2]:
        left = {"time": published[1], "precision": published[2]}
        right = {"time": live[1], "precision": live[2]}
        return validate.parsed_for_compare(left) == validate.parsed_for_compare(right)
    if published[0] == "str" and live[0] == "one":
        return validate.parse_date(published[1]) == validate.parse_date(live[1])
    return False


def live_open_reigns(claims):
    """Non-deprecated P39 offices that have a start and no end."""
    found = []
    for claim in claims or []:
        if not isinstance(claim, dict) or claim.get("rank") == "deprecated":
            continue
        qualifiers = claim.get("qualifiers") or {}
        if "P582" in qualifiers or "P580" not in qualifiers:
            continue
        qid = _qid(claim)
        if qid and qid not in found:
            found.append(qid)
    return found


def published_position_ids(person):
    ids = []
    for item in person.get("position held") or []:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            ids.append(item["id"])
    return set(ids)


def _same_parent(father, mother):
    """The QID used as both parents, or None. A tie is not one parent."""
    if isinstance(father, str) and father == mother:
        return father
    return None


def _show_parent(value):
    if value is None:
        return "none"
    if isinstance(value, tuple) and value and value[0] == "tie":
        return "tie " + ", ".join(value[1])
    return str(value)


def _show_date(fact):
    if not fact or fact[0] == "none":
        return "none"
    if fact[0] == "str":
        return fact[1]
    if fact[0] == "one":
        return f"{fact[1]}@{fact[2]}"
    if fact[0] == "tie":
        return "tie " + " | ".join(f"{time}@{precision}" for time, precision in fact[1])
    return str(fact)


def compare_person(qid, person, entity):
    """(flag lines, drift lines) for one published person and one entity."""
    flags, drifts = [], []
    claims = (entity or {}).get("claims") or {}
    live_parents = {}
    for pid, name in _PARENTS:
        live = live_parent(claims.get(pid))
        published = person.get(name)
        if not isinstance(published, str):
            published = None
        live_parents[name] = live
        if published == live or (published is None and live is None):
            continue
        # A tie is stored as no link. That is not drift.
        if published is None and isinstance(live, tuple):
            continue
        drifts.append(f"{qid} {name}: published {_show_parent(published)} live {_show_parent(live)}")
    same = _same_parent(person.get("father"), person.get("mother"))
    if same is None:
        same = _same_parent(live_parents.get("father"), live_parents.get("mother"))
    if same:
        flags.append(f"{qid}: father and mother are both {same}")
    for pid, name in _DATES:
        live = live_date(claims.get(pid))
        published = published_date(person.get(name))
        if not _dates_match(published, live):
            drifts.append(f"{qid} {name}: published {_show_date(published)} live {_show_date(live)}")
    missing = [office for office in live_open_reigns(claims.get("P39"))
               if office not in published_position_ids(person)]
    if missing:
        drifts.append(f"{qid} open reigns missing: {', '.join(missing)}")
    return flags, drifts


def published_people(public_dir):
    """First published record for each QID. Copies in later files are the same."""
    found = {}
    for _name, payload in validate.load_dir(public_dir).items():
        if not isinstance(payload, dict):
            continue
        for qid, person in validate.pool(payload).items():
            if isinstance(person, dict):
                found.setdefault(qid, person)
    return found


def run_spot_check(public_dir, people=None, entities=None):
    """Print the drift report. Exit 1 only when a pin is missing or the fetch fails."""
    if people is None:
        people = published_people(public_dir)
    missing = [qid for qid in PINNED if qid not in people]
    if entities is None:
        try:
            entities = wikidata.get_entities(list(PINNED))
        except http.FetchError as exc:
            print(f"spot-check: fetch failed: {exc}")
            return 1
    absent = [qid for qid in PINNED if qid not in (entities or {})]
    flags, drifts = [], []
    for qid in PINNED:
        if qid in missing or qid in absent:
            continue
        person_flags, person_drifts = compare_person(qid, people[qid], entities[qid])
        flags.extend(person_flags)
        drifts.extend(person_drifts)
    print(f"spot-check: {len(PINNED)} people")
    for line in flags + drifts:
        print(f"  {line}")
    print(f"{len(PINNED) - len(missing) - len(absent)} compared, "
          f"{len(flags)} flag(s), {len(drifts)} drift(s)")
    if missing:
        print("FAIL: not in the published trees: " + ", ".join(missing))
        return 1
    if absent:
        print("FAIL: Wikidata returned no entity for " + ", ".join(absent))
        return 1
    print("OK")
    return 0

