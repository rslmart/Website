# /Tides — global tide height and tidal-current arrows

`/Tides` renders a global FES2022b tide-height surface and every NOAA CO-OPS
harmonic current station in US waters. One absolute UTC date/time control
drives both layers and pause is deterministic. The browser samples six
constituent textures and computes both harmonic sums client-side. This is
slices 1–2 of goal `website-prop-tidal-currents-map`: no global current field
or particles yet, and no new npm packages.

## Data

`public/tides/` holds derived data committed to the repo:

- `stations.json.gz` — one compact record per harmonic current station
  (a few KB each): `id`, `name`, `lat`, `lng`, depth `bin`/`binDepth`, the
  ellipse azimuth `azi` (degrees, direction-toward), the bin-level mean drift
  `meanMaj`/`meanMin` (cm/s), mean `floodDir`/`ebbDir` (degrees toward) when
  CO-OPS publishes them, and `cons`: one row per constituent
  `[name, speedDeg/hr, A_maj, g_maj(GMT), A_min, g_min(GMT)]` (cm/s, degrees).
  Internally the page stores east/north; it displays knots and
  direction-toward. The page loads the whole file (gzip, DecompressionStream),
  matching the Hurricane page's `storms.json.gz` pattern.
- `meta.json` — fetch date, source URLs, counts, units, CO-OPS attribution.

Sources (checked 2026-11-25; all NOAA/US government open data, attribution
requested but not required):

- Station list: `…/mdapi/prod/webapi/stations.json?type=currentpredictions`
  — 2758 unique stations; only the 836 type **H** (harmonic) stations carry
  their own constituents. Subordinate (S) and W stations return an empty
  harcon list and are excluded (their official predictions come from
  reference-station offsets, not their own constituents).
- Constituents: `…/stations/{id}/harcon.json` — rotary ellipse per
  constituent (major/minor amplitude cm/s, Greenwich phases, axis azimuth)
  for each ADCP bin. The pipeline keeps the depth bin CO-OPS current
  predictions use, resolved per station by one datagetter
  `product=currents_predictions` probe (the listing's `currbin` and the
  highest published bin are both wrong at some stations; e.g. The Narrows
  predicts bin 9, not `currbin` 2). The probe also yields the station's mean
  flood/ebb directions. Fall back: highest published bin.
- Constituent speeds: `…/stations/9414290/harcon.json` (a water-level
  station) — the MDAPI resource that publishes speeds (deg/hr). The pipeline
  asserts every current constituent name has a published speed, and
  `check.mjs` asserts the Doodson argument rate reproduces each speed to
  1e-4 deg/hr.

## Harmonic model (`../harmonics.mjs`)

The constituent argument is the astronomical equilibrium argument V0 plus
the nodal correction u (the goal's "TPXO formula"), evaluated directly at the
requested instant — no epoch constant, no linear drift:

    arg_c(t) = V0_c(t) + u_c(t) − κ_c          κ = CO-OPS phase_GMT
    major(t) = mean + Σ f_c · A_c · cos(arg_c)   [cm/s]
    minor(t) likewise with the minor axis; east/north from the axis azimuth;
    knots and direction-toward for display.

V0, u and f are the standard Schureman development (Special Publication 98)
ported from pytides (MIT, Copyright (c) 2017 Sam Cox,
github.com/sam-cox/pytides: astro.py,
constituent.py, nodal_corrections.py), which matches NOAA water-level
predictions from published GMT phases to millimetres. Four of pytides'
Doodson coefficient rows decode non-obviously (N2 `[2,-1,0,1,…]`, MN4,
P1 has a +90° term, 2Q1 `[1,-3,0,2,…]`); the coefficient table is pinned by
regression tests against pytides reference values
(`../harmonics.test.mjs`). Three constituents are documented convention
exceptions whose integer Doodson rate only approximates CO-OPS' published
speed: M1 (14.496694 vs 14.492052 deg/hr), T2 and R2 (±0.003 deg/hr). Their
amplitudes in the current data are ~1 cm/s, so the resulting drift stays
under 0.02 kn. Some stations also publish the long-period/solar-elliptical
extras (S1, T2, R2, SA, SSA, MM, MSF, MF); all are tabulated and summed.

**Validation** (goal acceptance, tolerances speed ±0.1 kn or 15%, direction
±10°): `pipeline/validate.mjs` compares the page's harmonic sum with NOAA's
own current predictions (`datagetter product=currents_predictions`) at three
named regime stations — The Narrows `n03020` (semidiurnal), San Francisco
Bay Entrance `SFB1201` (mixed semidiurnal), Galveston Channel west end
`g09010` (diurnal) — at five times each including max flood and max ebb.
Measured error on 2026-11-25: worst case 0.08 kn speed and <3°
direction over the 32-day hourly diagnostic series (the committed
five-times-per-station fixture's worst is 0.05 kn / 5.1°; full table in
`testdata/noaa-validation.json` and `report.md`). The vitest
suite re-asserts the tolerances offline from the committed fixture
(`../noaaValidation.test.mjs`).

## FES2022b global elevation (slice 2)

`public/tides/{m2,s2,n2,k1,o1,p1}-elevation.png` are 1440 × 720,
north-up RGBA PNGs at 0.25° resolution. `ocean-mask.png` is the union of valid
model coverage; `elevation-meta.json` records encoding, source SHA-256 values
and exact byte counts. All seven textures total **4,200,694 bytes**. Including
those files, both JSON metadata files and the slice-1 station payload, the
route's cold-load data is about **4.46 MB**, well under 15 MB.

The source is the official non-extrapolated FES2022b ocean-tide Cartesian
product, checked/downloaded **2026-12-01** (six `.nc.xz` files, about 910 MB
uncompressed / 869 MiB compressed):

- `https://tds-odatis.aviso.altimetry.fr/thredds/fileServer/dataset-auxiliary-fes-tide-model/fes2022b/ocean_tide_20241025/{m2,s2,n2,k1,o1,p1}_fes2022.nc.xz`
- Product, licence and handbook: https://www.aviso.altimetry.fr/en/data/products/auxiliary-products/global-tide-fes.html
- DOI: https://doi.org/10.24400/527896/A01-2024.004

Each RGBA pixel packs amplitude as a 16-bit unsigned value in R:G on a 0–2000
cm scale (no source maximum was clipped) and the Greenwich phase as an 8-bit
unit vector in B:A. The vector encoding avoids a 0/360° interpolation seam.
The shared mask prevents hidden land values from being shaded. Resampling
uses valid-corner-weighted bilinear interpolation of complex
`amplitude × exp(i phase)` from the 1/30° source to target cell centers. It
does not extrapolate over land. Texture pixels whose four source corners are
all masked remain masked.

A custom deck.gl/luma.gl layer draws a two-degree geographic mesh, clipped at
Mapbox's ±85.051129° Mercator limit (the globe runs to ±90°). Its vertex
shader displaces by the harmonic height times the labeled vertical
exaggeration (default 2000×, adjustable 0–10000×); its fragment shader samples
at full 0.25° texture resolution and applies the −2…+2 m color ramp. The
exaggeration is visual only. Surface and arrows receive the same six
`[V0+u, f]` states from `prepareFrame`; there is no separate clock. Pausing
cancels the only animation frame loop, so the same UTC instant always yields
the same surface.

**Approximations:** only M2, S2, N2, K1, O1 and P1 are summed. The other FES
waves, PyFES' inferred minor waves, long-period equilibrium tide and ocean
loading tide are omitted. Values are ocean-tide elevation on the source datum,
not total water depth or storm surge. Geometry is coarser than the color
samples. The legend clamps color at ±2 m but does not clamp computed height.

### Offline PyFES validation

`pipeline/validate_fes.py` compares the actual decoded textures and exact
browser JavaScript harmonic function with official **PyFES 2026.5.2** at four
named deep-ocean points and three UTC times (12 cases). PyFES 2026.5.2 was the
newest official release with a macOS wheel when checked 2026-12-02; PyPI's
newer 2026.10.0 was source-only. The isolated `uv` environment needs no
system compiler or credentials.

The reference uses Darwin/Schureman order 1 and default SPLINE inference. At
North Pacific (−150°, 35°), South Atlantic (−20°, −35°), Indian Ocean (75°,
−25°) and Equatorial Pacific (−140°, 0°), at 2024-01-01 00:00Z, 2026-06-15
06:00Z and 2026-11-25 00:00Z, the maximum absolute browser-minus-PyFES error
is **4.876 cm**, within ±5 cm. Exact six-wave harmonic agreement is 0.034 cm;
grid/quantization contributes at most 0.092 cm. Omitting PyFES' inferred minor
waves causes the remaining error (maximum 4.881 cm), and is the documented
approximation above. `testdata/fes2022-validation.json` contains every value;
`elevation.test.mjs` reasserts the tolerances offline.

Required product credit, also rendered verbatim on the page:

> The FES2022 Tide product was funded by CNES, produced by LEGOS, NOVELTIS and CLS and made freely available by AVISO.

DOI `10.24400/527896/A01-2024.004`. PyFES validation uses CNES'
https://github.com/CNES/aviso-fes (BSD-3-Clause); no PyFES code is shipped in
the browser. The deck.gl/luma.gl layer is original project code built on the
installed MIT-licensed stack.

## Pipeline commands

For the offline FES rebuild, run from `my-app/src/Tides` with Python managed
by `uv`. Both input and scratch directories are outside the repository. The
builder reuses verified decompressed files in scratch or streams the official
`.nc.xz` inputs there; raw data is never committed.

```sh
uv sync --frozen
uv run --frozen python pipeline/build_fes.py \
  --input-dir /path/to/fes2022b \
  --scratch-dir /path/to/tides-scratch \
  --output-dir ../../public/tides
uv run --frozen python pipeline/validate_fes.py \
  --input-dir /path/to/fes2022b \
  --scratch-dir /path/to/tides-scratch \
  --texture-dir ../../public/tides \
  --report testdata/fes2022-validation.json
uv run --frozen pytest -q pipeline/test_fes.py
```

The builder fails above 12 MB. Pillow's deterministic PNG encoding and sorted
metadata make identical inputs/lockfiles reproducible. The full build takes
about 23 s on the Conductor's checkout hardware.

Slice 1 uses Node ≥ 18 with no additional dependencies (run from repo root):

```sh
node my-app/src/Tides/pipeline/fetch.mjs     # fetch once, write public/tides/
node my-app/src/Tides/pipeline/check.mjs     # offline schema/speed/size check
node my-app/src/Tides/pipeline/validate.mjs  # fetch predictions, write fixture, table
node my-app/src/Tides/pipeline/validate.mjs --check  # offline tolerance re-check
```

`fetch.mjs` writes deterministic output (id-sorted, gzip mtime 0). Raw API
responses are not committed; only the derived JSON.

## Page

### Globe

The Map / Globe switch (`../components/globe.jsx`) keeps the time, settings,
station and place; the flat map's 45° tilt returns with it. The globe cannot
tilt, has no basemap, and is dark in both themes like the flat one.

- The ocean sphere sits 20 m × the exaggeration below the surface, under any
  summed constituent height, so troughs never dip into it.
- The shared Natural Earth land is drawn over the surface. It is finer than the
  0.25° ocean mask, so on the globe the shader gives coastal and near-coast land
  texels a height weighted from the ocean cells within three of them (display
  only: no gaps along the coast and no pale fringe where the sample blends
  with land's zeros). The flat map is unchanged.
- Arrows ignore depth and are cut at the horizon. Shafts follow great circles
  and heads are two lines, because icon angles are screen angles; an invisible
  7 px circle at each tip makes them easy to hover.
- Close in, the exaggeration is lowered so the surface stays below the camera
  (`maxGlobeHeight`). Arrows lie level with the drawn coastline, and a station's
  whole arrow goes once the station passes the globe's edge.

`../Tides.jsx` follows the Population/Hurricane react-map-gl + deck.gl
pattern (no shared map component is extracted). Arrows are a deck.gl
LineLayer shaft plus an IconLayer head at the tip; length scales with speed
and zoom (`kmPerKnot`), colour with speed (0–6+ kn ramp). Stations flowing
under 0.05 kn are hidden (slack). The UTC control: a `datetime-local` input
(read/written as UTC), ±1 h steppers, a "Now" button, and play/pause at 15
min/s, 1 h/s or 3 h/s. On phones the exaggeration
slider and credits fold under "More".
CO-OPS and complete FES2022 attribution render in the control panel, together
with the surface visibility checkbox, exaggeration slider and separate meter
and knot legends.

Checks: focused `vitest` files cover harmonic math (including the pytides
reference snapshot), NOAA and PyFES validation fixtures, texture decoding,
page controls and mesh invariants. `npm run build` checks the production
bundle. Browser measurement instructions and desktop/390 px evidence are in
`slice2-report.md`.
