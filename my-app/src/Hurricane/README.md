# Hurricane Explorer (`/Hurricane`)

An interactive map of global tropical-cyclone tracks with
per-storm satellite infrared imagery. Built on deck.gl over a Mapbox dark
basemap.

- Page component: [`Hurricane.jsx`](Hurricane.jsx)
- Storm detail + IR imagery: [`storm-info.jsx`](storm-info.jsx)
- Storm data: [`../../public/hurricane/core.json.gz`](../../public/hurricane/core.json.gz) (every storm and track point, about 5 MB), [`../../public/hurricane/latest.json.gz`](../../public/hurricane/latest.json.gz) (the newest seasons, about 60-120 KB, loaded first; refreshed daily on the live site by [`lambda/`](lambda/README.md)) and [`../../public/hurricane/polygons/`](../../public/hurricane/polygons/) (one wind-polygon file per storm with radii)
- Loading and expanding them: [`stormData.js`](stormData.js)
- Dataset metadata: [`../../public/hurricane/meta.json`](../../public/hurricane/meta.json) (`source`, `version`, `generatedAt`, `dataThrough`, `minSeason`, `maxSeason`, `latestTrackPoint`; the Lambda adds `latestSource` and `latestSourceSha256`)

## Map and globe

A Map / Globe switch draws the storms on deck.gl's experimental `_GlobeView`,
using the shared [`../components/globe.jsx`](../components/globe.jsx) (see the
[Tectonics README](../Tectonics/README.md#map-and-globe) for how the globe
works and where its coastlines come from). Map is the default. Switching keeps
the open storm and point, filters, settings and the centre of the view.

- The globe is dark in both themes, like the basemap.
- Heatmap, Grid and Max Wind Grid can't be drawn on this globe. They are
  disabled there; switching with one open shows Storm, and switching back
  returns to it.
- Track segments are split so they follow the surface.
- Wind rings are stored wrapped to ±180°; on the globe each is unwrapped so a
  ring across 180° stays in one piece. (The flat map draws such a ring the
  long way round the world.)
- Satellite frames are spaced like Web Mercator, so the globe layer says so
  (`_imageCoordinateSystem`).

## Data sources

| Data | Source | Used for |
|------|--------|----------|
| Storm tracks | **NOAA IBTrACS v04r01** (International Best Track Archive for Climate Stewardship) | positions, wind, pressure, wind-radii for every track point |
| Historical IR (1978–2015) | **NOAA NCEI HURSAT-B1 v06** | pre-rendered infrared frames |
| Recent IR (2016+) | **RAMMB / CIRA TC Real-Time** | infrared frames pulled live |
| Map frames (Sandy, Matthew, Hugo, Melissa) | **NOAA GridSat-B1** — Knapp and coauthors, 2011, doi:10.1175/2011BAMS3039.1; dataset doi:10.7289/V59P2ZKR | one georeferenced frame per three-hour track time, under the track |

Attribution links shown in the UI live in [`sources-panel.jsx`](sources-panel.jsx).
IBTrACS is the sole track source.

## How the track data is gathered and processed

The raw dataset is a single global NetCDF file, **`IBTrACS.ALL.v04r01.nc`**,
downloaded from NCEI:

```
https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/v04r01/access/netcdf/
```

It is ~23 MB and gitignored; place it in `src/Hurricane/`. The converter
[`data/convertIbtracsToJson.py`](data/convertIbtracsToJson.py) turns it into the
gzipped JSON the site serves:

```bash
cd src/Hurricane/data
uv run --with netCDF4 --with numpy --with geopy python convertIbtracsToJson.py
# → ../../../public/hurricane/core.json.gz
# → ../../../public/hurricane/latest.json.gz  (the seasons the page opens on)
# → ../../../public/hurricane/polygons/<sid>.json.gz
# → ../../../public/hurricane/meta.json  (season range and data-through date)
```

What the converter does:

1. Bulk-reads the NetCDF variables (lat/lon, `iso_time`, `usa_wind`/`wmo_wind`,
   `usa_pres`/`wmo_pres`, the 34/50/64 kt wind radii, `usa_rmw`, and metadata).
2. Walks each storm's track points, coalescing US-agency values with WMO
   fallbacks, normalizing status codes, and flagging coastline crossings.
3. Computes **wind-field polygons** from the quadrant radii (NE/SE/SW/NW) and a
   **max-wind-radius diamond** from `usa_rmw`, using `geopy` for nautical-mile
   geodesics.
4. Aggregates per-storm peak wind, minimum pressure, status list, track type,
   and the US ATCF id (used later to build RAMMB image URLs).
5. Writes `core.json.gz`: every storm with its track points as parallel
   arrays and no polygons. Each storm with wind radii also gets
   `polygons/<sid>.json.gz`. Both are gzipped at level 9 with mtime 0 and no
   file name, so two runs on the same input give byte-identical files.
6. Writes `latest.json.gz`: `{"fromSeason": N, "storms": [...]}`, the core
   entries whose `season` is `fromSeason` (the year before `dataThrough`'s
   year) or later, unchanged, in the same format and with the same writer
   (226 storms, 107 KB, for data through 2026-11-17). The year before is
   included so that late-year storms stay in it, and keep getting NOAA's
   revisions, through the next year. The live copy comes from the daily
   Lambda ([`lambda/README.md`](lambda/README.md)), which uses the same rule.
   To rebuild only this file from the published `core.json.gz` and
   `meta.json`, without the NetCDF, run
   `uv run --with netCDF4 --with numpy --with geopy python convertIbtracsToJson.py --latest-only`.
7. Writes `meta.json` beside it. `dataThrough` is the date of the latest
   track point. `minSeason` and `maxSeason` are the seasons in the file.
   The page uses those as the limits of the year inputs,
   and the Sources panel shows `dataThrough`.

### Output schema

`core.json.gz` is about 42 MB raw and 5 MB gzipped. Storms are in an array.
Each storm's track points are parallel arrays under `points`:

```jsonc
{
  "storms": [
    {
      "name": "KATRINA",
      "basin": "NA",
      "number": 12,
      "season": 2005,
      "id": "2005236N23285",
      "max_wind": 150,               // kt; null when the storm reported no wind
      "min_pressure": 902,           // mb (optional)
      "track_type": "main",          // IBTrACS: main, spur-*, PROVISIONAL, …
      "status_list": ["HU", "TS"],
      "record_type_list": ["L"],     // "L" = sea-to-land crossing
      "atcf_id": "AL122005",         // optional; drives RAMMB imagery
      "polygon_key": "2005236N23285", // optional; names polygons/<key>.json.gz
      "points": {
        "date_time": ["2005-08-25 18:00:00", ...],
        "status": ["HU", ...],
        "record_type": ["L", ...],
        "latitude": [26.1, ...],
        "longitude": [-80.4, ...],
        "wind": [70, ...],           // null where missing
        "wind_source": ["usa", ...], // optional column, null where missing
        "pressure": [984, ...],      // optional column, null where missing
        "max_wind_radius": [15, ...] // optional column (nm), null where missing
      }
    }
  ]
}
```

An optional column is left out when the storm never has a value. A storm
gets `"key"` only if its id repeats in IBTrACS (the page keys it by that).

[`stormData.js`](stormData.js) turns this back into the object the page uses:
keyed by storm id, each storm with `track_points` objects that also carry
`id`, `year`, `month`, `hours` and `minutes` (derived from `date_time`) and
leave out an optional field whose value is null.

`polygons/<key>.json.gz` is a list aligned with the storm's track points:
`null`, or that point's polygons as `[[lon, lat], ...]` rings under
`max_wind_poly` and `34_ne_poly` … `64_nw_poly` (34/50/64 kt × NE/SE/SW/NW).
The largest file is about 40 KB gzipped, the median about 3 KB.

`record_type` `"L"` is a coastline crossing: the USA record is `L`, or
`landfall == 0` while `dist2land > 0`. A point already over land
(`landfall == 0` and `dist2land == 0`) is not marked `L`.

`wind` is the USA 1-minute value when that cell is present, otherwise the WMO
value. `wind_source` is `"usa"` or `"wmo"`. WMO winds keep the reporting
agency's averaging period, often 10 minutes (BoM, Réunion, Wellington, New
Delhi). A point with neither source has `wind: null` and no `wind_source`.
`max_wind` is the peak reported wind, or null when the storm has none. A
reported 0 stays 0.

`track_type` is copied from IBTrACS. Values containing `spur`
(`spur-merge`, `spur-split`, `spur-other`, `*_spur`) duplicate another track.
Heatmap, Grid, Max Wind Grid, and Scatter drop those points. Storm view shows
them only while **Show spur tracks** is on. `provisional: true` is set when
`track_type` contains `PROVISIONAL`, and the storm panel appends
"Provisional" to the name.

## How the satellite imagery is produced

The page shows one IR frame per selected track point. There are two eras, split
at the **2016 season**:

- **1978–2015 → HURSAT-B1**, pre-rendered and hosted on our own bucket.
- **2016+ → RAMMB/CIRA**, fetched live from Colorado State.

### HURSAT-B1 (`data/buildHursatImages.py`)

For storms that were **Category 3+ (≥ 96 kt) or made landfall**, this script:

1. Downloads the per-storm HURSAT-B1 tarball from NCEI
   (`https://www.ncei.noaa.gov/data/hurricane-satellite-hursat-b1/archive/v06/{year}/`).
2. Picks the lowest view-zenith-angle NetCDF file per synoptic time.
3. Renders the `IRWIN` window-IR channel with the matplotlib `turbo_r` colormap
   (190–300 K) to a JPEG.
4. Uploads to `s3://makoa.link/hurricane-ir/{sid}/{YYYYMMDDHHMM}.jpg` with a
   1-year immutable cache header.

[`data/hursat_manifest.json`](data/hursat_manifest.json) is a server-side resume
log for this batch job only — the frontend never reads it. The site reconstructs
the same S3 key pattern on the fly.

### RAMMB/CIRA (live)

For 2016+ storms, [`storm-info.jsx`](storm-info.jsx) derives the RAMMB storm id
from `atcf_id` (e.g. `AL052019` → `2019al05`) and builds URLs under
`https://rammb-data.cira.colostate.edu/tc_realtime/`. Nothing is stored locally.

In both cases the component tries a series of nearby timestamps and falls back to
the next candidate on image load error.

### GridSat-B1 map frames (`data/buildGridsatWindow.py`)

While a storm is selected, the map draws the infrared frame for the GridSat
hour nearest the selected point (00, 03, 06, 09, 12, 15, 18, and 21 UTC).
Two track points in the same hour share that image. Stepping changes the
image when the nearest hour changes. The panel GIF is unchanged.

The frames are GridSat-B1 `irwin_cdr` (Knapp and coauthors, 2011,
*Bulletin of the American Meteorological Society*,
doi:10.1175/2011BAMS3039.1; dataset doi:10.7289/V59P2ZKR). One citation in
the sources panel covers them.

Four storms still use the JPEGs committed under `public/hurricane/gridsat/`.
`frames.json` stores each image name and the resampled geographic bounds,
and the `BitmapLayer` uses those bounds unchanged:

- Hurricane Sandy `2012296N14283`, 2012-10-21 18:00 through 2012-10-31 12:00.
- Hurricane Matthew `2016273N13300`, 2016-09-28 12:00 through 2016-10-10 00:00.
- Hurricane Hugo `1989254N13340`, 1989-09-10 12:00 through 1989-09-25 12:00.
- Hurricane Melissa `2025294N14290`, 2025-10-21 06:00 through 2025-11-01 06:00.

Every other storm is placed by the page. The bounds are the fixed 301 by 301,
0.07° window (latitude from −70°, longitude from −180°), spaced evenly in
EPSG:3857. The layer requests one object:

`https://makoa.link/hurricane-gridsat/{sid}/{YYYYMMDDHHMM}.jpg`

A missing object omits the layer. The page does not load a catalog frame
list. Those JPEGs are not in the Vite build and are not under
`public/hurricane/gridsat/`.

The crop job groups fixes by hour. For each hour it downloads
`GRIDSAT-B1.{YYYY}.{MM}.{DD}.{HH}.v02r01.nc` once from the NOAA Open Data
bucket, crops every storm in that file, uploads that hour's JPEGs, and only
then deletes the NetCDF and the crops. The NCEI `access/{year}/` folder is
the fallback only when that object 404s. Longitude is wrapped into −180..180.
A 301-cell window that crosses the date line is read from both edges and
joined. A fill window writes no JPEG. An hour whose windows are all fill is
recorded empty: there is no upload, and its NetCDF is deleted when that
record is written. A 404 is recorded absent.

`complete` means the crops are on disk and not uploaded. `uploaded` means
those puts succeeded. A later run skips an uploaded hour. It does not treat
`complete` as uploaded: when every expected JPEG is present and starts and
ends with JPEG markers, it uploads those files without downloading the
NetCDF again, then deletes the NetCDF and the crops. A failed upload keeps
the crops and leaves the hour `complete`. Objects are
`s3://makoa.link/hurricane-gridsat/{sid}/{YYYYMMDDHHMM}.jpg` with
`Content-Type: image/jpeg` and
`Cache-Control: public, max-age=31536000, immutable`. That prefix is not
`hurricane-ir/` and not `public/hurricane/gridsat/`. The scratch manifest
stays in `--out`, outside the repo. The script's default `--out` is
`public/hurricane/gridsat/`; do not use that for this catalog.

`--workers` accepts 1 through 8 and defaults to 1. A later slice uses 4 to 8
processes on the remaining hours. Each process claims the next hour from a
shared index under a lock, so two processes never take the same hour. It
downloads that file, crops it, uploads the JPEGs, and only then deletes the
NetCDF and the crops before it claims another. With `--workers 1`, or when
only one hour is left, this process does that hour itself and does not start
another. A process does not use threads, and it opens one NetCDF at a time.
The manifest write reads the file again under a lock and replaces that
hour's record only, so one process cannot drop another's. Slice 1 already
fetched 2023-10-20 and 1992-09-25 into `/tmp/makoa-gridsat-slice1` (16 hours
marked complete, crops on disk, no NetCDF). Do not download those days
again. A later run against that directory uploads those JPEGs and leaves the
hours uploaded.

```bash
cd src/Hurricane/data
uv run --with boto3 --with netCDF4 --with numpy --with pillow --with matplotlib \
    python buildGridsatWindow.py \
    --dates 2023-10-20,1992-09-25 \
    --out /tmp/makoa-gridsat-slice1
```

## How the frontend uses it

- On mount, `Hurricane.jsx` fetches `latest.json.gz`, `core.json.gz` and
  `meta.json` together. The latest file draws the opening map, and storm
  clicks and the storm panel work, while the core is still arriving; a small
  status at the bottom of the map shows the core's load percentage. A name
  search or a year range reaching before the opening season says "Searching
  older seasons…" instead of "No storms match" until the core arrives. The
  core is then merged (`mergeLatest` in `stormData.js`): seasons from the
  latest file's `fromSeason` on come from the latest file alone, older
  seasons from the core. Storms are not matched by id because NOAA re-issues
  a storm's id when it finalizes the track (2025's WUTIP, PITA and MUN, for
  example), and an id match would draw both copies. A latest file without
  `fromSeason` wins only where the ids match. The merge keeps the
  name, years, filters, open storm, selected point and map position. If
  `latest.json.gz` fails, the page waits for the core as before. If the
  core fails, the seasons from `fromSeason` on stay usable with a message
  saying the older seasons did not load. While the core loads, the notice
  names the seasons before `fromSeason`.
- Both files are decompressed in-browser (production serves them as
  `application/json` without `Content-Encoding`; `vite preview` adds
  `Content-Encoding: gzip`, so the gzip bytes are checked) and stay out
  of the JS bundle.
  The year inputs run from `minSeason` to `maxSeason`. The map opens on the
  year of `dataThrough` and later; a name search widens to every season unless
  the years were chosen. The Sources panel shows the date of the latest track
  point in the loaded storms. That is `dataThrough` unless `latest.json.gz`
  failed and the core, rebuilt only by hand, ends earlier.
- Five plot modes render via deck.gl: **Storm** (tracks + points + optional wind
  polygons for the open storm), **Scatter**, **Heatmap**, **Grid** (point counts per cell), and
  **Max Wind Grid** (max wind per cell).
- Points and tracks are colored by the **Saffir–Simpson** scale. The same
  bins are drawn on the map (`category-legend.jsx`) and in
  [`help-panel.jsx`](help-panel.jsx). A point with `wind: null` is gray and
  is not on that scale. It also fails the wind-range filter, so it stays out
  of Scatter, Heatmap, Grid, and Max Wind Grid.
- Filters cover basin, year, month, wind/pressure range, and status.
  Scatter mode can keep only the 6-hour fixes. Storm view has a **Show spur tracks** toggle, off by
  default.
- Selecting a point opens a wind/pressure chart plus the IR frame described above.
- **Play/Pause** sits with the point controls (desktop panel and phone sheet)
  and steps the open storm through `forwardSelectedPoint`. Each point waits
  600 ms and for its IR frame to load or be found missing, capped at 2.5 s;
  points without imagery use only the interval. While playing, the last frame
  (with its own alt text) stays up until the next is ready, so the panel does
  not flash "Loading imagery…" or resize. Play stops at the last point (Play
  there restarts from the first), on any manual step, slider move, point click,
  close or storm change, when the page is hidden, and on unmount. `pt` is
  written once when play stops, not on every step, because Safari limits
  history calls. The map does not move. With `prefers-reduced-motion: reduce`
  the button is not shown and stepping stays manual.
- **Search and links.** A name, or Min and Max Year set to one season, lists
  up to 10 of the filtered storms (newest first) under the Name box as
  buttons with basin, dates and peak category. Choosing one opens it through
  the same `selectStorm` path as a click, closes the phone Controls drawer and
  moves focus to the storm panel's title. An open storm draws alone even when
  the filters would hide it; the filters are not changed, so closing it brings
  the filtered set back.
  The open storm and point are kept in the address as `?storm=SID&pt=n` (`pt`
  indexes the full track) with `history.replaceState`, which keeps the other
  parameters, the hash and React Router's state and adds no history entry. Closing
  removes only `storm` and `pt`. On load a link opens once its storm is here:
  a storm older than `latest.json.gz` waits for the core with a notice, and an
  unknown id is reported only when the core is in or has failed. A missing,
  malformed or out-of-range `pt` opens the first point, and a valid link closes
  the first-visit help. A waiting link is dropped when the visitor opens a
  storm, searches, changes the years or changes Mode first. `pt` can drift if a
  data refresh changes a storm's points.
- Opening a storm with `polygon_key` fetches its one polygon file. The two
  wind radii checkboxes draw that storm's polygons only; with no storm open
  the filter panel asks the visitor to open one. A late file for a storm that
  is no longer open is not drawn, and a failed fetch leaves the radii off
  without touching the storm panel.

The map requires `VITE_MAPBOX_TOKEN` (see the root README).

### Map style

The basemap is `mapbox://styles/mapbox/dark-v9` (`MAP_STYLE` in `Hurricane.jsx`)
in both site themes; only the panels, drawers and tooltips follow the theme
(user ruling, 2026-11-17). It stays on v9: the Saffir–Simpson colours were
chosen against it, and the v11 styles need a newer mapbox-gl than the 2.8.2 the
site uses (v11's fog/globe properties are rejected; see `MAP_STYLES` in
`src/Tectonics/Tectonics.jsx`).

## Refreshing the track data

On the live site the newest seasons refresh themselves: the daily Lambda in
[`lambda/`](lambda/README.md) rewrites `latest.json.gz`, `meta.json` and
`polygons/live/` from IBTrACS last3years. A manual rebuild is still needed for
older seasons (NOAA's revisions of storms before `fromSeason`) and after a
converter change. Rebuild about once a year, after the spring best-track
updates; otherwise a season that drops out of `latest.json.gz` in January
falls back to the core's older copy.

1. Download `IBTrACS.ALL.v04r01.nc` from NCEI into `src/Hurricane/` (the file is gitignored):

   https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/v04r01/access/netcdf/IBTrACS.ALL.v04r01.nc

2. Run the converter:

   ```bash
   cd src/Hurricane/data
   uv run --with netCDF4 --with numpy --with geopy python convertIbtracsToJson.py
   ```

   That rewrites `public/hurricane/core.json.gz`, `public/hurricane/latest.json.gz`, `public/hurricane/polygons/`
   (stale files are removed) and `public/hurricane/meta.json`.

3. Run the checks from `my-app/`:

   ```bash
   bash test-pipelines.sh
   ```

4. Hand `public/hurricane/` (`core.json.gz`, `latest.json.gz`, `polygons/` and `meta.json`) to the Conductor. Publishing it is a separate, user-approved deploy. This procedure does not deploy.
   Once the Lambda has published, `deploy.sh` uploads only `core.json.gz` and
   `polygons/` (not `polygons/live/`); the Lambda's `latest.json.gz` and
   `meta.json` stay, and the page still takes the newest seasons from them.
   If the converter's output format changed, redeploy the Lambda and invoke it
   once with `{"force": true}` (see [`lambda/README.md`](lambda/README.md)).

HURSAT imagery is a different batch job (`data/buildHursatImages.py`, above). It is not part of this track refresh.

## Tests

Pipeline tests are local and offline. From `my-app/`:

```bash
./test-pipelines.sh
```

That installs the locked environment in [`../pipeline_testing`](../pipeline_testing)
(`uv.lock`, Python 3.11) and runs the Hurricane and Snow suites. Hurricane only:

```bash
uv run --directory src/pipeline_testing --frozen \
  pytest --rootdir "$PWD/src/Hurricane" "$PWD/src/Hurricane/tests"
```

Direct pins are in [`requirements-dev.txt`](requirements-dev.txt) (pytest 9.2.0,
pytest-socket 0.8.1, moto 5.2.5 with the `s3` extra). Transitive pins, including
boto3, are in the lock. Runtime libraries stay on the `uv run --with` commands
above.

`pytest-socket` blocks Python sockets, including DNS. AWS credential files are
set to `/dev/null`, credential environment variables are removed, and EC2
instance metadata is disabled. S3 tests take the `moto_s3` fixture; its dummy
`testing` keys exist only inside that fixture, and the credential files stay
on `/dev/null`. `make_s3_client` still requests the `makoa` profile, which
cannot load under that setting, so a test that calls it has to patch
`make_s3_client`. GridSat hour tests replace `upload_hour` and do not call
the client. pytest-socket does not see a `curl` subprocess; patch the
download helper instead of letting it run.
