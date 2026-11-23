# Seattle and Puget Sound population density

The regional prototype uses modeled residential population estimates for 2020. The page starts at 5 km and offers 1, 2, 5, 10, 20, 50 and 100 km widths on the equal-area source grid. Flat and 3D use the same density color bands and pick the same cell data. The default extrusion is 0.35 m per person/km², with a separate height multiplier.

## Source and coverage

Source data are GHS-POP R2023A, epoch 2020, V1.0, tile R4_C9, by Schiavina, Freire, Carioli and MacManus, European Commission, Joint Research Centre. The tile download notice attributes © European Union, 1995–2026 and licenses the data under CC BY 4.0, with credit and a description of changes required. The assets crop the tile to the pilot region, aggregate the counts and project the display corners to WGS84. Terms checked 2026-11-23. [JRC dataset and citation](https://data.jrc.ec.europa.eu/dataset/2ff68a52-5b5b-4a22-8f40-c41da8332cfe) · [Tile reuse notice](https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_54009_1000/V1-0/tiles/copyright.txt) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

The source is a Float64 World Mollweide (ESRI:54009) raster with 1,000 m pixels and upper-left origin (−10,041,000 m, 6,000,000 m) for this tile. The 300 × 200 pixel window starts at source row 300 and column 300, both zero-indexed. The projected extent is x [−9,741,000, −9,441,000] m, y [5,500,000, 5,700,000] m. All seven grids share the same lattice and include six complete geometric 100 km squares.

The tile uses a GDAL NoData-derived mask and a sentinel of −200. The crop contains 2,963 masked pixels and 36,700 valid zero pixels. Some open water has NoData and some internal water has valid zero, including Elliott Bay and parts of Puget Sound. Each output cell with any masked source pixel is incomplete and presents neither an estimated count nor a density. For complete cells, density is the unrounded count divided by the full projected square area, including water. Geometry is projected after aggregation. The map displays straight segments between projected corners.

Each level stores counts in row-major order with `null` for incomplete coverage. Its geometry stores west and east longitudes plus the common latitude at each vertex row. Within a row, inverse Mollweide longitude is linear in source x, so interpolation reconstructs the projected corners to the stored precision. The browser loads one gzip payload per grid-width request. Panning and zooming use the loaded array.

## Rebuild and verify

From `my-app/`, download the single source tile to scratch, then run the locked offline build and verifier.

```sh
scratch="$(mktemp -d)"
tile=GHS_POP_E2020_GLOBE_R2023A_54009_1000_V1_0_R4_C9
base=https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_54009_1000/V1-0/tiles
curl -fSL "$base/$tile.zip" -o "$scratch/$tile.zip"
unzip -o "$scratch/$tile.zip" "$tile.tif" -d "$scratch"
uv run --project src/Population/data --frozen python src/Population/data/build.py \
    "$scratch/$tile.tif" public/population --log "$scratch/build.log"
uv run --project src/Population/data --frozen python src/Population/data/verify.py \
    "$scratch/$tile.tif" public/population
npm test -- src/Population/Population.test.jsx
npm run build
```

The source TIFF is pinned by SHA-256. With the locked Python 3.11 environment already installed on an Apple M4 Pro, the regional window build took 0.63 s wall time. An independent rebuild matched all seven gzip payloads byte for byte. Only `meta.json` has a fresh generation timestamp.

| Width | Cells | Incomplete | Gzip bytes |
|---:|---:|---:|---:|
| 1 km | 60,000 | 2,963 | 200,758 |
| 2 km | 15,000 | 803 | 68,194 |
| 5 km | 2,400 | 161 | 16,652 |
| 10 km | 600 | 53 | 5,303 |
| 20 km | 150 | 21 | 1,560 |
| 50 km | 24 | 7 | 341 |
| 100 km | 6 | 3 | 172 |

The seven payloads total 292,980 bytes (286.1 KiB). The independent verifier compares each cell with a direct source-window sum and checks representative corner coordinates against direct projection. All seven resolutions match 2,091,200.730999031 estimated residents on the same three fully covered southern 100 km squares within an absolute tolerance of 10⁻⁸ people. Counting valid source pixels hidden in incomplete bins recovers the full valid source total of 5,209,837.589031594 at every width.

- Seattle waterfront, 2 km, source rows 378–379 and columns 450–451. The four source estimates are 0, 14,352.589384555817, 121.30077095143497 and 7,499.178897857666. Their sum is 21,973.069053364918 estimated residents, or 5,493.267263341229 people/km² over all 4 km².
- Puget Sound near Point Jefferson, 1 km, source row 365 and column 456. The valid pixel is zero for both count and density.
- Pacific coast off the Olympic Peninsula, 20 km, source rows 300–319 and columns 320–339. The mask marks 315 of the 400 pixels as NoData. The known values sum to 2.288525467738509 people. The cell presents incomplete coverage.

## Standalone browser check

A local production build loaded the component through a temporary test entry. Chromium 159 headless used SwiftShader on an Apple M4 Pro with 24 GiB RAM and macOS 26.6.2. Three fresh browser contexts at each size timed navigation through the first successful pick and the start of a pan through the next successful pick. The first desktop sample was the first use of the newly launched browser’s rendering stack.

| Viewport | Navigation to first pick | Pan to next pick | 1 km switch to pick (one sample) |
|---|---:|---:|---:|
| 1440 × 900 | 388–1,378 ms | 145–146 ms | 1,139 ms |
| 390 × 844, touch emulation | 347–353 ms | 122–135 ms | 580 ms |

Each fresh context made one 16,652-byte population request. Desktop wheel zoom and emulated pinch zoom, plus panning at both widths, made zero extra population requests. Picks, view switching, opacity, extrusion scale, keyboard width changes at all seven stops, the legend and the source credit passed without horizontal overflow. The standalone build measured about 251 kB gzip for the harness JS including React and deck.gl, 8 kB for CSS including shared styles, and 258 kB for the separate Mapbox bundle. The browser measurements used the grid over the local dark background without a live Mapbox basemap.

## Integration

The worker module entry is `src/Population/Population.jsx`. The main checkout still needs the `/Population` route and Home entry, a production build that includes the route, and a live Mapbox check with the configured token at desktop and 390 px. Check basemap alignment and attribution alongside the grid and source credit. For a later global decision, the pilot supplies a starting limit of 60,000 active cells, a level that took 0.58–1.14 s to switch to and pick in this run. Provisional trial budgets are ≤500 KiB of population data for initial overview, ≤1 MiB and eight population requests for a settled detailed viewport, and ≤250 ms pan-to-pick once its data is loaded. The pilot used about 4.9 MB gzip per million 1 km input pixels across all seven widths. At that pilot rate, an illustrative 150 million processed source pixels would take roughly 730 MB gzip and 26 minutes at the measured serial build rate. Provisional ceilings for evaluating a global format are 1 GiB compressed and 45 minutes of offline processing on comparable hardware. The calculation excludes download time and holds the pilot’s coverage and packaging mix fixed. Measure actual tile coverage, compression and I/O on representative windows before committing to those ceilings.
