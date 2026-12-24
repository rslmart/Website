# Royal Family Trees (`/RoyalTree`)

An interactive genealogy graph of 46 monarchies, rendered with Cytoscape.js.
Nodes are people (with portraits where available), edges are parent/child,
marriage, sibling, and succession links. You can load one or several monarchies
at once; the app bridges them through shared ancestors.

- Page component: [`RoyalTreePage.jsx`](RoyalTreePage.jsx)
- Graph-building helpers: [`RoyalTreeUtils.js`](RoyalTreeUtils.js)
- Data pipeline (Python): [`Data/`](Data) — full mechanics in
  [`Data/README.md`](Data/README.md)
- Served payloads: [`../../public/royalty/`](../../public/royalty)

## Trees

Each tree is an entry in [`Data/royaltree/monarchies.json`](Data/royaltree/monarchies.json).

- **Europe** (European ancestor pass): England, Scotland, France, Holy Roman Empire,
  Germany, Austria, Bavaria, Bohemia, Hungary, Poland, Russia, Kievan Rus, Sweden,
  Denmark, Norway, Iceland, Netherlands, Spain, Portugal, Naples, Sicily, Savoy, Greece.
- **Mongol** (deep ancestor pass): Mongol Empire, Golden Horde, Ilkhanate,
  Chagatai Khanate, Chinggisids (their union, with Yuan and Mughal).
- **No ancestor pass**: Byzantine, Ottoman, Mughal, Egypt (Old, Middle and New
  Kingdom), Ptolemaic, Shang, Zhou, Han, Tang, Yuan, Ming, Qing, Goryeo, Joseon,
  Japan, Thailand.

Kievan Rus, Ptolemaic, Savoy (counts and dukes of Savoy, kings of Sardinia, then
kings of Italy), Sicily and Goryeo were added on 2026-12-23. Their reign-strip
titles are in [`reignBars.js`](reignBars.js). A reign that Wikidata
keeps only as a noble title is read from there. Wikidata has dates for few rulers
of Kievan Rus, Sicily and Goryeo, so most of theirs show as undated on the strip.

## Data sources

| Data | Source |
|------|--------|
| Ordered lists of monarchs per realm | **English Wikipedia** (navboxes, wikitables, section headings) |
| Person facts (parents, spouses, dates, titles, etc.) | **Wikidata** via the Action API (`wbgetentities`) |
| Portraits | **Wikimedia Commons** (from each person's Wikidata `P18` image) |

The pipeline is pure Python (3.11+, dependencies locked in `Data/uv.lock`) and
uses the Wikidata Action API, **not** SPARQL.

## How the data is gathered and processed

The pipeline is one command, `python -m royaltree` ([`Data/royaltree/`](Data/royaltree)),
over one local SQLite entity store (`Data/data/royaltree.sqlite`, git-ignored). The
short version (see [`Data/README.md`](Data/README.md) for the full stage-by-stage
account, the store and the flags):

1. **Scrape monarch lists** — [`Data/GetListOfMonarchs.py`](Data/GetListOfMonarchs.py)
   reads Wikipedia list pages for each realm, resolves article titles to Wikidata
   Q-ids, filters to humans (`P31 = Q5`), and writes ordered id lists to
   `Data/data/monarch_list.json`. Runs only when a list is missing or with `--lists`.
2. **Fetch people + build succession paths** — [`Data/royaltree/graph.py`](Data/royaltree/graph.py)
   reads people from the store and fetches only missing ones from Wikidata
   ([`wikidata.py`](Data/royaltree/wikidata.py) extracts parents `P22`/`P25`,
   spouses `P26`, children `P40`, siblings `P3373`, dates, places, titles,
   positions, and more), then does a bounded BFS over family edges to connect each
   monarch to the next in the list.
3. **Gather ancestors** — the same module walks parents upward from each listed
   monarch (depth 5 + siblings for European realms; a deeper depth-12 pass for
   the Mongol khanates) so separate monarchies can be joined at shared ancestors.
4. **Label + combine** — [`Data/royaltree/build.py`](Data/royaltree/build.py)
   derives `monarchy_data.json` / `monarchy_family_trees.json` /
   `monarchy_ancestors.json` from the store for every tree, with display-only
   Q-ids replaced by English labels (relationship edges stay as Q-ids). One record
   per person, so rebuilding one tree never changes another's people.
5. **Group houses** — [`Data/BuildHouses.py`](Data/BuildHouses.py) groups people
   by family (`P53`) and ranks them with [`Data/Ranks.py`](Data/Ranks.py).
6. **Split for the frontend** — [`Data/SplitDataForFrontend.py`](Data/SplitDataForFrontend.py)
   writes one gzipped payload per monarchy/house to `public/royalty/*.json.gz`
   plus `index.json` (monarchy names) and `houses.json`.

### Per-monarchy payload schema (`public/royalty/<Monarchy>.json.gz`)

The machine-checked version of these shapes is in
[`Data/validate.py`](Data/validate.py) (`uv run python -m royaltree check`;
see the Data README).

```jsonc
{
  "successionList": [["Q83476", "Q187114"], ...],  // genealogical path per reign
  "monarchList":    ["Q83476", "Q187114", ...],    // ordered succession
  "nodes":          { "Q...": { /* person */ } },  // succession nodes + parents
  "extendedNodes":  { "Q...": { /* person */ } }   // ancestors (European/Mongol only)
}
```

A person node looks like:

```jsonc
{
  "id": "Q80823",
  "label": "Anne Boleyn",
  "father": "Q312398", "mother": "Q236905",   // relationships stay as Q-ids
  "spouse": ["Q38370"], "child": ["Q7207"], "sibling": ["Q209502"],
  "sex or gender": "female",
  "family": "Boleyn family",
  "date of birth": "+1507-00-00T00:00:00Z",   // Wikidata time format
  "date of death": "+1536-05-19T00:00:00Z",
  "place of death": "Tower of London",
  "image": ["Anne boleyn.jpg"],               // Commons filename, not a URL
  "position held": [{ "label": "queen consort", "start time": "...", "end time": "..." }]
}
```

## Portraits

[`Data/buildMonarchImages.py`](Data/buildMonarchImages.py) (run standalone, not
part of the `royaltree` CLI) makes a small WebP portrait (covering 128x160 px,
quality 75, about 5 KB) for each published person with a Commons image. It
resizes the older full-size copy at `https://makoa.link/monarchy/<Qid>.jpg`
when there is one and otherwise fetches a Commons thumbnail. Files go to a
local folder (`--out`), and the script writes `public/royalty/portraits.gz`,
the Q-IDs that have one. The folder is uploaded to
`s3://makoa.link/monarchy-small/` by hand (command in the script's docstring),
**before** a build with the new list is deployed.

The page loads `portraits.gz` first and requests
`https://makoa.link/monarchy-small/<Qid>.webp` only for listed people.
Everyone else renders as a solid coloured node.

## How the frontend uses it

- On mount, `RoyalTreePage.jsx` loads `index.json` (+ `houses.json`) to populate
  the selector, then fetches the gzipped payload(s) for the chosen realm(s) and
  decompresses them in-browser.
- [`RoyalTreeUtils.js`](RoyalTreeUtils.js) merges the selected monarchies, builds
  Cytoscape nodes/edges (parent→marriage→child, spouse, sibling, and gold
  succession edges), colors nodes by monarchy and sex, and flags people shared
  across realms.
- Layout runs per connected component, ordered left-to-right by median birth
  year: [`familyLayout.js`](familyLayout.js) when only houses are shown (siblings
  together under their parents), dagre for any view with a monarchy. Clicking a shared node highlights the bloodline path to the nearest
  monarch in each connected realm. Pinning anyone else's details dims all but
  their parents, spouses and children (`kinOf`).
- A view of houses alone shows the ranked members and their spouses, and joins
  the groups that leaves apart with the shortest chains of the full view's
  connecting ancestors. The *Show all connecting relatives* box
  (`rankOptions.allRelatives`) brings back every connecting ancestor; any view
  with a monarchy keeps them all. A single house colours its lines by branch
  (`houseBranches`): below the first person with two or more children who each
  lead at least a tenth of the shown members, each such child's descendants
  get one line colour; the trunk and small lines are slate. A house that never
  splits that way keeps one colour. Houses have no succession order, so a
  house view opens on its ruler born last, or its member born last.
- Between the mid tier (zoom 1) and the detail tier (1.6), a relative's name
  is drawn when its estimated box clears every portrait and every label
  already placed (`fittingNames` in `zoomTier.js`). House names on lines stay
  at the detail tier.

## Focused person

`focusedPersonId` on the page state is the Wikidata id of the person in focus,
or `null` when the full tree is showing. The hourglass depth and the expanded
`+k` branches are separate fields and are not in the URL.

## Person details and shareable links

Clicking or tapping a person pins their details (a sheet on phones, a card
with a close button on desktops). Everyone with a Q-id gets a Wikidata link;
monarchs of the loaded trees also get a Wikipedia link through Wikidata's
`Special:GoToLinkedPage/enwiki/<Qid>` redirect, so the payload carries no
article titles. Marriage nodes get no links.

[`treeLink.js`](treeLink.js) keeps the view in the address:
`?trees=England,France&person=Q12345&focus=Q67890`.

- `trees` is the selection, left out when it is the default (England).
- `person` is the person whose details are pinned open. Hover never writes it.
- `focus` is `focusedPersonId`.

The page writes the address with `history.replaceState` whenever the
committed selection, the pinned person or the focus changes, and keeps other
query parameters (such as `measure`) and the hash. On load it reads the link,
ignores unknown trees and malformed ids, loads the trees (the node-cap warning
still applies) and, once they are drawn, opens the person or the focus.
Someone the default rank or connection settings leave out of the graph still
gets their details, from the loaded record. Someone who is in none of the
trees is skipped and dropped from the address.
A link still waiting for its trees is dropped as soon as the visitor pins
someone, focuses or picks other trees, so it never overrides them. Declining
the node-cap warning on a linked view opens the default tree.

## Undated reigns on the strip

A ruler with no dated reign has a dashed mark instead of a bar. The mark's
spot is spaced between the neighbouring dated reigns (`placeUndated`). When
those neighbours touch, or the gap is narrower than the marks, the spots
coincide, so `placeMarks` puts the marks on their own row(s) under the bars,
in list order, at least 10 px apart and each as close to its spot as the room
allows; a track too narrow for one row splits them evenly over more rows.
Before this change 192 of 426 undated marks across all trees overlapped
another at a 1200 px track (313 at 300 px); after it none do.

## Regenerating the data

```bash
cd my-app/src/Royalty/Data
uv sync --frozen                    # or, without uv: see Data/README.md (venv + pip, then drop the `uv run` prefix)

uv run python -m royaltree build England --offline   # rebuild one realm from the store, no network (seconds)
uv run python -m royaltree build Thailand            # fetch only what the store lacks, then rebuild
uv run python -m royaltree fetch England --refresh   # refetch people whose Wikidata revision changed
uv run python -m royaltree split                     # offline, no store needed: houses + all payloads
uv run python -m royaltree check && uv run python -m royaltree diff   # validate vs HEAD
uv run python buildMonarchImages.py --out DIR --dry-run   # (separate) small portraits into DIR
```

Wikidata entities and labels live in one git-ignored store,
`Data/data/royaltree.sqlite`; `python -m royaltree fetch <M> --refresh` refetches a
realm's changed entities. Regenerated `Data/data/*.json` and
`public/royalty/*` files are committed. `npm run build` copies `public/royalty/`
into `build/`, and `my-app/deploy.sh` syncs that to S3 (no `--delete`) and
invalidates CloudFront.

See [`Data/README.md`](Data/README.md) for every stage, flag, cache file, the
refresh path and the deploy details.
