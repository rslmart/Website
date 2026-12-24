# Royalty data pipeline

Builds the datasets behind the royal tree charts (`/RoyalTree`). The ordered
monarch lists are scraped from English Wikipedia. Person facts used by `build`
come from the Wikidata Query Service
([`royaltree/wdqs.py`](royaltree/wdqs.py)): typed rows with rank and precision,
stored as kind `wdqs`. The walk projects a single best-rank QID into a
father, mother or child link and leaves a tie explicit. Dates reach the page
as `{time, precision}`. Kind `person` rows stay, and `parse_person` is still
the legacy parser used when a row is refreshed through `wbgetentities`, and
for the image, places and occupation of a person the walk keeps who has no
`person` row yet.
Labels try WDQS first and fall back to `wbgetentities` when WDQS does not
answer. Portraits come from Wikimedia Commons.

Everything except portraits runs through one command, `python -m royaltree`
([`royaltree/`](royaltree/)), over one local entity store
(`data/royaltree.sqlite`).

## Setup

Python **3.11 or newer** is required (the code uses `match`). The version is
pinned in [`.python-version`](.python-version) (3.11) and
[`pyproject.toml`](pyproject.toml) (`requires-python >= 3.11`). Dependencies
are locked in [`uv.lock`](uv.lock): requests and beautifulsoup4 for the
pipeline, plus pillow for the portrait script. pytest is a dev
dependency (`uv sync` installs it; `requirements.txt` leaves it out).

With [uv](https://docs.astral.sh/uv/) (recommended):

```bash
cd my-app/src/Royalty/Data
uv sync --frozen            # creates .venv/ from uv.lock
uv run python -m royaltree --help
uv run pytest               # offline unit tests
```

Without uv, use the hash-pinned export in [`requirements.txt`](requirements.txt):

```bash
cd my-app/src/Royalty/Data
python3.11 -m venv .venv
source .venv/bin/activate
pip install --require-hashes -r requirements.txt
python -m royaltree --help
```

`.venv/` is git-ignored. After changing a dependency in `pyproject.toml`, run
`uv lock`, then regenerate `requirements.txt` with
`uv export --frozen --no-dev --no-emit-project --format requirements-txt -o requirements.txt`.

Run the commands from this directory (`python -m` needs it on the path).
`--data-dir` (default `data/`) and `--out-dir` (default
`../../../public/royalty`) can point anywhere.

## Commands

```bash
# Rebuild one tree from the store with no network (seconds; any request is an error).
# build rewrites the combined files from the store's trees, so it refuses when the
# store lacks a tree that is already published (e.g. a fresh clone: run
# import-legacy or build --all first; --allow-dropped-trees drops one on purpose).
python -m royaltree build England --offline

# Rebuild every tree offline (about 10 s), then compare with the committed payloads
python -m royaltree build --all --offline
python -m royaltree diff                      # validate.py diff --base HEAD

# Build a tree, fetching only people and labels the store doesn't have yet.
# A missing monarch list is scraped first; --lists forces a re-scrape.
python -m royaltree build Thailand

# Update the store only (no files written)
python -m royaltree fetch England

# Pick up Wikidata edits: check revisions (props=info, 50 per request) and
# refetch only the people whose revision changed. --since skips rows already
# verified after that date. Refuses to refetch more than --max-refetch (2000).
python -m royaltree fetch England --refresh --since 2026-11-01

# Offline: rebuild houses and every payload from the committed combined files
# (works on a fresh clone without a store)
python -m royaltree split

# Schema + invariants, and the data-level diff (see below)
python -m royaltree check
python -m royaltree diff --base master -v

# One-time migration of the old data/*.json caches (no network). Refuses if the
# store already holds fetched people (--force replaces them with the old snapshots).
python -m royaltree import-legacy --from /path/to/old/data

# After the migration: refetch the people whose old caches disagreed (see
# Refreshing data). --conflicts-only records that set for an already-migrated
# store without re-importing.
python -m royaltree import-legacy --from /path/to/old/data --conflicts-only
python -m royaltree fetch --all --refresh-conflicts --max-refetch 5000 --maxlag 30

# Compare every scraped list with data/monarch_list.json. Writes nothing.
python -m royaltree lists --all --check

# The only lists mode that writes monarch_list.json.
python -m royaltree lists --all --apply
```

Options shared by every command: `--data-dir`, `--out-dir`, `--offline`,
`--max-requests N` (default 3000: the run stops cleanly at the cap and the next
run resumes) and `--summary-json PATH`. Tree commands also take `--all`,
`--lists`, `--refresh`, `--since DATE`, `--refresh-conflicts`, `--max-refetch N`,
`--fresh-membership` and `--allow-dropped-trees` (see [Store](#the-entity-store)).

Every run ends with a summary on stderr. It is also stored in the store's `runs`
table:

```
== royaltree build: ok in 8.28s; 0 requests, 0 429s, 0 maxlag waits, 0 5xx, 0 network errors, waited 0.0s
   traverse:England                 0.15s      0 req   0 429
   combine                          ...
```

Portraits are a separate script, covered under [Portraits](#portraits).

## Checking and diffing the payloads

[`validate.py`](validate.py) checks and compares `public/royalty/` offline. Both
commands are read-only and take a few seconds.

```bash
# Schema + invariants for every payload. Exit 1 on any issue not in the allow-list.
# Without --offline, check then spot-checks nine pinned people against live
# Wikidata (best-rank parents, dates with precision, open reigns) and prints
# drift. Drift does not change the exit code. A missing person does.
python -m royaltree check
python -m royaltree check --offline   # payloads only, no network
# or: python validate.py check; add -v to list every failure, --json for tooling

# Data-level diff against a git ref (default HEAD) or a directory
python validate.py diff
python validate.py diff --base master
python validate.py diff --base /path/to/old/royalty -v   # -v prints each change as JSON
```

`check` validates each file against a JSON Schema subset for its type
(monarchy, house, person record, `index.json`, `houses.json`) and these
invariants:

- the node key equals the record's `id`; no one is their own parent; father and
  mother differ;
- birth is not after death, and each parent in the payload was born before the
  child (compared at the shared precision: `-00-00` means year only);
- every `monarchList` and `successionList` ID is in `nodes`, and no succession
  path is empty;
- every person in a monarchy's `nodes` (not `extendedNodes`, not house payloads)
  participates in at least one qualifying edge under the shared helper in
  [`Edges.py`](Edges.py): father/mother edges count only when both endpoints are
  in `nodes`, spouse and sibling edges count only when reciprocal. True orphans
  (none) are dropped by `_important_nodes` and their QIDs pruned from
  `successionList` and `monarchList` (empty paths removed); connected monarch-
  family groups, including those with no blood path to the main lineage, are kept.
  Component analysis is audit-time only;
- house members are in `nodes`, their ranks equal `Ranks.rank_tier`, and house
  monarchs are members;
- `index.json` and `houses.json` match the files on disk, and a person's record
  is identical in every file. A same-parent pair is printed with both QIDs
  even when the allow-list accepts it (Q3495067's father and mother are both
  Q103560123).

`index.json` is `{generatedAt, sourceWindow, monarchies}`. `generatedAt` is the
end of `sourceWindow`, the earliest and latest fetch time of `person` and
`wdqs` rows in the store (legacy import times are not a bound). A list of
names still checks. `diff` compares the monarchy names only, so a new stamp
on the same trees is not a data change. The page footer shows `generatedAt`
as "Data as of".

Known current issues are allowed in [`check_allowlist.py`](check_allowlist.py),
with a reason and the step expected to fix each. Small rules list their subjects
there; the bulk rules (dates, empty paths, missing monarchs) keep them in
`check_allowlist.json`. `python validate.py check --update-allowlist` rewrites
that JSON from the current output: review its diff, which should only shrink
unless the change explains why. Allow-list entries that no longer occur are
printed as stale.

`diff` reports, per changed file: people added, removed, changed (with field
names) or moved between `nodes` and `extendedNodes`; parent and succession
edges added or removed; `monarchList`/`successionList` changes, including pure
reorders; list fields whose items only changed order; and house member and rank
changes. Gzip headers, JSON key order and node order are ignored.

Use both as evidence for a data change: run `check`, then `diff` against the
commit before the change, and explain every change it reports.

Rebuild and audit flow for the unconnected-node fix: rebuild payloads from the
committed combined files with `python -m royaltree split` (or
`build --all --offline`), run `python -m royaltree check`, and confirm zero
`unconnected-node` violations and no `succession-dangling`, `monarch-missing`
or `empty-succession-path` issues. Compare with `validate.py diff` against the
pre-change payloads: only orphan-node removals and their derived-list/reference
removals should appear. Published payloads are rebuilt and deployed separately
after explicit approval; this slice does not rebuild them.

Unit tests for these tools (tiny inline fixtures, no network):

```bash
uv run pytest
```

## Stages of a build

`python -m royaltree build <M...>` runs these stages (each is timed in the
summary):

| Stage | Code | Network (skipped with `--offline`) | Writes |
|---|---|---|---|
| `lists` (only if a list is missing, or `--lists`) | `GetListOfMonarchs.get_monarch_lists` | Wikipedia + Wikidata | `data/monarch_list.json` |
| `refetch-conflicts` (only with `--refresh-conflicts`) | `cli.refresh_conflicts` | Wikidata | store |
| `revision-check`, `refetch` (only with `--refresh`/`--since`) | `cli.refresh` | Wikidata `props=info` | store |
| `traverse:<M>` per requested tree | `graph.traverse_tree` | WDQS facts query for people not in the store; after the walk, the dates query and the positions query in batches of 400 for the people the tree kept. The walk does not fetch inverse edges. Then `wbgetentities` (50 per request) for kept people with no `person` row, for image, places and occupation. `wbgetentities` for labels only if a label query fails | store: kind `wdqs`, kind `person` for kept people who had none (existing `person` rows are left in place), the tree's paths, ancestors and member set |
| `combine` (every stored tree) | `build.combine` | WDQS labels, then `wbgetentities` if WDQS does not answer | nothing yet |
| `write-combined` | `build.write_combined` | | `data/monarchy_data.json`, `monarchy_family_trees.json`, `monarchy_ancestors.json` |
| `houses` | `BuildHouses.build_houses` | | `data/houses.json` |
| `split` | `SplitDataForFrontend` | | `public/royalty/*`, removes payloads no longer indexed |

`fetch` runs `lists` to `combine` and writes no files. `split` runs `houses` and
`split` only.

### Monarch lists

Every tree is one entry in [`royaltree/monarchies.json`](royaltree/monarchies.json):
the Wikipedia page, a strategy (`navbox`, `tables`, `heading` or `egypt`),
that strategy's param, an optional title blocklist, `stop_after` and
`insert_after` (`{title: earlier title}` for a ruler the page leaves out), or
`union_of` other trees. `ancestor` is `european`, `deep` or `none`. The file
is checked against that schema when the registry is imported.

`scrape_monarchy` reads the entry. A navbox is chosen by its visible title,
with punctuation and `/` ignored, not by the `aria-labelledby` id. Article
titles are resolved to Q-IDs in batches through the Wikipedia API, and only
humans (`P31 = Q5`) are kept. `Chinggisids` is the union of the Mongol lists
already scraped in this run; it does not read `monarch_list.json`. A missing
navbox, table or heading fails that tree with a message and the run continues.

Check every new list for people who are not this realm's rulers (other
realms' monarchs, regents, consorts, pretenders) and block them by title. The
2026-12-23 trees block: Kievan Rus, Olga of Kiev (regent); Ptolemaic, the 11
wives the "Rulers and consorts" list names only as consorts (Thaïs, Artakama,
Eurydice, Berenice I, Arsinoe I-III, Berenice II, Cleopatra I, Cleopatra IV,
Cleopatra Selene) and Ptolemy Apion, king of Cyrene; Savoy, Thomas II (regent) and Thomas Francis of Carignano.
Sicily and Goryeo block no one (Goryeo's table-header links and Ptolemaic's
Cyrene and Cleopatra VI are dropped by the humans-only filter).
Vseslav of Polotsk (Q497915), grand prince of Kiev from September 1068 to
April 1069, is not on the source page at all (its table goes from Iziaslav I's
1054 reign straight to Sviatoslav II in 1073), so Kievan Rus adds him with
`insert_after`, right after Iziaslav I. Every other ruler in the page's two
tables is in the list.

**Adding a tree to a stale store.** `build` rewrites the combined files from
every tree in the store, so on a store that predates hand-checked corrections it
would undo them. Build the new trees with `--data-dir` and `--out-dir` pointing
at a scratch copy of the store and the committed combined files. The online
build also fetches the image, places and occupation of kept people who have no
`person` row (`Retriever.attach_display_fields`), so no separate backfill is
needed. Then copy only the new trees' lists, succession paths, ancestors and the people new to the
pool into the committed combined files (an existing person keeps the committed
record) and run `split`. `validate.py diff` must show no change to an existing
monarchy payload; house payloads may gain members.

`python -m royaltree lists --check` prints, per tree, the QIDs added, removed
and reordered versus `data/monarch_list.json`, and writes nothing. `--apply`
is the only flag that writes. `build` / `fetch` still scrape only when a list
is missing or with `--lists`.

### People and succession paths

`royaltree/wikidata.py` parses each entity into a person record with the fields
in `PROPERTIES`: parents (`P22`/`P25`), spouses (`P26`), children (`P40`),
siblings (`P3373`), family (`P53`), dates, places, titles, positions with their
qualifiers, and more. The `from`/`to` keys deliberately merge `replaces`/
`follows` and `replaced by`/`followed by`. `graph.family_tree` then runs a
level-batched BFS over family edges from each monarch to the earliest of the
next five in the list. It is capped by `MAX_BFS_DEPTH` (8) and `MAX_BFS_NODES`
(4000) and records `[]` when no path is found.

`royaltree/wdqs.py` fetches those rows. It POSTs to
`https://query.wikidata.org/sparql` (`Accept: application/sparql-results+json`)
in sequential `VALUES` batches of 400, through the same HTTP session as the
Action API. A full fetch is three queries: facts and family relations together,
dates on their own (`wikibase:timeValue` stays off the facts query), then
positions. The walk sends only the facts query. After succession and the
ancestor walk it sends the dates query and the positions query once, still in
batches of 400, over the people the tree kept. Single-valued facts (parents,
sex, family, birth, death) use the best rank: preferred over normal, deprecated
never, and a tie or an unknown
value is stored explicitly. Positions, titles, spouses, children and siblings
keep every non-deprecated statement and its rank, including a position with no
end date. As each level is fetched, a parent who lists the child is linked
even when the child does not, and the reverse, using the statements on the
fetched records. A separate ``fetch_inverse`` query can find a person who is
on nobody's fetched statement; the walk does not call it, because that lookup
took about 15s for 40 people. The succession search then runs on the fetched
graph. Dates are
`{time, precision}`. `format_date` renders them (a century is
`c. 12th century`, a decade is `990s`). At year precision and finer,
astronomical year 0 is 1 BCE; at millennium, century and decade precision,
year 0 stays in the positive block. The page uses the same helper for the
node label and the tooltip. Labels come from WDQS, and from `wbgetentities`
when WDQS does not answer. Pinned responses live in
[`tests/fixtures/wdqs_pinned.json`](tests/fixtures/wdqs_pinned.json);
`uv run python -m royaltree.wdqs_drift` reports live drift and is not part of
pytest.

### Ancestors

`graph.gather_ancestors` follows `father`/`mother` out to 5 generations from
every listed monarch and adds the siblings of each ancestor, for trees whose
registry `ancestor` is `european`, so multi-monarchy views show shared ancestry.
Trees marked `deep` (the Mongol houses) get a deeper (12), sibling-free pass
that reconnects the khanates to Genghis Khan. `none` skips the ancestor stage.
A parent link is the single best-rank father or mother. A tie is not used as
that link. A child who does not list a parent is still connected when the
parent lists the child, and the reverse.

### Labels and combine

`build.combine` derives the combined files from the store for **every** stored
tree. Each tree contributes its succession nodes plus their parents, spouses
and siblings, and its labelled ancestors. Every contribution is limited to the
tree's member set (the people its own traversals requested). Display-only
Q-IDs (places, titles, positions, qualifiers) become English labels. The
relationship fields (`id`, `father`, `mother`, `spouse`, `child`, `sibling`,
`relative`, `from`, `to`) stay as Q-IDs. Because each person has one store
record and membership depends only on the tree's own traversal, rebuilding one
tree never changes another tree's people, whatever the build order.

**Known bug:** `unmarried partner` is labelled (names, not Q-IDs) before
membership is computed, so partners never reach the combined data. It is kept
as-is for payload stability and will be fixed in `-wdqs-fetch`.

### Houses

`BuildHouses.build_houses` groups everyone in the combined pool by `family`
(`P53`), merges obvious variants through `HOUSE_ALIASES`, and keeps houses
with at least `MIN_HOUSE_MEMBERS` (20). Each member gets a `Ranks.rank_tier`
score, a heuristic over occupation, position, noble title, label and
description, refined by a curated Q-ID map. Each house also carries a
father/mother ancestor pool capped at `ANCESTOR_DEPTH` (8), so the frontend can
connect a rank-filtered subset into one subtree.

### Frontend payloads

`SplitDataForFrontend` writes one gzipped JSON file per monarchy and per house
into `my-app/public/royalty/`, plus `index.json` (monarchy names) and
`houses.json` (house index). It also removes `.json.gz` files that are no
longer indexed, for example a house that fell under 20 members. The output is
byte-deterministic (sorted nodes, gzip `mtime=0`) and every file is written
atomically. The payload contract is described in [`../README.md`](../README.md).

`_important_nodes` applies the shared edge rule from [`Edges.py`](Edges.py):
succession members plus their father/mother, then true orphans (people with no
qualifying edge) are dropped; their QIDs are pruned from `successionList` and
`monarchList` and any resulting empty succession path is removed. Connected
monarch-family groups stay intact whether or not they reach the main lineage.

## The entity store

`data/royaltree.sqlite` (git-ignored, about 65 MB after the migration) is the
only cache. It has three tables:

- `entities(qid, kind, data, source, lastrevid, fetched_at, checked_at)`: one
  row per QID and kind. `kind` is `person` (parsed record) or `label`. `source`
  is `wbgetentities`, `legacy:<file>`, or `wdqs`. `lastrevid` is the Wikidata
  revision the row reflects (NULL for imported rows). Kind `wdqs` (source
  `wdqs`) holds the typed SPARQL record; `build` still writes `person`.
- `trees(monarchy, name, data)`: per-tree `family_tree` (succession paths),
  `ancestors` (closure) and `touched` (member set).
- `runs`: one summary per run.

Each 50-ID batch is committed in one transaction (WAL journal), so a killed or
interrupted run keeps every finished batch and corrupts nothing. Rerunning the
same command resumes: it finds those people in the store and fetches only the
rest. An advisory lock (`royaltree.sqlite.lock`) stops a second writer.

The member set is **sticky**. A run adds what it requested to the tree's
earlier set, as the old per-tree caches did, so relatives that only an earlier
run fetched stay in the tree. `--fresh-membership` recomputes the set from this
run alone. This drops about 1,300 relatives that today's payloads show, mostly
parents of monarchs in trees without an ancestor stage.

**Request hygiene** (`royaltree/http.py`). Every request goes through one
session with the User-Agent `RoyalTreeBot/1.0 (+https://makoa.link)` and a
`(10 s, 60 s)` timeout. GET and POST share it. Requests are sent serially, with
`maxlag=5` on the Action API, and back off on HTTP 429/5xx (honouring
`Retry-After`; a request asking for more than 120 s fails instead of retrying
early). maxlag waits have their own, more
patient retry budget. Counters feed the summary.

## Data files

Committed (inputs to the offline `split`):

- `data/monarch_list.json`: ordered monarch Q-IDs per monarchy.
- `data/monarchy_data.json`: deduplicated, labelled person records for all trees
  (written sorted by Q-ID).
- `data/monarchy_family_trees.json`: succession paths per monarchy.
- `data/monarchy_ancestors.json`: monarchy -> ancestor Q-IDs (feeds `extendedNodes`).
- `../../../public/royalty/*`: the payloads the app fetches.

Git-ignored: `data/royaltree.sqlite*` (the store) and `data/houses.json` (about
56 MB; `split` regenerates it). The old per-tree caches (`data/<M>.json`,
`<M>_labelled.json`, `<M>_family_tree.json`, `<M>_ancestors.json`) and
`data/properties.json` are no longer read or written. Import them once with
`import-legacy`.

A fresh clone without a store can run `split` offline. Building from an empty
`data/` directory works with the network as `build --all` (lists are scraped,
then people and labels fetched). A single `build <M>` on a store without the
other published trees is refused rather than dropping them; import the old
caches or build `--all` first.

`split` deletes only payloads that the previous `index.json`/`houses.json`
listed and this run no longer writes (e.g. a house that fell below the member
threshold), so pointing `--out-dir` at another folder deletes nothing.

## Refreshing data

Rows never expire on their own. To pick up Wikidata edits for a tree:

1. `python -m royaltree fetch <M> --refresh` checks the revisions of the tree's
   stored people (one request per 50) and refetches only the changed ones.
   Imported rows have no known revision, so the first refresh of a tree refetches
   them. The cap applies: a refresh that would refetch more than `--max-refetch`
   entities stops before fetching anything. Use `--since DATE` to check only
   rows not verified since then.
2. `python -m royaltree build <M>` (or `--offline` right after the fetch)
   rebuilds the files, then `check` and `diff`.

Labels of non-person items (places, titles) are not revision-checked yet.

**Parent ranks on legacy rows.** `parse_person` used to take the first father
or mother claim whatever its rank. It now takes the single best-rank one, as
the WDQS path does, but most stored `person` rows predate that and still feed
the parents of people with no typed parent. [`royaltree/parent_fixes.json`](royaltree/parent_fixes.json)
lists the 133 such parents that Wikidata marked deprecated or outranked on
2026-12-22, as `{qid: {field: [was, now]}}` (`now` null: no best-rank
parent, an unknown value or a tie). `merge_person` applies it to every legacy
row it merges, only when the row still holds `was`, so a rebuild keeps the
fix; a typed best-rank parent still wins. The inverse `child` lists follow
the same file (`fix_children` in `combine`, `stale_child` in the walk): the
old parent drops the child unless the child still names it in the other
field, and a corrected parent in the data lists the child. `tests/test_parent_ranks.py`
checks every published copy and `data/monarchy_data.json` against it.

**Office links.** Typed offices carry no `end cause`; `merge_person` copies it
from the legacy office that `_match_offices` pairs with the same start and end
years (`carry_end_cause`). Office predecessor/successor links (`from`/`to`)
stay on legacy store rows but are dropped from merged records and not
published: the page uses neither.

**Conflicting legacy snapshots.** A person cached by several old trees could
hold different snapshots, and `import-legacy` kept only one (the published one,
else the newest file), often an older snapshot with fewer siblings or children.
It records those QIDs in the store's `meta` table (`legacy_conflicts`; for an
already-migrated store, `import-legacy --from <dir> --conflicts-only` records
them without touching imported rows). `fetch --refresh-conflicts` refetches the
whole recorded set, whatever trees are named, 50 per request. Only rows still
without a known revision are due (an item since deleted on Wikidata is stored
with revision 0 and not refetched again), so an interrupted run resumes and a finished
one does nothing. It counts against `--max-refetch` (about 5,000 rows here, so
raise the cap). Follow it with an online `build --all`, which fetches the
relatives the fresh records newly reference.

## Portraits

`buildMonarchImages.py` is a standalone script and not part of the `royaltree` CLI.
For every person with a Commons `image` in the published payloads
(`public/royalty/*.json.gz`), it writes `<out>/<Qid>.webp`: scaled to just
cover 128x160 px (a node draws it about 45-60 CSS px wide, so this stays sharp
on a 2x screen) and saved as WebP quality 75, about 5 KB each. The source is
the older full-size copy at `https://makoa.link/monarchy/<Qid>.jpg` when one
exists, otherwise a 250 px Commons thumbnail fetched through `royaltree.http`
(project User-Agent, back-off on 429 and 5xx). England comes first, then
monarchs, other nodes, and the extended people that only focus mode shows.

A portrait is done when its file exists. Files are renamed into place only
after they encode, so a failed fetch is logged (`FAILED ...`) and retried on the
next run. At the end the script writes `public/royalty/portraits.gz` (gzipped
JSON, named so `validate.py` does not read it as a payload): the sorted Q-IDs
with a file in `<out>`. The page requests portraits only for those IDs.
`--dry-run` makes no requests and writes nothing. `--ids`, `--limit`,
`--workers` (default 3) and `--max-minutes` narrow a run.

```bash
uv run python buildMonarchImages.py --out ~/scratchpad/royaltree-portraits-small --dry-run
```

The script never touches AWS. Upload the folder, with approval, **before**
deploying a build whose `portraits.gz` lists the new files:

```bash
aws s3 sync ~/scratchpad/royaltree-portraits-small s3://makoa.link/monarchy-small/ \
    --exclude "*" --include "Q*.webp" --content-type image/webp \
    --cache-control "public, max-age=31536000, immutable" --profile makoa
```

## How the data reaches the site

The pipeline writes only local files. Publishing works like this:

1. Run `python validate.py check`, then commit the regenerated
   `src/Royalty/Data/data/*.json` and `public/royalty/*` files.
2. `npm run build` in `my-app/` copies `public/royalty/` to `build/royalty/`.
3. [`my-app/deploy.sh`](../../../deploy.sh) (`npm run deploy`) uploads the
   fingerprinted `build/assets/` with an immutable cache, syncs the rest of
   `build/` (including `royalty/`) to the S3 bucket root with
   `Cache-Control: max-age=3600`, uploads `index.html` uncached, and invalidates
   CloudFront. The root sync runs **without** `--delete`, so payloads removed
   locally stay in the bucket until they are removed by hand.

Portraits bypass `deploy.sh` entirely: the folder `buildMonarchImages.py`
writes is uploaded to `s3://makoa.link/monarchy-small/` by hand (see
[Portraits](#portraits)). The old 250 px JPEGs under `monarchy/` are no longer
requested by the page.
