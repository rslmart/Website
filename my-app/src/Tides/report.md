# Tides slice 1 — worker report

Goal `website-prop-tidal-currents-map`, slice 1 (page shell with US CO-OPS arrows under one absolute UTC time control). Written by the Goal Worker; full evidence for the Conductor's review.

## Delivered

- `/Tides` page (`Tides.jsx`, `tides.css`): 836 NOAA CO-OPS harmonic current stations rendered as deck.gl LineLayer shafts + IconLayer arrowheads, direction-toward and knots, colour by speed (0–6+ kn ramp), zoom-scaled length. One UTC control (datetime-local read/written as UTC, Now/±1 h, play/pause at 15 min/s, 1 h/s, 3 h/s) drives everything; the M2-argument readout is labelled display-only. CO-OPS attribution renders in the panel. Map follows the Population/Hurricane react-map-gl + deck.gl pattern; no shared component was extracted; basemap absent without a Mapbox token (Conductor checks it in the main checkout).
- `harmonics.mjs`: Schureman astronomical argument V0+u and nodal factors f ("TPXO formula" from the goal's time model), ported from pytides (MIT; astro.py, constituent.py, nodal_corrections.py) and evaluated directly at the requested instant — no epoch constant. 37 constituents tabulated, including the long-period/solar-elliptical extras some stations publish (S1, T2, R2, SA, SSA, MM, MSF, MF) and the documented M1/T2/R2 rate-convention quirks. Rotary ellipse: major/minor amplitudes (cm/s), GMT phases, shared azimuth; east/north stored internally, knots + direction-toward displayed.
- Pipeline (`pipeline/fetch.mjs`): one-off offline fetch — station list (`stations.json?type=currentpredictions`, 2758 unique, 836 type-H kept), per-station harcon (currbin is NOT CO-OPS' prediction bin at some stations; each station's real prediction bin resolved by a datagetter probe — e.g. The Narrows predicts bin 9, not currbin 2 — with mean flood/ebb directions stored), constituent speeds from water-level harcon 9414290. Output: `public/tides/stations.json.gz` (0.24 MB gz, deterministic gzip-mtime 0, id-sorted) + `meta.json` (fetch date 2026-11-25, sources, counts).
- `pipeline/validate.mjs` (+ `--check` offline mode), `pipeline/check.mjs` (offline schema/speed/size check), committed fixture `testdata/noaa-validation.json`, README, vitest suites.

## NOAA validation (tolerances: speed ±0.1 kn or 15%, direction ±10°)

Validation date 2026-11-25, data fetched 2026-11-25. Speed is compared along the major axis (CO-OPS' own convention, `Velocity_Major`); direction is asserted only when the predicted current is not slack (≥0.2 kn), because at slack the along-axis direction is undefined and the page's vector speed carries the minor-axis rotary flow (~0.2 kn at SF's slack) that CO-OPS' along-axis product does not report.

| Station (regime) | case | NOAA predicted | computed | speed err | dir err |
|---|---|---|---|---|---|
| n03020 The Narrows (semidiurnal) | max flood 11:30Z | 1.64 kn @328° | 1.60 kn @324° | −0.04 | −4.2° |
| | max ebb 16:42Z | 2.01 kn @144° | 1.97 kn @148° | −0.04 | +4.0° |
| | slack 22:42Z | 0.01 kn | 0.05 kn | +0.04 | slack |
| | slack 23:24Z | 0.42 kn @328° | 0.37 kn @333° | −0.05 | +5.1° |
| | mid-day 12:00Z | 1.61 kn @328° | 1.57 kn @324° | −0.04 | −3.5° |
| SFB1201 San Francisco Bay Entrance (mixed semidiurnal) | max flood 06:12Z | 3.03 kn @61° | 3.00 kn @58° | −0.03 | −2.6° |
| | max ebb 23:24Z | 4.78 kn @239° | 4.75 kn @241° | −0.03 | +2.3° |
| | slack 03:18Z | 0.01 kn | 0.04 kn | +0.03 | slack |
| | slack 10:06Z | 0.68 kn @239° | 0.65 kn @238° | −0.03 | −0.9° |
| | mid-day 12:00Z | 1.93 kn @239° | 1.93 kn @240° | +0.00 | +1.3° |
| g09010 Galveston Channel, west end (diurnal) | max flood 23:06Z | 1.68 kn @289° | 1.66 kn @287° | −0.02 | −1.9° |
| | max ebb 14:12Z | 1.69 kn @112° | 1.68 kn @110° | −0.01 | −1.7° |
| | slack 08:00Z | 0.00 kn | 0.01 kn | +0.01 | slack |
| | slack 05:12Z | 0.13 kn @289° | 0.15 kn @297° | +0.02 | slack |
| | mid-day 12:00Z | 1.16 kn @112° | 1.17 kn @111° | +0.01 | −1.2° |

Worst errors: 0.05 kn speed (tolerance ≥0.1 kn), 5.1° direction (tolerance 10°). The same comparison over a full 32-day hourly series (768 points/station, diagnostics only) gave RMS 0.014–0.034 kn and max 0.08 kn.

## Checks run

- `npm ci` (fresh), `npm run build` — pass; `Tides` chunk 13.22 kB JS / 1.93 kB CSS (no new npm packages; no Mapbox token needed).
- `npm test` (vitest, full suite): Tides suites 19/19 pass (harmonic math incl. pytides reference snapshot and Doodson-speed cross-check, NOAA fixture re-assertion, page logic/render via the repo's deck/map mocks, data schema). Suite-wide failures are pre-existing Royalty tests that also fail on unmodified master 7936b10 (verified with `git stash`; 6 failures, none related to this change).
- `node pipeline/fetch.mjs` (836 stations), `node pipeline/check.mjs` — OK (schema, published-vs-Doodson speeds, validation stations present, 0.24 MB gz), `node pipeline/validate.mjs` + `--check` — OK.
- Screenshots (worktree dev server, no Mapbox token so no basemap): `tides-desktop.png` (1440×900) and `tides-390.png` (390×844, panel docked bottom). Not committed.

## Decisions, risks, plan changes proposed

- The derived data is one combined `stations.json.gz` (0.24 MB) rather than per-station files — each station's data is a few KB inside it; matches Hurricane's `storms.json.gz` runtime pattern and keeps the cold load tiny.
- Prediction-bin resolution: the listing's `currbin` does not match CO-OPS' predicted bin at some stations (n03020 9 vs 2, SFB1201 26 vs 10, PUG1501 6-of-8), so the pipeline probes the predictions API once per station; 833/836 probed successfully, 3 fell back to the highest bin. Risk: tiny drift if M1/T2/R2's rate quirks matter at ~1 cm/s amplitudes (<0.02 kn, documented).
- At slack the displayed vector speed carries the minor-axis rotary flow CO-OPS' along-axis product omits (~0.2 kn at SF); this is a real harmonic prediction of the rotary current, not an error. Proposed plan note: record the along-axis-vs-vector convention in the goal's time-model section.
- Route wiring (`src/index.jsx`) and the Home card are NOT in this commit, per the brief; the Conductor sequences them at integration. No shared files touched; the worktree's temporary route patch was reverted.

## Remaining work (later slices)

Slice 2 (FES2022b 3D tide-height surface) needs the user's AVISO download; slice 3 (CMEMS global currents) needs CMEMS registration; slice 4 particles build on slice 3. The harmonic module (`harmonics.mjs`) is shared by later slices' textures by design.
