# Tides slice 2 implementation report

Goal `website-prop-tidal-currents-map`; branch `t3/build-tidal-currents-map`.
The implementation commit is identified in the Goal Worker handoff. Work is
confined to `my-app/src/Tides/` and derived files in `my-app/public/tides/`.

## Delivered

- Offline `uv` pipeline reads the six xz-verified official FES2022b inputs and
  writes M2, S2, N2, K1, O1 and P1 at 1440 × 720 (0.25°), plus a shared ocean
  mask. All six inputs passed `xz -t` before processing. Raw NetCDF stayed in
  `/Users/russellmartin/scratchpad/tides-slice2/`.
- `TideSurfaceLayer.js` is an indexed deck.gl/luma.gl 3D mesh. Vertex and
  fragment shaders sample amplitude/phase textures using the same `V0+u/f`
  state and absolute UTC control as the arrows. The page has a surface
  visibility checkbox, labeled 0–10000× exaggeration slider (2000× default),
  meter legend, and deterministic pause.
- The page renders exactly: “The FES2022 Tide product was funded by CNES,
  produced by LEGOS, NOVELTIS and CLS and made freely available by AVISO.” It
  links DOI `10.24400/527896/A01-2024.004`.
- Changed implementation groups: page JSX/CSS and tests; custom surface and
  elevation math/tests; Python builder/resampler/validator and tests; Node
  browser-harmonic evaluator; locked `uv` environment; PyFES fixture; browser
  measurement script; README and this report. Derived PNG/JSON assets are in
  `public/tides/`. No shared files, packages, plans or other pages changed.

## Bytes and reproducibility

| Asset | Bytes |
|---|---:|
| M2 / S2 / N2 | 871,476 / 762,999 / 673,855 |
| K1 / O1 / P1 | 669,537 / 629,826 / 569,936 |
| Ocean mask | 23,065 |
| **Seven textures** | **4,200,694** |
| Slice-1 `stations.json.gz` | 253,473 |
| **Measured route cold-load data** | **4,454,167** |

The texture budget is 35.0% of 12 MB; measured cold data is 29.7% of 15 MB.
Two complete builds produced identical SHA-256 hashes for all seven textures
and `elevation-meta.json`. Latest rebuild took 20.3 s.

## Official PyFES spot checks

PyFES 2026.5.2, Darwin/Schureman order 1 with default SPLINE minor-wave
inference and long-period equilibrium off. Values are centimetres. The browser
uses only six waves; omitted inferred minor waves explain nearly all of the
residual. Exact six-wave harmonic error is at most 0.034 cm and
resampling/quantization at most 0.092 cm. Every case passes ±5 cm.

| Point (lon, lat) | UTC | PyFES | Browser | Error |
|---|---|---:|---:|---:|
| North Pacific (−150, 35) | 2024-01-01T00:00Z | 31.049 | 26.751 | −4.298 |
| North Pacific | 2026-06-15T06:00Z | 27.752 | 26.686 | −1.066 |
| North Pacific | 2026-11-25T00:00Z | −2.777 | −1.221 | +1.555 |
| South Atlantic (−20, −35) | 2024-01-01T00:00Z | −3.495 | −4.131 | −0.636 |
| South Atlantic | 2026-06-15T06:00Z | −21.093 | −19.527 | +1.566 |
| South Atlantic | 2026-11-25T00:00Z | 11.507 | 10.473 | −1.033 |
| Indian Ocean (75, −25) | 2024-01-01T00:00Z | 42.283 | 40.185 | −2.098 |
| Indian Ocean | 2026-06-15T06:00Z | −0.582 | −2.079 | −1.497 |
| Indian Ocean | 2026-11-25T00:00Z | −22.602 | −21.251 | +1.351 |
| Equatorial Pacific (−140, 0) | 2024-01-01T00:00Z | −41.253 | −41.363 | −0.109 |
| Equatorial Pacific | 2026-06-15T06:00Z | −51.014 | −46.138 | +4.876 |
| Equatorial Pacific | 2026-11-25T00:00Z | 42.071 | 38.822 | −3.249 |

Full precision is committed in `testdata/fes2022-validation.json`.

## Checks and browser evidence

- 25 focused Vitest tests passed across four files; five Python pipeline tests
  passed. Slice-1 station check passed: 836 stations, 0.24 MB gzip.
- `VITE_MAPBOX_TOKEN= npm run build` passed in 25.6 s. Only the existing chunk
  size warning remains.
- Production-preview Playwright/WebGL checks used Chromium 159, SwiftShader,
  Apple M4 Pro, with no Mapbox token. Desktop 1440 × 900: first interactive
  paint 3.764 s; 390 × 844: 0.326 s. Both loaded 4,454,167 encoded data bytes,
  had zero console/page errors and no horizontal overflow. Controls, both
  legends, FES/DOI attribution and surface visibility passed at both widths.
  Pause screenshots were identical; toggling the surface changed pixels.
- Evidence and logs: `/Users/russellmartin/scratchpad/tides-slice2/browser/`
  (`metrics.json`, `surface-1440.png`, `surface-390.png`, attribution images)
  and `/Users/russellmartin/scratchpad/tides-slice2/*-final.log`. These large
  artifacts are not committed. Re-run with `node src/Tides/measure_browser.mjs`
  from `my-app` against a production preview.

Token actuals are unavailable to the worker; active implementation time was
under 90 minutes. Remaining verification is the Conductor's independent review
and token-dependent Mapbox/performance check in the main checkout. Proposed
plan update: record slice-2 acceptance evidence and retain the recommended
2000× default; no scope or authority change is requested.
