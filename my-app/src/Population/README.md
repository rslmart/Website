# Global population density

`/Density` shows modeled residential population for 2020 on the native GHS-POP equal-area grid. It starts with 100 or 50 km squares for the whole world and gets finer on zoom. The slider sets the finest width: 1, 2, 5 (default), 10, 20, 50 or 100 km. The page shows the finest width, no finer than that, whose squares are wide enough to see, and says which it is showing ("Showing 100 km squares. Zoom in for smaller squares.").

- **Wide enough** is 2 pixels, or 1 pixel for 1 and 2 km, which a visitor has to ask for (`minCellPixels` in `grid.js`). This is what bounds the squares and files for a window.
- A view that would still need more than 180 files (`MAX_VIEWPORT_CHUNKS`, about 1.8 million squares) gets the next coarser width. Only very large windows reach it.
- With "Show this size sooner as you zoom in" unticked (on by default), each width also waits for its usual zoom, in the table below.

Each chunk is drawn as its own layer from flat arrays (`decodeChunk`), so moving the map only builds the chunks that are new. The squares on screen stay until the next set has loaded.

## Globe

The Map / Globe switch (`../components/globe.jsx`) keeps the grid settings, selected cell and place.

- **Visible area.** The globe's `getBounds()` is wrong once its edge is on screen, so chunks come from the ground under a grid of screen points plus the on-screen horizon (`visibleBounds`; the flat map uses the same grid of points). Chunks on the far side are not requested.
- **Square size.** The globe's zoom runs 0.5 ahead of the flat map's, so switching can change the size by a step; the selected cell is dropped when it does.
- **Far side.** Flat squares and 3D columns are cut where their base passes the horizon (`GLOBE_DATA_PROPS`, `GLOBE_COLUMN_PROPS`), so nothing pokes up from behind or can be picked there.
- **3D.** The globe cannot tilt, so heights show only away from the centre of the screen. Close in, they are scaled down so the tallest column stays below the camera (`maxGlobeHeight`).

## Source and method

Source data are **GHS-POP R2023A, epoch 2020, V1.0**, by Schiavina, Freire, Carioli and MacManus, European Commission, Joint Research Centre. The source index contains 375 published land tiles. The tile notice attributes © European Union, 1995–2026 and licenses the data under CC BY 4.0. Terms checked 2026-11-23; the index and notice were rechecked 2026-11-29. [JRC dataset and citation](https://data.jrc.ec.europa.eu/dataset/2ff68a52-5b5b-4a22-8f40-c41da8332cfe) · [Tile reuse notice](https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_54009_1000/V1-0/tiles/copyright.txt) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

The Float64 rasters use World Mollweide (`ESRI:54009`), 1,000 m pixels and a −200 NoData sentinel. The 18 × 36 tile frame starts at x = −18,041,000 m, y = 9,000,000 m. Most tiles have 1,000 columns; five published eastern-edge `C36` tiles have 1,082, making the assembled frame 36,082 pixels wide and symmetric at ±18,041,000 m. Counts are summed without rounding before any display projection. A cell ID is `{width}km_{cx}_{cy}`, where `cx = floor(x / width_m)` and `cy = floor(y / width_m)`; IDs never wrap at the antimeridian.

- A complete cell stores its unrounded summed count. Density is count / full projected square area, including coastal water.
- Any masked or unavailable source pixel makes the cell incomplete and stores `null`, not zero. A valid zero remains `0`.
- Cells with no valid pixels are omitted. JRC does not publish tiles for open-ocean portions of the tile frame, so absence is not represented as modeled zero population.
- The builder reads one 1,000 km source row at a time, bounding memory while allowing cells to span source-tile seams. Display corners are transformed after aggregation. The browser uses the same WGS84 semi-major radius as PROJ's `ESRI:54009`, and splits a polygon at the antimeridian without changing its source ID.

Changes for publication: global aggregation to eight widths, omission of all-NoData cells, addition of overlapping chunk halos, gzip JSON world files and binary detail encoding, and WGS84 corner reprojection for display. No residential counts are rounded.

## Static asset layout

`public/population/world-{100,50,200}km.json.gz` (155, 595 and 39 KB) each hold the whole world. The other widths are `public/population/{width}km/{chunkX}_{chunkY}.bin.gz`. A chunk without source cells has no file; the page never asks for one, because a chunk has a file exactly when a 100 km square inside it has data. Detail chunks use two coordinate bitsets (presence and incomplete coverage) followed by exact little-endian Float64 counts for complete cells. This measured encoding was 48.6% of JSON gzip on the 30 largest real 1 km trial chunks. The browser validates the header and payload length, then reconstructs `[cx, cy, count]` records. Each chunk file includes a one-cell halo from its neighbors, which the page skips. The loader keeps the current view's chunks and up to 24 others, and renders only the current ones.

| Width | Primary chunk | Minimum native-display zoom |
|---:|---:|---:|
| 1 km | 100 km | 10.5 |
| 2 km | 200 km | 9 |
| 5 km | 500 km | 7 |
| 10 km | 1,000 km | 5.5 |
| 20 km | 1,000 km | 4.5 |
| 50 km | whole world | 3 |
| 100 km | whole world | 2 |
| 200 km | whole world | below that |

`meta.json` records the format, source, levels and license. Raw rasters, ZIPs, primary no-halo chunks, logs and verification reports stay outside Git.

## Rebuild offline after acquisition

Run from `my-app/`. Choose a scratch directory with several GiB free. The downloader uses at most four workers by default, resumes `.part` files, validates every ZIP and extracts only the named TIFF. Existing valid TIFFs are reused.

```sh
scratch=/path/to/population-scratch
base=https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_54009_1000/V1-0/tiles
curl -fSL "$base/" -o "$scratch/tile-index.html"
python3 - "$scratch" <<'PY'
from pathlib import Path
import re, sys
root = Path(sys.argv[1])
text = (root / "tile-index.html").read_text()
names = sorted(set(re.findall(r"GHS_POP_E2020_GLOBE_R2023A_54009_1000_V1_0_R\d+_C\d+\.zip", text)))
assert len(names) == 375
(root / "tile-list.txt").write_text("\n".join(names) + "\n")
PY
python3 src/Population/data/download_global.py \
  --tiles-dir "$scratch/tiles" --tile-list "$scratch/tile-list.txt" \
  --workers 4 --log "$scratch/download-report.json"
uv run --project src/Population/data --frozen python src/Population/data/build_global.py \
  --tiles-dir "$scratch/tiles" --output public/population \
  --scratch "$scratch/primary" --report "$scratch/build-report.json"
uv run --project src/Population/data --frozen python src/Population/data/verify_global.py \
  --tiles-dir "$scratch/tiles" --output public/population \
  --report "$scratch/verification.json"
uv run --project src/Population/data --frozen python -m unittest discover \
  -s src/Population/data -p 'test_global.py'
npm test -- src/Population/Population.test.jsx src/Population/grid.test.js
env -u VITE_MAPBOX_TOKEN npm run build
```

For measured browser checks, build and start a local production preview without copying any `.env*` file into the worktree (`env -u VITE_MAPBOX_TOKEN npm run preview -- --host 127.0.0.1 --port 4173 --strictPort`), then run:

```sh
node src/Population/measure_browser.mjs \
  --base-url http://127.0.0.1:4173 --repeats 3 --out "$scratch/browser"
```

The harness uses fresh Chromium contexts at 1440 × 900 and 390 × 844, captures overview/detail screenshots, measures navigation-to-overview, zoom-to-pick and real pan-to-pick, checks every width against 1 MiB of settled-viewport files, and fails on browser errors. It needs no Mapbox token: the population layer runs over the local dark background. Integration still requires the Conductor's main-checkout Mapbox check and separate publication approval. Shared `Home.jsx` and `siteMeta.js` descriptions still mention Seattle; their global-wording update is deliberately left to the Conductor's shared-file integration.

## Measured drawing (2026-12-25)

Chrome on an Apple M4 Pro, 2000 × 1140 window at double resolution, on the globe over the eastern United States: 5 km is 236,000 squares, 33 files, 2.3 MB, 0.3 s; 2 km is 1.31 million squares, 161 files, 7.8 MB, 1.4 s and about 660 MB of memory. Dragging held 60 frames a second in both.

The world files for 50 and 100 km were made that day from the published chunks, not from the rasters. Every chunk's halo agreed with its neighbours, and all complete 200 km squares equal the sum of their 50 and 100 km parts. `build_global.py` now writes them directly; that path has not been run on the rasters.

## Measured production evidence (2026-11-29)

From before the world files, when a view was limited to eight requests and started at 200 km.

Build hardware was an Apple M4 Pro with 24 GiB RAM. Acquisition downloaded 360 tiles and reused 15 (773,793,531 bytes, 22 min 53 s); all 375 passed ZIP/source validation, including the refetched `R3_C6.zip`. The v3 production build took **1,387.815 s (23 min 8 s)**, below the 45-minute ceiling. It produced **297,112,809 bytes** of gzip assets (283.4 MiB, below 1 GiB) in 24,185 detail chunks plus one overview and metadata. The 200 km overview has 4,881 cells and is **39,353 bytes**, below 500 KiB. Raw rasters and intermediate chunks remain in scratch.

`verification.json` reports PASS for every binary chunk and nine independent direct-source checks. All seven widths conserve 1,583,987.2044166347 residents on the same complete Puget Sound 100 km square within 10⁻⁶ person. Checks include a valid zero, a partial coastal NoData cell, the R4_C18/C19 seam, Tokyo, Lisbon, Svalbard at 80°N, Fiji on both dateline sides, and NZ on both dateline sides. Overlap examples preserve ID, count and density, with union population counted once. NZ west has 149 unique cells and four shared cells; Fiji west has 24 shared cells, including `5km_-3400_-334` at 65.83928871154785 people and 2.633571548461914 people/km² from either side.

Offline trial-window budgets are Tokyo 34,255 bytes/one request at 5 km, Lisbon 37,883/one at 5 km, and NZ 12,264/eight at 10 km when 5 km is too broad. The page says which size it is showing.

Chromium 159.0.8154.6 measured three fresh production-preview contexts per size over the local dark background:

| Measurement | 1440 × 900 | 390 × 844, touch |
|---|---:|---:|
| Cold navigation to overview | 1,592–3,025 ms | 1,744–2,056 ms |
| Zoom gesture to detail pick | 4,127–4,187 ms | 3,541–3,546 ms |
| Pan to picked cell | **192–200 ms** | **218–237 ms** |
| Settled 5 km zoom payload | 94,266 bytes / 4 requests | 58,248 bytes / 2 requests |
| Unique fine detail across the entire run | 373,766 bytes / 23 requests | 227,750 bytes / 16 requests |

Every run checked all seven detailed widths at native display. Each took one request in the measured Seattle viewport; maximum payloads were 34,603 (1 km), 34,759 (2 km), 17,300 (5 km), 42,598 (10 km), 13,951 (20 km), 2,884 (50 km), and 886 bytes (100 km), all below 1 MiB/eight requests. There was no full-world fine-grid request and no browser error. Screenshots and `browser-metrics.json` are in scratch under `browser/`.

Focused checks pass: seven frontend tests, three pipeline unit tests, full offline verification, and `npm run build`. A full frontend run also has 247 passes and seven failures in unchanged Home/Royalty tests; none is in Population.

## Regional pilot and global trial

`data/build.py` and `data/verify.py` reproduce the original Puget Sound regional format; direct their output to scratch, not over the production global assets. `trial/trial_global.py` and `trial/verify_trial.py` preserve the feasibility harness. Trial evidence and the production scratch reports are in `/Users/russellmartin/scratchpad/population-global-trial/` on the build machine. The trial's truncated `R3_C6.zip` is refetched and integrity-checked by the production downloader. The production verifier covers the NZ antimeridian viewport and a Fiji antimeridian-crossing case with published tiles on both hemispheres; the NZ west range publishes 149 unique cells and four cells shared with the east range, verified with zero mismatches.
