# /Tides — tidal-current arrows (slice 1)

`/Tides` renders every NOAA CO-OPS harmonic current station in US waters as
client-side, time-animated arrows. One absolute UTC date/time control drives
the whole page; the arrows recompute the harmonic sum of each station's
published constituents in the browser. Slice 1 of goal
`website-prop-tidal-currents-map` (see `plans/website/GOALS.md`): no global
data, no 3D surface, no particles, no new npm packages.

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

## Pipeline commands (Node ≥ 18, no dependencies)

```sh
node my-app/src/Tides/pipeline/fetch.mjs     # fetch once, write public/tides/
node my-app/src/Tides/pipeline/check.mjs     # offline schema/speed/size check
node my-app/src/Tides/pipeline/validate.mjs  # fetch predictions, write fixture, table
node my-app/src/Tides/pipeline/validate.mjs --check  # offline tolerance re-check
```

`fetch.mjs` writes deterministic output (id-sorted, gzip mtime 0). Raw API
responses are not committed; only the derived JSON.

## Page

`../Tides.jsx` follows the Population/Hurricane react-map-gl + deck.gl
pattern (no shared map component is extracted). Arrows are a deck.gl
LineLayer shaft plus an IconLayer head at the tip; length scales with speed
and zoom (`kmPerKnot`), colour with speed (0–6+ kn ramp). Stations flowing
under 0.05 kn are hidden (slack). The UTC control: a `datetime-local` input
(read/written as UTC), ±1 h steppers, a "Now" button, and play/pause at 15
min/s, 1 h/s or 3 h/s. The tide-phase readout (M2 argument) is display only.
CO-OPS attribution renders in the control panel.

Checks: `npm test` (vitest: harmonic math incl. pytides reference snapshot,
NOAA validation fixture, page logic) and `npm run build`.
