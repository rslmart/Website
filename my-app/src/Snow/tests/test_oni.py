"""CPC ONI rows, pinned from oni.ascii.txt.

Snow.pipeline.oni parses the table. Snowfall season S is the ANOM on the
DJF row whose year is S+1. This test reads the recorded excerpt and does
not fetch CPC.
"""

import json
from pathlib import Path

from Snow.pipeline.oni import enso_strength, oni_document

EXCERPT = Path(__file__).resolve().parent / "fixtures" / "oni_excerpt.ascii.txt"
PAGE = Path(__file__).resolve().parents[1] / "SnowPage.jsx"
PUBLISHED = Path(__file__).resolve().parents[3] / "public" / "snow" / "oni.json"
FETCHED_AT = "2026-11-17"


def _expected_seasons(text):
    expected = {}
    for line in text.splitlines():
        parts = line.split()
        if len(parts) == 4 and parts[0] == "DJF":
            expected[str(int(parts[1]) - 1)] = float(parts[3])
    return expected


def test_regenerated_values_match_djf_for_1999_through_2025():
    text = EXCERPT.read_text()
    doc = oni_document(text, FETCHED_AT)
    expected = _expected_seasons(text)
    assert set(expected) == {str(year) for year in range(1999, 2026)}
    assert doc["seasons"] == expected
    assert "2026" not in doc["seasons"]
    assert doc["latest"] == {"season": "ASO", "value": 2.46, "year": 2026}
    assert doc["fetchedAt"] == FETCHED_AT


def test_1999_and_2009_are_moderate_not_strong():
    doc = oni_document(EXCERPT.read_text(), FETCHED_AT)
    assert doc["seasons"]["1999"] == -1.47
    assert doc["seasons"]["2009"] == 1.47
    assert enso_strength(doc["seasons"]["1999"]) == "moderate"
    assert enso_strength(doc["seasons"]["2009"]) == "moderate"
    assert enso_strength(-1.66) == "strong"
    assert enso_strength(1.5) == "strong"


def test_non_djf_rows_are_not_season_values():
    text = EXCERPT.read_text()
    assert "JFM" in text and "ASO" in text
    doc = oni_document(text, FETCHED_AT)
    assert doc["seasons"]["1999"] != -1.26
    assert "2026" not in doc["seasons"]


def test_page_does_not_import_oni_at_build_time():
    source = PAGE.read_text()
    assert "import oni" not in source
    assert "/snow/oni.json" in source


def test_published_oni_matches_the_excerpt():
    published = json.loads(PUBLISHED.read_text())
    doc = oni_document(EXCERPT.read_text(), published["fetchedAt"])
    assert published["seasons"] == doc["seasons"]
    assert published["latest"] == {"season": "ASO", "value": 2.46, "year": 2026}
    assert published["fetchedAt"]
