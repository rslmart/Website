# Population global coverage trial (scratch)

Trial code for `website-prop-population-density-map` global decision. Not production.
Owned files: this directory only. Data, assets, logs and reports live in scratch
(`/Users/russellmartin/scratchpad/population-global-trial/`), outside Git.

## Files
- `trial_global.py` — build coarse overview (50/100 km) + fine chunks (5/10/20 km) for
  Tokyo, Lisbon, NZ antimeridian viewports from GHS-POP R2023A tiles.
- `verify_trial.py` — verify stable IDs, counts, densities across adjacent chunks,
  dedup on overlap, antimeridian handling, zero vs NoData.

## Run
```sh
uv run --project my-app/src/Population/data --frozen python my-app/src/Population/trial/trial_global.py \
  --tiles-dir /path/to/tiles --out /path/to/scratch/output
uv run --project my-app/src/Population/data --frozen python my-app/src/Population/trial/verify_trial.py \
  --out /path/to/scratch/output
```

## Notes
- Sample tiles only (15 of ~648). Completeness figures are trial artifacts.
- NZ antimeridian west-range chunks are empty: no left-hemisphere tiles at NZ latitude
  were available (R3_C6.zip corrupt). East-range tiles contain the antimeridian internally.
- Pan-to-pick not measured here; projected from regional pilot.