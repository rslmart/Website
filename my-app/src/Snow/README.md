# WA Snowfall (`/Snow`)

A dashboard comparing snowfall across Washington State mountain passes by season,
with El Niño / La Niña (ENSO) context. Rendered with Recharts.

- Page component: [`SnowPage.jsx`](SnowPage.jsx)
- Snowfall updater: [`pipeline/snow.py`](pipeline/snow.py)
- ONI generator: [`pipeline/oni.py`](pipeline/oni.py)
- Served data: [`../../public/snow/`](../../public/snow/)

The page loads `pass_snowfall_data.json`, `oni.json`, and `enso.json` from
`public/snow/` at runtime.

## Refresh

From `my-app/`:

```bash
npm run snow:refresh
```

That uses the pin in this directory (`.python-version` is `3.11`,
`requires-python` is `>=3.11`, `uv.lock` and `requirements.txt` are the frozen
export). The updater's dependency list is empty. The command runs:

1. `Snow.pipeline.snow` reads `public/snow/pass_snowfall_data.json`, requests
   the active WSDOT season for each pass, and writes that file back. The same
   run refreshes the sibling `enso.json` and `oni.json`.
2. `Snow.pipeline.oni` writes `public/snow/oni.json` from the CPC Oceanic Niño
   Index table.

The same two steps with `uv` or with `python3` (3.11 or newer), from `my-app/`:

```bash
export PYTHONPATH=src
uv run --project src/Snow --frozen python -m Snow.pipeline.snow \
  --input public/snow/pass_snowfall_data.json \
  --output public/snow/pass_snowfall_data.json
uv run --project src/Snow --frozen python -m Snow.pipeline.oni \
  --output public/snow/oni.json
```

```bash
export PYTHONPATH=src
python3 -m Snow.pipeline.snow \
  --input public/snow/pass_snowfall_data.json \
  --output public/snow/pass_snowfall_data.json
python3 -m Snow.pipeline.oni --output public/snow/oni.json
```

`--current` is the default: the season comes from the date of the run, so
there is no season constant to edit and no copy into `public/snow/`. A full
history rebuild is the same updater with `--backfill` on those paths.

The updater writes `public/snow/snow-update.log`. Leave that file
uncommitted. `deploy.sh` already skips it on upload.

On the live site, a daily Lambda owns `pass_snowfall_data.json` and `meta.json`,
and `deploy.sh` skips both. The repo copies are for local preview; ENSO and ONI
still publish through a deploy. See [`lambda/README.md`](lambda/README.md).

## Data sources

| Data | Source | Ingested by |
|------|--------|-------------|
| Daily snow depth / new and accumulated snowfall | **WSDOT** Real-time Mountain Pass API (JSON) | `pipeline/snow.py` |
| ENSO / ONI | **NOAA CPC** Oceanic Niño Index and the weekly Niño 3.4 table | `pipeline/oni.py` and `pipeline/snow.py` |

Passes tracked (WSDOT `MountainPassId`): Blewett US-97 (1), Sherman SR-20 (9),
Stevens US-2 (10), Snoqualmie I-90 (11), White US-12 (12).

```
https://wsdot.com/Travel/Real-time/Service/api/MountainPass/SnowFallData?MountainPassId={id}&Year={year}
```

`Year` is the season start year (for example `2025` covers October 2025
through the following summer).

### Schema (`public/snow/pass_snowfall_data.json`)

`generatedAt` and `lastDate` (one ISO date per pass) sit beside the pass map.
Each pass maps a season start year to WSDOT's month records:

```jsonc
{
  "<PassKey>": {
    "<SeasonStartYear>": [
      {
        "month": "Nov", "monthNum": 11, "year": 2025, "displayOrder": 1,
        "avgNewSnowfallInches": 0.73, "avgTotalSnowfallInches": 3,
        "dailySnowFall": [
          {
            "day": 3,
            "newDailySnowFall": 0.0,
            "totalSnowFall": 4,
            "accumulatedSnowFall": 0
          }
        ]
      }
    ]
  }
}
```

WSDOT returns sparse records: only days and months with measurements appear.

## ONI

`pipeline/oni.py` reads:

```
https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt
```

Snowfall season `S` is the anomaly on the DJF row CPC labels year `S+1`.
`public/snow/oni.json` stores those season values, the latest 3-month row,
and `fetchedAt`. The page fetches that file.

Phase cuts in `SnowPage.jsx`: El Niño ≥ +0.5, La Niña ≤ −0.5, otherwise
Neutral. Strength (weak / moderate / strong / very strong) breaks at
0.5 / 1.0 / 1.5 / 2.0.

## How the frontend uses it

- `SnowPage.jsx` fetches `pass_snowfall_data.json`, `enso.json`, and `oni.json`
  from `/snow/` at runtime.
- Pass and season selectors drive three Recharts panels: **Snow Depth**
  (`totalSnowFall`), **Accumulated Snowfall** (`accumulatedSnowFall`), and
  **New Daily Snowfall** (`newDailySnowFall`).
- For each pass it computes client-side baselines across seasons — an all-season
  Average plus separate La Niña and El Niño averages — and auto-selects the
  highest- and lowest-snowfall seasons for comparison lines. The data logic
  lives in `snowStats.js`:
  - The chart runs September through June, so early and late readings are drawn.
  - Baseline days backed by fewer than 3 seasons are omitted, and Feb 29 is
    left out of the baselines (it only exists in leap winters). Accumulated
    baselines are the running sum of each day's mean new snow. Days with 3–6
    seasons are shaded; on those days the average moves by at most 12 inches.
  - "Lowest season" only considers seasons that are over and have data in
    each of Dec–Mar, so empty (`[]`), gappy or in-progress seasons can't win.
  - Switching to a pass that lacks the chosen season falls back to that
    pass's newest season with data.
- A card above the charts shows the selected pass's latest report (its
  `lastDate` reading): snow depth, snowfall so far, and that total against
  earlier winters on the exact same month and day (percent of their mean and
  rank, ties labelled, at least 3 earlier winters needed). It ignores the
  chart's season control. A latest report from an earlier winter is labelled
  as such; a pass with no `lastDate` shows a no-report state
  (`passSnapshot` in `snowStats.js`).
- If the data fetch fails, the page shows the error with a Retry button.
- A badge shows the current winter's ENSO status, colored by phase.

## Tests

From `my-app/`:

```bash
npm run test:pipelines
npx vitest run src/Snow
```

`npm run test:pipelines` is the pipeline suite. Its Snow half installs the
locked environment in [`../pipeline_testing`](../pipeline_testing), blocks
sockets, and does not fetch WSDOT or CPC. Direct pins for that test
environment are in [`requirements-dev.txt`](requirements-dev.txt). The
updater's runtime pin is the empty `requirements.txt` here.

`Data/getData.py` is the old bulk fetcher. Refresh does not call it. Its
tests stub WSDOT and write under a temporary directory.
