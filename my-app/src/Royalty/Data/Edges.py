"""Shared edge-participation helper for RoyalTree data.

One definition of "a person participates in at least one qualifying edge",
used by both ``SplitDataForFrontend._important_nodes`` (which drops true
orphans) and ``validate`` (which asserts that no published monarchy node is
an orphan). Keeping a single helper means the build filter and the checker
cannot drift apart.

Qualifying edges:
  * father / mother: directed; counts only when BOTH endpoints are in the
    evaluated node set.
  * spouse / sibling: undirected; counts only when the link is reciprocal
    (A lists B AND B lists A), with both endpoints in the set.

A person qualifies iff they are an endpoint of at least one qualifying edge.
Component analysis (connected components, monarch-family blobs) is NOT done
here; it is audit-time only. A non-singleton connected group is kept as long
as each member has a qualifying edge.
"""


def _as_list(value):
    if value is None:
        return []
    if isinstance(value, list):
        return value
    return [value]


def has_qualifying_edge(qid, people):
    """True if ``qid`` participates in at least one qualifying edge in ``people``."""
    if not isinstance(people, dict):
        return False
    person = people.get(qid)
    if not isinstance(person, dict):
        return False

    # father / mother: both endpoints must be in the evaluated set.
    for role in ("father", "mother"):
        target = person.get(role)
        if isinstance(target, str) and target != qid and target in people:
            return True
    # reverse direction: someone in the set lists qid as a parent.
    for other_qid, other in people.items():
        if other_qid == qid or not isinstance(other, dict):
            continue
        for role in ("father", "mother"):
            if other.get(role) == qid:
                return True

    # spouse: reciprocity required.
    for target in _as_list(person.get("spouse")):
        if not (isinstance(target, str) and target != qid and target in people):
            continue
        other = people.get(target)
        if isinstance(other, dict) and qid in _as_list(other.get("spouse")):
            return True

    # sibling: reciprocity required.
    for target in _as_list(person.get("sibling")):
        if not (isinstance(target, str) and target != qid and target in people):
            continue
        other = people.get(target)
        if isinstance(other, dict) and qid in _as_list(other.get("sibling")):
            return True

    return False


def qualifying_qids(people):
    """Set of qids in ``people`` that participate in at least one qualifying edge."""
    if not isinstance(people, dict):
        return set()
    return {qid for qid in people if has_qualifying_edge(qid, people)}


def orphan_qids(people):
    """Set of qids in ``people`` with no qualifying edge (true orphans)."""
    if not isinstance(people, dict):
        return set()
    return {qid for qid in people if not has_qualifying_edge(qid, people)}
