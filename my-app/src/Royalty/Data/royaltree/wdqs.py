"""Typed person records from the Wikidata Query Service.

``fetch_typed`` and ``store_typed`` write kind and source ``wdqs``. Kind
``person`` rows stay; ``parse_person`` is still the legacy parser. The tree
walk and ``build`` read these rows and project a single best-rank QID into a
link. A tie stays a tie. Dates on that projection are ``{"time", "precision"}``.

Queries are POSTed to ``https://query.wikidata.org/sparql`` through
``royaltree.http`` (one session, the project User-Agent, a timeout, and
429/5xx/maxlag back-off). A batch is about 400 QIDs in a ``VALUES`` clause,
sent one query at a time. Three queries cover a full batch. Facts and family
relations share a query. Dates stay separate because a join on
``wikibase:timeValue`` has timed out on this endpoint before. Positions stay
separate so their qualifiers are not joined into that time query. The tree
walk sends only the facts query. It sends the dates query and the positions
query once, after the walk, over the people it kept.

Ranks follow Wikidata, not claim order. Preferred beats normal. Deprecated
statements are never used. ``wikibase:BestRank`` is right for a single-valued
fact and wrong for history: it would keep only Charles III's current reign, so
positions, titles, spouses, children and siblings keep every non-deprecated
statement and its rank. A position with no end qualifier (P582) stays; that is
an open reign.

A tie, an unknown value (``somevalue``) or an explicit ``novalue`` at the best
rank is stored on the field. It is not dropped and not replaced by whichever
claim was listed first. One unreadable claim is skipped; the rest of that
property is kept (a ``somevalue`` birth snak must not erase a real birth date).

Dates are ``{"time", "precision"}``. ``format_date`` is the Python rendering.
The React label and tooltip use the same rules, including the year-0 rule.

Labels and descriptions are a separate query. If WDQS does not answer,
``fetch_labels`` falls back to ``wbgetentities``.
"""
import json
import os
import re

from royaltree import http, wikidata

ENDPOINT = "https://query.wikidata.org/sparql"
ACCEPT = "application/sparql-results+json"
BATCH = 400
KIND = "wdqs"
SOURCE = "wdqs"

# Wikibase time precision constants (year bucket, not a formatted string).
PRECISION_MILLENNIUM = 6
PRECISION_CENTURY = 7
PRECISION_DECADE = 8
PRECISION_YEAR = 9
PRECISION_MONTH = 10
PRECISION_DAY = 11

_QID = re.compile(r"^Q\d+$")
_TIME = re.compile(r"^([+-]?\d+)-(\d{2})-(\d{2})")
_MONTHS = (None, "January", "February", "March", "April", "May", "June",
           "July", "August", "September", "October", "November", "December")

_DATE_PROPS = ("P569", "P570")
_SINGLE = ("P22", "P25", "P21", "P53", "P569", "P570")
_MULTI = ("P39", "P97", "P26", "P40", "P3373")
_RANK_SCORE = {"preferred": 2, "normal": 1}
# (query name, property ids, include time-value node, include position qualifiers)
# Facts and relations are one query. Dates stay on their own request.
_GROUPS = (
    ("facts", ("P22", "P25", "P21", "P53", "P26", "P40", "P3373"), False, False),
    ("dates", ("P569", "P570"), True, False),
    ("positions", ("P39", "P97"), False, True),
)

_PREFIXES = """\
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX p: <http://www.wikidata.org/prop/>
PREFIX ps: <http://www.wikidata.org/prop/statement/>
PREFIX psv: <http://www.wikidata.org/prop/statement/value/>
PREFIX pq: <http://www.wikidata.org/prop/qualifier/>
PREFIX pqv: <http://www.wikidata.org/prop/qualifier/value/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX schema: <http://schema.org/>
"""


def _qid_list(qids):
    out = []
    for qid in qids:
        if not isinstance(qid, str) or not _QID.match(qid):
            raise ValueError(f"not a QID: {qid!r}")
        out.append(qid)
    return out


def _qid_from_uri(value):
    if not value or not isinstance(value, str):
        return None
    name = value.rsplit("/", 1)[-1]
    if _QID.match(name):
        return name
    if _QID.match(value):
        return value
    return None


def _rank(value):
    if not value:
        return None
    name = value.rsplit("#", 1)[-1]
    return {"PreferredRank": "preferred", "NormalRank": "normal",
            "DeprecatedRank": "deprecated", "preferred": "preferred",
            "normal": "normal", "deprecated": "deprecated"}.get(name)


def _maybe_int(value):
    if value is None or value == "":
        return None
    return int(value)


def split_time(time):
    """(astronomical year, month, day) from a Wikidata or xsd time literal."""
    match = _TIME.match(time or "")
    if not match:
        raise ValueError(f"unreadable wikidata time: {time!r}")
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def _ordinal(n):
    if 10 <= n % 100 <= 20:
        suffix = "th"
    else:
        suffix = {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def _historical_year(astro):
    """Astronomical year to (historical year, is_bce). Year 0 is 1 BCE."""
    if astro > 0:
        return astro, False
    return 1 - astro, True


def format_date(when):
    """Render ``{"time", "precision"}``.

    Century precision is a century (``c. 12th century``), not a year and not a
    ``1100-1100`` range. Decade precision is ``990s``. At year precision and
    finer, astronomical year 0 is 1 BCE and astronomical −43 is 44 BCE. At
    millennium, century and decade precision, year 0 stays in the positive
    block (``c. 1st millennium``, ``c. 1st century``, ``0s``). A bare time
    string is rejected.
    """
    if not isinstance(when, dict) or "time" not in when or "precision" not in when:
        raise ValueError("date must be {time, precision}")
    astro, month, day = split_time(when["time"])
    precision = int(when["precision"])
    if PRECISION_MILLENNIUM <= precision <= PRECISION_DECADE:
        # BCE only when the astronomical year is negative. Year 0 is the
        # start of the positive block, not 1 BCE.
        if astro < 0:
            year, _bce = _historical_year(astro)
            era = " BCE"
        else:
            year = astro
            era = ""
        if precision == PRECISION_MILLENNIUM:
            n = (astro // 1000 + 1) if astro >= 0 else ((year - 1) // 1000 + 1)
            return f"c. {_ordinal(n)} millennium{era}"
        if precision == PRECISION_CENTURY:
            # Wikidata stores the first year of the hundred-year block: 1100
            # is the 12th century, and 0 is the 1st century.
            n = (astro // 100 + 1) if astro >= 0 else ((year - 1) // 100 + 1)
            return f"c. {_ordinal(n)} century{era}"
        base = (astro // 10) * 10 if astro >= 0 else (year // 10) * 10
        return f"{base}s{era}"
    year, bce = _historical_year(astro)
    era = " BCE" if bce else ""
    if precision <= 5:
        return f"c. {year}{era}"
    if precision >= PRECISION_DAY and month and day:
        return f"{day} {_MONTHS[month]} {year}{era}"
    if precision >= PRECISION_MONTH and month:
        return f"{_MONTHS[month]} {year}{era}"
    return f"{year}{era}"


def _groups(names):
    """``_GROUPS`` rows named by ``names``, in the module's send order.

    ``None`` is all three. An unknown name is an error, so a typo does not
    silently drop dates or positions.
    """
    if names is None:
        return _GROUPS
    wanted = set(names)
    known = {group[0] for group in _GROUPS}
    unknown = wanted - known
    if unknown:
        raise ValueError(f"unknown WDQS group: {sorted(unknown)}")
    return tuple(group for group in _GROUPS if group[0] in wanted)


def queries_for(qids, groups=None):
    """The SPARQL texts for one VALUES batch, in send order.

    ``groups`` selects ``facts``, ``dates`` and ``positions``. The default
    sends all three. ``wikibase:timeValue`` is only on the dates query.
    """
    qids = _qid_list(qids)
    if not qids:
        return []
    return [_group_query(name, qids, props, times, quals)
            for name, props, times, quals in _groups(groups)]


def _group_query(name, qids, props, times, qualifiers):
    values_items = " ".join(f"wd:{qid}" for qid in qids)
    if times:
        pairs = " ".join(f'(p:{pid} ps:{pid} psv:{pid} "{pid}")' for pid in props)
        values_pred = f"VALUES (?prop ?ps ?psv ?pid) {{ {pairs} }}"
        snak = (
            'BIND(IF(BOUND(?time), "value", '
            'IF(BOUND(?value), IF(wikibase:isSomeValue(?value), "somevalue", "value"), '
            '"novalue")) AS ?snak)'
        )
    else:
        pairs = " ".join(f'(p:{pid} ps:{pid} "{pid}")' for pid in props)
        values_pred = f"VALUES (?prop ?ps ?pid) {{ {pairs} }}"
        snak = (
            'BIND(IF(BOUND(?value), IF(wikibase:isSomeValue(?value), "somevalue", "value"), '
            '"novalue") AS ?snak)'
        )
    select = ["?item", "?stmt", "?pid", "?rank", "?snak", "?value", "?rev"]
    extra = ""
    if times:
        select.extend(("?time", "?precision"))
        extra += """
  OPTIONAL {
    ?stmt ?psv ?node .
    ?node wikibase:timeValue ?time ;
          wikibase:timePrecision ?precision .
  }"""
    if qualifiers:
        select.extend(("?start", "?startPrec", "?end", "?endPrec", "?of"))
        extra += """
  OPTIONAL { ?stmt pqv:P580 ?snode . ?snode wikibase:timeValue ?start ; wikibase:timePrecision ?startPrec . }
  OPTIONAL { ?stmt pqv:P582 ?enode . ?enode wikibase:timeValue ?end ; wikibase:timePrecision ?endPrec . }
  OPTIONAL { ?stmt pq:P1001 ?of . }"""
    return (
        f"{_PREFIXES}# royaltree wdqs {name}\n"
        f"SELECT {' '.join(select)} WHERE {{\n"
        f"  VALUES ?item {{ {values_items} }}\n"
        f"  {values_pred}\n"
        "  ?item ?prop ?stmt .\n"
        "  ?stmt wikibase:rank ?rank .\n"
        "  FILTER(?rank != wikibase:DeprecatedRank)\n"
        "  OPTIONAL { ?stmt ?ps ?value }\n"
        "  OPTIONAL { ?item schema:version ?rev }"
        f"{extra}\n"
        f"  {snak}\n"
        "}\n"
    )


def query(sparql, *, timeout=None, retries=None):
    """POST one SPARQL query. Form body is ``query=<urlencoded>``, as WDQS requires."""
    kwargs = {}
    if timeout is not None:
        kwargs["timeout"] = timeout
    if retries is not None:
        kwargs["retries"] = retries
    resp = http.post(ENDPOINT, data={"query": sparql}, headers={"Accept": ACCEPT}, **kwargs)
    if resp.status_code >= 400:
        raise http.FetchError(f"WDQS HTTP {resp.status_code}")
    try:
        data = resp.json()
    except ValueError as exc:
        raise http.FetchError(f"WDQS returned non-JSON ({exc})") from exc
    if "results" not in data:
        raise http.FetchError("WDQS response has no results")
    return data


def fetch_typed(qids, *, batch_size=BATCH, retries=None, timeout=None, groups=None):
    """``{qid: typed record}`` for every id. Missing people are empty records.

    Batches run in order, and the queries inside a batch run in order. Nothing
    is fetched concurrently. ``groups`` selects which of the three queries to
    send. The default sends facts, then dates, then positions. The tree walk
    asks for ``facts`` while it searches, and for ``dates`` and ``positions``
    once afterwards. The batch size stays 400.
    """
    if batch_size < 1:
        raise ValueError("batch_size must be positive")
    _groups(groups)
    out = {}
    seen = list(dict.fromkeys(_qid_list(qids)))
    for start in range(0, len(seen), batch_size):
        batch = seen[start:start + batch_size]
        results = [query(text, retries=retries, timeout=timeout)
                   for text in queries_for(batch, groups)]
        out.update(parse_typed(results, batch))
    return out


def inverse_query(qids):
    """Who points at these people by father, mother or child.

    ``P22``/``P25``: the other item lists this one as a parent, so the other
    item is a child. ``P40``: the other item lists this one as a child, so the
    other item is a parent. The statement value is bound first and the
    predicate is concrete. A variable predicate makes this endpoint scan.
    Deprecated statements are excluded. This is not ``wikibase:BestRank``.
    """
    values = " ".join(f"wd:{qid}" for qid in _qid_list(qids))

    def branch(pid):
        return (
            "  {\n"
            f"    ?stmt ps:{pid} ?item .\n"
            f"    ?other p:{pid} ?stmt .\n"
            "    ?stmt wikibase:rank ?rank .\n"
            "    FILTER(?rank != wikibase:DeprecatedRank)\n"
            f'    BIND("{pid}" AS ?pid)\n'
            "  }"
        )

    branches = "\n  UNION\n".join(branch(pid) for pid in ("P22", "P25", "P40"))
    return (
        f"{_PREFIXES}# royaltree wdqs inverse\n"
        "SELECT ?item ?other ?pid WHERE {\n"
        f"  VALUES ?item {{ {values} }}\n"
        f"{branches}\n"
        "}\n"
    )


def parse_inverse(result, qids):
    """``[(item, other, pid), ...]`` for ``qids`` only. ``other`` is not ``item``."""
    wanted = set(_qid_list(qids))
    edges = []
    seen = set()
    for row in iter_bindings(result):
        item = _qid_from_uri(row.get("item"))
        other = _qid_from_uri(row.get("other"))
        pid = row.get("pid")
        if item not in wanted or not other or other == item or pid not in {"P22", "P25", "P40"}:
            continue
        key = (item, other, pid)
        if key in seen:
            continue
        seen.add(key)
        edges.append(key)
    return edges


def fetch_inverse(qids, *, batch_size=BATCH, retries=None, timeout=None):
    """Inverse father/mother/child edges for ``qids``, one batch at a time."""
    if batch_size < 1:
        raise ValueError("batch_size must be positive")
    seen = list(dict.fromkeys(_qid_list(qids)))
    edges = []
    for start in range(0, len(seen), batch_size):
        batch = seen[start:start + batch_size]
        edges.extend(parse_inverse(query(inverse_query(batch), retries=retries, timeout=timeout), batch))
    return edges


def fetch_labels(qids, *, batch_size=BATCH, retries=None, timeout=None):
    """English labels and descriptions. WDQS first; ``wbgetentities`` if it fails.

    Offline runs raise ``NetworkDisabled`` and do not try the other API.
    """
    if batch_size < 1:
        raise ValueError("batch_size must be positive")
    seen = list(dict.fromkeys(_qid_list(qids)))
    try:
        return _labels_sparql(seen, batch_size, retries=retries, timeout=timeout)
    except http.FetchError:
        return _labels_action_api(seen)


def attach_labels(records, labels):
    """Copy label and description onto typed records, in place."""
    for qid, rec in records.items():
        found = labels.get(qid) or {}
        if found.get("label"):
            rec["label"] = found["label"]
        if found.get("description"):
            rec["description"] = found["description"]
    return records


def store_typed(store, records, *, fetched_at=None):
    """Write typed records under kind ``wdqs`` and source ``wdqs``.

    Does not touch kind ``person``. ``revision`` on the record, when present,
    is the store's ``lastrevid``.
    """
    revisions = {qid: rec.get("revision") for qid, rec in records.items()}
    store.put_many(KIND, records, SOURCE, revisions, fetched_at)


_LINK_FIELDS = ("father", "mother", "sex or gender", "family")
_LIST_FIELDS = ("child", "spouse", "sibling")
_DATE_FIELDS = ("date of birth", "date of death")
_POSITION_FIELDS = ("position held", "noble title")


def merge_enrichment(base, extra):
    """Copy dates and positions from a later query onto a facts record.

    Father, mother, child, sibling and the other facts on ``base`` stay. A
    date or position the later query does not return is removed, so the
    second pass replaces those fields. Revision moves forward when the later
    query saw a newer one. A tie stays a tie. An open position stays open:
    this does not invent an end date.
    """
    out = dict(base or {})
    found = extra or {}
    if found.get("id") and not out.get("id"):
        out["id"] = found["id"]
    for key in _DATE_FIELDS + _POSITION_FIELDS:
        if key in found:
            out[key] = found[key]
        else:
            out.pop(key, None)
    revision = found.get("revision")
    if revision is not None and (out.get("revision") is None or revision > out["revision"]):
        out["revision"] = revision
    return out


def is_typed_record(rec):
    """True when a field still has rank metadata from ``parse_typed``."""
    if not isinstance(rec, dict):
        return False
    for key in _LINK_FIELDS + _DATE_FIELDS:
        value = rec.get(key)
        if isinstance(value, dict) and "rank" in value:
            return True
    for key in _LIST_FIELDS + _POSITION_FIELDS:
        value = rec.get(key)
        if isinstance(value, list) and value and isinstance(value[0], dict) and "rank" in value[0]:
            return True
    return False


def link_qid(field):
    """The single best-rank QID, or None when the field is missing or a tie.

    A tie is not a link. Callers leave it explicit instead of picking one side.
    """
    if isinstance(field, str) and _QID.match(field):
        return field
    if not isinstance(field, dict) or field.get("tie"):
        return None
    value = field.get("value")
    if isinstance(value, dict) and isinstance(value.get("id"), str) and _QID.match(value["id"]):
        return value["id"]
    return None


def link_qids(field):
    """QID strings from a legacy list or from multi-valued typed statements."""
    if not isinstance(field, list):
        return []
    out = []
    for item in field:
        if isinstance(item, str) and _QID.match(item):
            out.append(item)
        elif isinstance(item, dict) and isinstance(item.get("id"), str) and _QID.match(item["id"]):
            out.append(item["id"])
    return out


def _project_date(field):
    if not isinstance(field, dict):
        return None
    if field.get("tie"):
        values = [{"time": item["time"], "precision": item["precision"]}
                  for item in field.get("values") or []
                  if isinstance(item, dict) and "time" in item and "precision" in item]
        if not values:
            return None
        return {"tie": True, "values": values}
    value = field.get("value")
    if isinstance(value, dict) and "time" in value and "precision" in value:
        return {"time": value["time"], "precision": value["precision"]}
    return None


def _project_when(value):
    if isinstance(value, dict) and "time" in value and "precision" in value:
        return {"time": value["time"], "precision": value["precision"]}
    if isinstance(value, list) and value:
        values = [_project_when(item) for item in value]
        values = [item for item in values if item]
        if len(values) == 1:
            return values[0]
        if len(values) > 1:
            return {"tie": True, "values": values}
    return None


def _project_positions(items):
    out = []
    for item in items or []:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        pos = {"id": item["id"]}
        start = _project_when(item.get("start"))
        end = _project_when(item.get("end"))
        if start is not None:
            pos["start time"] = start
        if end is not None:
            pos["end time"] = end
        of = item.get("of")
        if isinstance(of, str) and _QID.match(of):
            pos["of"] = of
        elif isinstance(of, list) and of:
            pos["of"] = of
        out.append(pos)
    return out


def to_person(rec):
    """Project a typed record onto the keys the walk and the page already use.

    A single best-rank parent becomes a QID string. A tie is omitted here so
    nothing picks one parent; the stored ``wdqs`` row keeps the tie. A single
    date becomes ``{"time", "precision"}``. A date tie stays ``{"tie", "values"}``.
    A legacy person record is copied through unchanged.
    """
    if not is_typed_record(rec):
        return dict(rec or {})
    out = {}
    if rec.get("id"):
        out["id"] = rec["id"]
    for key in ("label", "description"):
        if rec.get(key):
            out[key] = rec[key]
    for key in _LINK_FIELDS:
        link = link_qid(rec.get(key))
        if link:
            out[key] = link
    for key in _LIST_FIELDS:
        ids = link_qids(rec.get(key))
        if ids:
            out[key] = ids
    for key in _DATE_FIELDS:
        projected = _project_date(rec.get(key))
        if projected is not None:
            out[key] = projected
    for key in _POSITION_FIELDS:
        positions = _project_positions(rec.get(key))
        if positions:
            out[key] = positions
    return out


PARENT_FIXES_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "parent_fixes.json")
_parent_fixes = None


def parent_fixes():
    """``{qid: {"mother"|"father": [was, now]}}`` from ``parent_fixes.json``.

    Kind ``person`` rows came from ``parse_person`` when it took the first
    father or mother claim whatever its rank. Most published people have no
    typed parents, so those rows are still the source. Each entry is a parent
    Wikidata marks deprecated or outranks (checked 2026-12-22). ``now`` is the
    single best-rank QID, or null for none, unknown or a tie.
    """
    global _parent_fixes
    if _parent_fixes is None:
        with open(PARENT_FIXES_PATH, encoding="utf-8") as handle:
            _parent_fixes = json.load(handle)
    return _parent_fixes


# Some English descriptions are bare thepeerage.com references ("Peerage person
# ID=42733") or end with one ("Co-ruler of Mecklenburg; Peerage person ID=41860").
_PEERAGE_ID = re.compile(r"\(\s*Peerage (?:person )?ID=\d+\s*\)|Peerage (?:person )?ID=\d+")


def clean_description(text):
    """Drop a Peerage ID from a description and keep the rest; None if nothing is left."""
    if not text or "Peerage" not in text:
        return text
    text = _PEERAGE_ID.sub("", text)
    text = re.sub(r"\s*[;,]\s*(?=[;,]|$)", "", text)  # a separator left dangling
    return re.sub(r"^[\s;,]+", "", text).strip() or None


def fix_legacy_parents(rec, qid):
    """Replace a listed wrong parent on a legacy record. Any other value stays."""
    for field, (was, now) in (parent_fixes().get(qid) or {}).items():
        if rec.get(field) != was:
            continue
        if now is None:
            rec.pop(field)
        else:
            rec[field] = now
    return rec


_OTHER_PARENT = {"mother": "father", "father": "mother"}


def stale_child(parent, child, child_rec):
    """True when ``parent`` lists ``child`` only through a fixed wrong parent.

    The old parent's inverse child list still names the child. It stays when
    the child's record still names that parent in either field.
    """
    child_rec = child_rec or {}
    for field, (was, _now) in (parent_fixes().get(child) or {}).items():
        if was == parent and child_rec.get(field) != parent and child_rec.get(_OTHER_PARENT[field]) != parent:
            return True
    return False


def fix_children(people):
    """Child lists on ``{qid: record}`` that agree with ``parent_fixes.json``, in place.

    An old parent drops the child unless the child still names it. A corrected
    parent in ``people`` gains the child when the child names it.
    """
    for child, fields in parent_fixes().items():
        rec = people.get(child)
        for field, (was, now) in fields.items():
            old = people.get(was)
            if old and child in (old.get("child") or []) and stale_child(was, child, rec):
                old["child"] = [qid for qid in old["child"] if qid != child]
                if not old["child"]:
                    del old["child"]
            new = people.get(now) if now else None
            if new is not None and rec and rec.get(field) == now and child not in (new.get("child") or []):
                new["child"] = [*(new.get("child") or []), child]
    return people


def merge_person(typed, legacy=None):
    """Typed fields win. A typed tie or unknown clears a legacy single value.

    A legacy parent listed in ``parent_fixes.json`` is corrected first.

    Fields the typed record does not mention stay on the legacy row, so an
    image or place parsed earlier is not dropped just because this query did
    not ask for it.
    """
    qid = (legacy or {}).get("id") or (typed or {}).get("id")
    out = fix_legacy_parents(dict(legacy or {}), qid)
    for key in _POSITION_FIELDS:
        if isinstance(out.get(key), list):
            out[key] = _without_succession(out[key])
    if not typed:
        return _cleaned(out)
    projected = to_person(typed)
    # Typed offices carry no end cause; keep the legacy row's.
    for key in _POSITION_FIELDS:
        if key in projected and isinstance(out.get(key), list):
            projected[key] = carry_end_cause(projected[key], out[key])
    for key in _LINK_FIELDS + _DATE_FIELDS + _LIST_FIELDS + _POSITION_FIELDS:
        if key in typed and key not in projected:
            out.pop(key, None)
    out.update(projected)
    if typed.get("id"):
        out["id"] = typed["id"]
    return _cleaned(out)


def _cleaned(rec):
    if "description" in rec:
        rec["description"] = clean_description(rec["description"])
    return rec


_PUBLISHED_TIME = re.compile(
    r"^([+-])(\d+)-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.0+)?Z$"
)


def published_time(time):
    """A payload time literal: a sign, then midnight ``T00:00:00Z``.

    ``wikibase:timeValue`` omits the leading ``+``. A clock that is not
    midnight is left alone (``None``), so this does not invent one.
    """
    if not isinstance(time, str) or not time:
        return None
    if time[0] not in "+-":
        time = "+" + time
    match = _PUBLISHED_TIME.match(time)
    if not match or (match.group(5), match.group(6), match.group(7)) != ("00", "00", "00"):
        return None
    return f"{match.group(1)}{match.group(2)}-{match.group(3)}-{match.group(4)}T00:00:00Z"


def _is_precision(value):
    return type(value) is int


def published_date(field):
    """``{time, precision}`` or a tie, using payload time literals.

    ``None`` means there is no date to store: the field is missing, unknown,
    ``novalue``, or a literal the payload cannot hold. The caller leaves the
    existing date.
    """
    projected = _project_date(field)
    if projected is None:
        return None
    if projected.get("tie"):
        values = []
        for item in projected.get("values") or []:
            if not isinstance(item, dict) or not _is_precision(item.get("precision")):
                return None
            signed = published_time(item.get("time"))
            if signed is None:
                return None
            values.append({"time": signed, "precision": item["precision"]})
        if len(values) < 2:
            return None
        return {"tie": True, "values": values}
    if not _is_precision(projected.get("precision")):
        return None
    signed = published_time(projected.get("time"))
    if signed is None:
        return None
    return {"time": signed, "precision": projected["precision"]}


def _stamp(value):
    """(year, month, day) from a payload time or a projected date. A tie is None."""
    if isinstance(value, dict):
        if value.get("tie"):
            return None
        value = value.get("time")
    if not isinstance(value, str):
        return None
    literal = value if value[:1] in "+-" else "+" + value
    match = _TIME.match(literal)
    if not match:
        return None
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def _year_distance(left, right):
    if left is None or right is None:
        return None
    return abs(left[0] - right[0])


def _bound_literal(value):
    """The payload time for one bound, or None to leave the existing bound.

    A tie is not one time. A missing key is handled by the caller, which drops
    that bound. An unreadable literal is also None, so it is not invented.
    """
    if not isinstance(value, dict) or value.get("tie"):
        return None
    return published_time(value.get("time")) or None


def _apply_bounds(office, fetched):
    for key in ("start time", "end time"):
        if key not in fetched:
            office.pop(key, None)
            continue
        literal = _bound_literal(fetched.get(key))
        if literal:
            office[key] = literal


def _new_office(fetched):
    office = {"id": fetched["id"]}
    for key in ("start time", "end time"):
        literal = _bound_literal(fetched.get(key)) if key in fetched else None
        if literal:
            office[key] = literal
    return office


def _match_offices(existing, fetched):
    """Index pairs of existing and fetched offices with the same id.

    A single existing statement and a single fetched statement pair on id.
    Several terms pair only when their start years are the same or one year
    apart, nearest first, so a later reign is not written onto an earlier
    reign's end cause. Unpaired fetched statements are offices to add.
    """
    by_existing = {}
    for index, office in enumerate(existing):
        if isinstance(office, dict) and isinstance(office.get("id"), str):
            by_existing.setdefault(office["id"], []).append(index)
    by_fetched = {}
    for index, office in enumerate(fetched):
        if isinstance(office, dict) and isinstance(office.get("id"), str):
            by_fetched.setdefault(office["id"], []).append(index)
    pairs = {}
    paired_fetched = set()
    for oid, existing_idx in by_existing.items():
        fetched_idx = by_fetched.get(oid) or []
        if len(existing_idx) == 1 and len(fetched_idx) == 1:
            pairs[existing_idx[0]] = fetched_idx[0]
            paired_fetched.add(fetched_idx[0])
            continue
        candidates = []
        for ei in existing_idx:
            for fi in fetched_idx:
                distance = _year_distance(
                    _stamp(existing[ei].get("start time")),
                    _stamp(fetched[fi].get("start time")),
                )
                if distance is not None and distance <= 1:
                    candidates.append((distance, ei, fi))
        candidates.sort()
        used_existing, used_fetched = set(), set()
        for _distance, ei, fi in candidates:
            if ei in used_existing or fi in used_fetched:
                continue
            used_existing.add(ei)
            used_fetched.add(fi)
            pairs[ei] = fi
            paired_fetched.add(fi)
    return pairs, paired_fetched


def merge_published_offices(existing, fetched):
    """Keep every existing office. Update its start and end. Append the rest.

    ``from``, ``to``, ``label`` and ``end cause`` stay on an office that
    already has them. An office the fetch does not know is not deleted. A
    new office may have a start and no end.
    """
    kept = [dict(office) if isinstance(office, dict) else office for office in existing or []]
    fetched = [office for office in fetched or [] if isinstance(office, dict) and office.get("id")]
    pairs, paired_fetched = _match_offices(kept, fetched)
    for index, fetched_index in pairs.items():
        _apply_bounds(kept[index], fetched[fetched_index])
    for index, office in enumerate(fetched):
        if index not in paired_fetched:
            kept.append(_new_office(office))
    return kept


def _same_years(left, right):
    for key in ("start time", "end time"):
        if (key in left) != (key in right):
            return False
        if key in left and _year_distance(_stamp(left[key]), _stamp(right[key])) != 0:
            return False
    return True


def carry_end_cause(offices, earlier):
    """``offices`` with ``end cause`` from the same earlier office.

    The pairs are ``merge_published_offices``' (``_match_offices``) and must
    also have the same start and end years. Nothing else changes: an office
    or a date that ``earlier`` has and ``offices`` lacks is not brought back.
    """
    out = [dict(office) if isinstance(office, dict) else office for office in offices or []]
    earlier = earlier or []
    pairs, _paired = _match_offices(earlier, out)
    for earlier_index, index in pairs.items():
        before, after = earlier[earlier_index], out[index]
        if "end cause" in before and "end cause" not in after and _same_years(before, after):
            after["end cause"] = before["end cause"]
    return out


def _without_succession(offices):
    """Offices without ``from``/``to``: nothing reads them and they are not published."""
    return [{key: value for key, value in office.items() if key not in ("from", "to")}
            if isinstance(office, dict) else office for office in offices]


def _parent_ids(field):
    """Non-deprecated parent QIDs on a typed field.

    The facts query already drops deprecated statements. A tie keeps every
    best-rank QID. One parent is the single value. Unknown and novalue
    contribute none.
    """
    if isinstance(field, str) and _QID.match(field):
        return [field]
    if not isinstance(field, dict):
        return []
    if field.get("tie"):
        ids = []
        for value in field.get("values") or []:
            if isinstance(value, dict) and isinstance(value.get("id"), str) and _QID.match(value["id"]):
                ids.append(value["id"])
        return ids
    qid = link_qid(field)
    return [qid] if qid else []


def _apply_parent(person, typed, field):
    """Write one parent key, or leave a tie's existing key in place.

    One non-deprecated parent replaces the key. Two or more are a tie: the
    page stores one QID, so the published key stays. No non-deprecated parent
    removes the key.
    """
    ids = _parent_ids(typed.get(field)) if field in typed else []
    if len(ids) >= 2:
        return
    if len(ids) == 1:
        person[field] = ids[0]
        return
    person.pop(field, None)


def apply_published(person, typed):
    """Parents, dates and offices from one typed record, on one published person.

    Mother and father become the single best-rank QID. Preferred already beat
    normal when the typed record was collapsed. A tie of two non-deprecated
    parents leaves the existing key. The key is removed only when the typed
    record has no non-deprecated parent. A returned birth or death, including
    a tie, replaces the stored date. No returned date leaves the stored one.
    Offices are merged, not replaced. Images and every other field stay.
    """
    if not isinstance(person, dict):
        return person
    typed = typed or {}
    for field in ("mother", "father"):
        _apply_parent(person, typed, field)
    for field in _DATE_FIELDS:
        if field not in typed:
            continue
        published = published_date(typed.get(field))
        if published is not None:
            person[field] = published
    if "position held" in typed:
        merged = merge_published_offices(
            person.get("position held") or [],
            _project_positions(typed.get("position held")),
        )
        if merged:
            person["position held"] = merged
        elif not person.get("position held"):
            person.pop("position held", None)
    return person


def iter_bindings(result):
    for row in result.get("results", {}).get("bindings", []):
        yield {key: value.get("value") for key, value in row.items() if isinstance(value, dict)}


def parse_typed(results, qids):
    """SPARQL JSON (one document or a list) -> ``{qid: record}`` for ``qids`` only."""
    if isinstance(results, dict):
        results = [results]
    wanted = _qid_list(qids)
    wanted_set = set(wanted)
    statements = {}
    order = []
    for result in results:
        for row in iter_bindings(result):
            qid = _qid_from_uri(row.get("item"))
            if qid not in wanted_set:
                continue
            stmt = row.get("stmt") or f"{qid}:{row.get('pid')}:{len(order)}"
            key = (qid, stmt)
            if key not in statements:
                statements[key] = _new_statement(row)
                order.append(key)
            else:
                _merge_statement(statements[key], row)
    grouped = {qid: [] for qid in wanted}
    for qid, _stmt in order:
        grouped[qid].append(statements[(qid, _stmt)])
    return {qid: _record(qid, grouped[qid]) for qid in wanted}


def assess(records, expect):
    """Mismatches against the pinned cases. Empty means the pin still holds.

    ``expect`` maps a QID to any of ``mother`` / ``father`` (a QID or null),
    ``birth`` / ``death`` (``precision`` and ``text``), ``birth_tie`` /
    ``death_tie`` (the tied ``{time, precision}`` values; not routed through
    ``birth_has_value`` / ``death_has_value``), ``birth_has_value`` /
    ``death_has_value``, and ``open_reign`` (``year``, optional ``id``).
    """
    lines = []
    for qid, spec in expect.items():
        rec = records.get(qid)
        if rec is None:
            lines.append(f"{qid}: no record")
            continue
        for field in ("mother", "father"):
            if field not in spec:
                continue
            got = _value_id(rec.get(field))
            if got != spec[field]:
                lines.append(f"{qid}: {field} {got!r} != {spec[field]!r}")
        for field, key in (("date of birth", "birth"), ("date of death", "death")):
            if key in spec:
                lines.extend(_check_date(qid, field, rec.get(field), spec[key]))
            if f"{key}_tie" in spec:
                lines.extend(_check_tie(qid, field, rec.get(field), spec[f"{key}_tie"]))
        if spec.get("birth_has_value") and "value" not in (rec.get("date of birth") or {}):
            lines.append(f"{qid}: birth date missing")
        if spec.get("death_has_value") and "value" not in (rec.get("date of death") or {}):
            lines.append(f"{qid}: death date missing")
        if "open_reign" in spec:
            lines.extend(_check_open(qid, rec, spec["open_reign"]))
    return lines


def _labels_sparql(qids, batch_size, *, retries, timeout):
    out = {}
    for start in range(0, len(qids), batch_size):
        batch = qids[start:start + batch_size]
        data = query(labels_query(batch), retries=retries, timeout=timeout)
        for row in iter_bindings(data):
            qid = _qid_from_uri(row.get("item"))
            if qid not in set(batch):
                continue
            label = row.get("itemLabel")
            description = row.get("itemDescription")
            # The label service substitutes the bare QID when no English label exists.
            if label == qid:
                label = None
            if description == qid:
                description = None
            out[qid] = {"label": label, "description": description}
        for qid in batch:
            out.setdefault(qid, {"label": None, "description": None})
    return out


def labels_query(qids):
    values = " ".join(f"wd:{qid}" for qid in _qid_list(qids))
    return (
        f"{_PREFIXES}# royaltree wdqs labels\n"
        "SELECT ?item ?itemLabel ?itemDescription WHERE {\n"
        f"  VALUES ?item {{ {values} }}\n"
        '  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }\n'
        "}\n"
    )


def _labels_action_api(qids):
    entities = wikidata.get_entities(qids, props="labels|descriptions")
    out = {}
    for qid in qids:
        entity = entities.get(qid) or {}
        out[qid] = {
            "label": ((entity.get("labels") or {}).get("en") or {}).get("value"),
            "description": ((entity.get("descriptions") or {}).get("en") or {}).get("value"),
        }
    return out


def _new_statement(row):
    statement = {
        "pid": row.get("pid"),
        "rank": _rank(row.get("rank")),
        "snak": row.get("snak"),
        "item": None,
        "time": row.get("time"),
        "precision": _maybe_int(row.get("precision")),
        "starts": [],
        "ends": [],
        "ofs": [],
        "rev": _maybe_int(row.get("rev")),
    }
    _take_value(statement, row)
    _take_qualifiers(statement, row)
    return statement


def _merge_statement(statement, row):
    if statement["rank"] is None:
        statement["rank"] = _rank(row.get("rank"))
    if not statement["snak"]:
        statement["snak"] = row.get("snak")
    if statement["time"] is None and row.get("time"):
        statement["time"] = row["time"]
        statement["precision"] = _maybe_int(row.get("precision"))
    rev = _maybe_int(row.get("rev"))
    if rev is not None and (statement["rev"] is None or rev > statement["rev"]):
        statement["rev"] = rev
    _take_value(statement, row)
    _take_qualifiers(statement, row)


def _take_value(statement, row):
    if statement["pid"] in _DATE_PROPS or statement["snak"] != "value" or statement["item"]:
        return
    statement["item"] = _qid_from_uri(row.get("value"))


def _take_qualifiers(statement, row):
    if row.get("start") is not None and row.get("startPrec") is not None:
        date = {"time": row["start"], "precision": int(row["startPrec"])}
        if date not in statement["starts"]:
            statement["starts"].append(date)
    if row.get("end") is not None and row.get("endPrec") is not None:
        date = {"time": row["end"], "precision": int(row["endPrec"])}
        if date not in statement["ends"]:
            statement["ends"].append(date)
    of = _qid_from_uri(row.get("of"))
    if of and of not in statement["ofs"]:
        statement["ofs"].append(of)


def _record(qid, statements):
    by_pid = {}
    revision = None
    allowed = set(_SINGLE + _MULTI)
    for statement in statements:
        pid = statement["pid"]
        if pid not in allowed or statement["rank"] not in _RANK_SCORE:
            continue
        if pid in _DATE_PROPS and statement["snak"] == "value":
            if statement["precision"] is None or not statement["time"]:
                continue
            try:
                split_time(statement["time"])
            except ValueError:
                continue
        if pid not in _DATE_PROPS and statement["snak"] == "value" and not statement["item"]:
            continue
        by_pid.setdefault(pid, []).append(statement)
        if statement["rev"] is not None:
            revision = statement["rev"] if revision is None else max(revision, statement["rev"])
    record = {"id": qid}
    if revision is not None:
        record["revision"] = revision
    single = set(_SINGLE)
    for pid in _SINGLE + _MULTI:
        group = by_pid.get(pid)
        if not group:
            continue
        name = wikidata.PROPERTIES[pid]
        if pid in single:
            collapsed = _collapse(group)
            if collapsed:
                record[name] = collapsed
        else:
            values = [value for value in (_multi_value(statement) for statement in group) if value]
            if values:
                record[name] = sorted(values, key=_multi_key)
    return record


def _collapse(statements):
    best_score = max(_RANK_SCORE[statement["rank"]] for statement in statements)
    best = [statement for statement in statements if _RANK_SCORE[statement["rank"]] == best_score]
    rank = best[0]["rank"]
    unknown = any(statement["snak"] == "somevalue" for statement in best)
    novalue = any(statement["snak"] == "novalue" for statement in best)
    values = []
    for statement in best:
        if statement["snak"] != "value":
            continue
        if statement["pid"] in _DATE_PROPS:
            values.append({"time": statement["time"], "precision": statement["precision"]})
        else:
            values.append({"id": statement["item"]})
    values = _dedupe(values)
    if len(values) == 1:
        out = {"rank": rank, "value": values[0]}
    elif len(values) > 1:
        out = {"rank": rank, "tie": True,
               "values": sorted(values, key=lambda value: json.dumps(value, sort_keys=True))}
    elif unknown:
        out = {"rank": rank, "unknown": True}
    elif novalue:
        out = {"rank": rank, "novalue": True}
    else:
        return None
    if unknown and ("value" in out or out.get("tie")):
        out["unknown"] = True
    return out


def _dedupe(values):
    out = []
    for value in values:
        if value not in out:
            out.append(value)
    return out


def _multi_value(statement):
    out = {"rank": statement["rank"]}
    if statement["snak"] == "value":
        if not statement["item"]:
            return None
        out["id"] = statement["item"]
    elif statement["snak"] == "somevalue":
        out["unknown"] = True
    elif statement["snak"] == "novalue":
        out["novalue"] = True
    else:
        return None
    start = _one(statement["starts"])
    end = _one(statement["ends"])
    of = _one(statement["ofs"])
    if start is not None:
        out["start"] = start
    if end is not None:
        out["end"] = end
    if of is not None:
        out["of"] = of
    return out


def _one(items):
    if not items:
        return None
    if len(items) == 1:
        return items[0]
    return list(items)


def _multi_key(value):
    start = value.get("start")
    if isinstance(start, list):
        start_time = start[0]["time"] if start else ""
    elif isinstance(start, dict):
        start_time = start.get("time") or ""
    else:
        start_time = ""
    return (0 if value["rank"] == "preferred" else 1, value.get("id") or "", start_time)


def _value_id(field):
    if not field:
        return None
    if field.get("tie"):
        return "tie:" + ",".join(value.get("id", "?") for value in field.get("values", []))
    if "value" in field and "id" in field["value"]:
        return field["value"]["id"]
    if field.get("unknown"):
        return "unknown"
    if field.get("novalue"):
        return "novalue"
    return None


def _check_date(qid, field, got, spec):
    if not got or "value" not in got:
        return [f"{qid}: {field} missing"]
    if got.get("tie"):
        return [f"{qid}: {field} is a tie"]
    value = got["value"]
    lines = []
    if "precision" in spec and value.get("precision") != spec["precision"]:
        lines.append(f"{qid}: {field} precision {value.get('precision')} != {spec['precision']}")
    if "text" in spec:
        text = format_date(value)
        if text != spec["text"]:
            lines.append(f"{qid}: {field} {text!r} != {spec['text']!r}")
    return lines


def _check_tie(qid, field, got, expected):
    """The field is an explicit tie of these ``{time, precision}`` values.

    A tie has no singular ``value``. This is not ``death_has_value``.
    """
    if not isinstance(got, dict) or not got.get("tie") or "value" in got:
        return [f"{qid}: {field} is not an explicit tie"]
    got_pairs = sorted((item.get("time"), item.get("precision")) for item in got.get("values") or [])
    want_pairs = sorted((item.get("time"), item.get("precision")) for item in expected)
    if got_pairs != want_pairs:
        return [f"{qid}: {field} tie {got_pairs!r} != {want_pairs!r}"]
    return []


def _check_open(qid, rec, spec):
    year = spec["year"]
    want_id = spec.get("id")
    for position in rec.get("position held") or []:
        if "end" in position:
            continue
        start = position.get("start")
        if isinstance(start, list):
            start = start[0] if start else None
        if not isinstance(start, dict) or "time" not in start:
            continue
        if split_time(start["time"])[0] != year:
            continue
        if want_id and position.get("id") != want_id:
            continue
        return []
    extra = f" ({want_id})" if want_id else ""
    return [f"{qid}: no open position in {year}{extra}"]
