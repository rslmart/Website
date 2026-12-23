"""The four published precision rows, read from the committed gzip files.

Offline. No network and no store. Every copy in nodes and extendedNodes is
checked, including the house files that repeat one person.
"""
import json

import validate
from royaltree import wdqs

# file -> sections that already contained the person. A new file fails the test.
WHERE = {
    "Q462856": {"England.json.gz": {"nodes"}},
    "Q3495067": {
        "Anscarids.json.gz": {"nodes"},
        "Burgundy_family.json.gz": {"nodes"},
        "Capet_family.json.gz": {"nodes"},
        "Capetian_House_of_Anjou.json.gz": {"nodes"},
        "Capetian_dynasty.json.gz": {"nodes"},
        "England.json.gz": {"nodes", "extendedNodes"},
        "House_of_Anjou.json.gz": {"nodes"},
        "House_of_Ascania_in_Brandenburg.json.gz": {"nodes"},
        "House_of_Blois.json.gz": {"nodes"},
        "House_of_Burgundy_Castile_and_Le_n.json.gz": {"nodes"},
        "House_of_Burgundy_Portugal.json.gz": {"nodes"},
        "House_of_Dunkeld.json.gz": {"nodes"},
        "House_of_Flanders.json.gz": {"nodes"},
        "House_of_Hohenstaufen.json.gz": {"nodes"},
        "House_of_Holland.json.gz": {"nodes"},
        "House_of_Lorraine.json.gz": {"nodes"},
        "House_of_Normandy.json.gz": {"nodes"},
        "House_of_Plantagenet.json.gz": {"nodes"},
        "House_of_Stuart.json.gz": {"nodes"},
        "House_of_Welf.json.gz": {"nodes"},
        "House_of_Wessex.json.gz": {"nodes"},
        # The 2026-12-23 new trees add enough people to make this house.
        "Reginarid_dynasty.json.gz": {"nodes"},
        "Scotland.json.gz": {"extendedNodes"},
    },
    "Q43274": {"England.json.gz": {"nodes", "extendedNodes"}},
    "Q45068": {
        "House_of_Bernadotte.json.gz": {"nodes"},
        "Sweden.json.gz": {"nodes", "extendedNodes"},
    },
}

CHARLES_CLOSED = [
    {"end cause": "House of Lords Act 1999", "end time": "+1999-11-11T00:00:00Z",
     "id": "Q18952564", "label": "member of the House of Lords"},
    {"end cause": "succession to a peerage", "end time": "+2021-04-09T00:00:00Z",
     "id": "Q2762318", "label": "heir apparent",
     "start time": "+1948-11-14T00:00:00Z"},
    {"end time": "+2022-09-08T00:00:00Z", "id": "Q180729",
     "label": "Prince of Wales", "start time": "+1958-07-26T00:00:00Z"},
    {"end cause": "accession of Charles III", "end time": "+2022-09-08T00:00:00Z",
     "id": "Q113879628", "label": "Heir Apparent of the United Kingdom",
     "start time": "+1952-01-01T00:00:00Z"},
]
# Offices the typed positions query added; the offices above keep their end
# cause. Predecessor/successor links are not published. An open reign is a
# start with no end. Every office is
# labelled since the 2026-11-19 rebuild, and the heir-apparent "of" (P642) is
# gone from Wikidata (checked 2026-12-23: the statement now uses P2210).
CHARLES_ADDED = [
    {"id": "Q116046099", "start time": "+1977-01-01T00:00:00Z", "label": "President of the National Rifle Association"},
    {"id": "Q1346992", "start time": "+2022-09-08T00:00:00Z", "label": "Duke of Lancaster"},
    {"id": "Q14931511", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Canada"},
    {"id": "Q14931512", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Australia"},
    {"id": "Q14931517", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of New Zealand"},
    {"id": "Q16153574", "start time": "+2022-09-08T00:00:00Z", "label": "Lord High Admiral"},
    {"end time": "+1983-01-01T00:00:00Z", "id": "Q23902459",
     "start time": "+1982-01-01T00:00:00Z", "label": "President of the British Medical Association"},
    {"id": "Q26869636", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Antigua and Barbuda"},
    {"id": "Q26869642", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of the Bahamas"},
    {"id": "Q26869646", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Grenada"},
    {"id": "Q26869648", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Jamaica"},
    {"id": "Q26869650", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Saint Kitts and Nevis"},
    {"id": "Q26869653", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Saint Vincent and the Grenadines"},
    {"id": "Q280751", "start time": "+2022-09-08T00:00:00Z", "label": "Lord of Mann"},
    {"id": "Q28841847", "label": "Member of the Privy Council of the United Kingdom"},
    {"id": "Q3052674", "start time": "+2022-09-08T00:00:00Z", "label": "Supreme Governor of the Church of England"},
    {"id": "Q34517433", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Belize"},
    {"id": "Q34517722", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Saint Lucia"},
    {"id": "Q34517851", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Tuvalu"},
    {"id": "Q34518009", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of the Solomon Islands"},
    {"id": "Q34518124", "start time": "+2022-09-08T00:00:00Z", "label": "monarch of Papua New Guinea"},
    {"id": "Q460057", "start time": "+2022-09-08T00:00:00Z", "label": "Head of the Commonwealth"},
]
CARL_CLOSED = [
    {"end time": "+1973-09-15T00:00:00Z", "id": "Q207293",
     "label": "crown prince", "start time": "+1950-10-29T00:00:00Z"},
]


def _copies(files, qid):
    found = {}
    for name, payload in files.items():
        if not isinstance(payload, dict):
            continue
        for section in ("nodes", "extendedNodes"):
            person = (payload.get(section) or {}).get(qid)
            if person is not None:
                found.setdefault(name, {})[section] = person
    return found


def _signed(date):
    """The build publishes wikibase:timeValue without the leading "+" (since the
    2026-11-19 rebuild); validate.py and the page read both forms."""
    return {**date, "time": wdqs.published_time(date["time"])}


def _offices(person):
    """Offices with signed times, in a stable order.

    The rebuild orders offices preferred rank first, then by id; the tests
    compare the set, not that order.
    """
    out = []
    for office in person.get("position held") or []:
        office = dict(office)
        for key in ("start time", "end time"):
            if isinstance(office.get(key), dict):
                office[key] = wdqs.published_time(office[key]["time"])
        out.append(office)
    return sorted(out, key=lambda office: json.dumps(office, sort_keys=True))


def _same(people):
    blobs = {json.dumps(person, sort_keys=True) for person in people}
    assert len(blobs) == 1


def test_published_precision_rows_match_wikidata():
    files = validate.load_dir(validate.PUBLIC_DIR)
    copies = {qid: _copies(files, qid) for qid in WHERE}
    for qid, where in WHERE.items():
        assert copies[qid].keys() == where.keys()
        for name, sections in where.items():
            assert copies[qid][name].keys() == sections

    ealdgyth = [person for sections in copies["Q462856"].values() for person in sections.values()]
    _same(ealdgyth)
    birth, death = _signed(ealdgyth[0]["date of birth"]), _signed(ealdgyth[0]["date of death"])
    assert birth == {"time": "+1100-01-01T00:00:00Z", "precision": 7}
    assert death == {"time": "+1100-01-01T00:00:00Z", "precision": 7}
    assert wdqs.format_date(birth) == "c. 12th century"
    assert wdqs.format_date(death) == "c. 12th century"
    assert "position held" not in ealdgyth[0]
    assert ealdgyth[0]["father"] == "Q271362" and ealdgyth[0]["mother"] == "Q96088549"

    older = [person for sections in copies["Q3495067"].values() for person in sections.values()]
    _same(older)
    assert len(older) == 24
    birth = _signed(older[0]["date of birth"])
    assert birth == {"time": "+0990-01-01T00:00:00Z", "precision": 8}
    assert wdqs.format_date(birth) == "990s"
    assert "date of death" not in older[0]
    assert "position held" not in older[0]
    assert older[0]["father"] == older[0]["mother"] == "Q103560123"

    charles = [person for sections in copies["Q43274"].values() for person in sections.values()]
    _same(charles)
    assert _signed(charles[0]["date of birth"]) == {"time": "+1948-11-14T00:00:00Z", "precision": 11}
    assert "date of death" not in charles[0]
    assert charles[0]["father"] == "Q80976" and charles[0]["mother"] == "Q9682"
    assert charles[0]["image"] == ["King Charles III (July 2023).jpg"]
    uk = {"id": "Q9134365", "start time": "+2022-09-08T00:00:00Z",
          "label": "monarch of the United Kingdom"}
    assert _offices(charles[0]) == _offices({"position held": CHARLES_CLOSED + [uk] + CHARLES_ADDED})
    assert "end time" not in uk

    carl = [person for sections in copies["Q45068"].values() for person in sections.values()]
    _same(carl)
    assert _signed(carl[0]["date of birth"]) == {"time": "+1946-04-30T00:00:00Z", "precision": 11}
    assert "date of death" not in carl[0]
    assert carl[0]["father"] == "Q347374" and carl[0]["mother"] == "Q57626"
    assert carl[0]["image"][0] == "Crafoord Prize D81 9141 (42282165922) (cropped).jpg"
    sweden = {"id": "Q1268572", "start time": "+1973-09-15T00:00:00Z",
              "label": "Monarch of Sweden"}
    assert _offices(carl[0]) == _offices({"position held": CARL_CLOSED + [sweden]})
    assert "end time" not in sweden
