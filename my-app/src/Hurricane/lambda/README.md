# Hurricane refresh Lambda

`template.yaml` is an AWS SAM stack that keeps the newest storms on
`/Hurricane` current without a rebuild or deploy, the way the
[Snow Lambda](../../Snow/lambda/README.md) does for snowfall. Once a day at
18:00 UTC it checks NOAA's `IBTrACS.last3years.v04r01.nc` (about 1.5 MB, which
NOAA updates about weekly). If it breaks, the page's "Data through" date stops
moving and the core's storms still show.

## What it owns

Once it has published, the function is the only writer of:

- `hurricane/latest.json.gz`: every storm from `fromSeason` on, where
  `fromSeason` is the year before `dataThrough`'s year (2025 for data through
  2026-12-13: 229 storms, 113 KB). The page draws it first and takes those
  seasons from it alone; older seasons come from `core.json.gz`. The year
  before is included so late-year storms (December typhoons, southern
  storms) stay current through January and get NOAA's later best-track
  revisions. The manual build writes the same file with the same rule
  (`latest_document` in `../data/convertIbtracsToJson.py`).
- `hurricane/polygons/live/<storm key>-<12 hex>.json.gz`: wind polygons for
  those storms, named by a hash of their content. A browser holding an older
  `latest.json.gz` loads the polygons that match it. They are never
  overwritten or deleted (a few hundred KB a year) and need no invalidation.
- `hurricane/meta.json`: kept from the published copy (the core's `source`
  and `minSeason`) with `version`, `generatedAt`, `dataThrough`,
  `latestTrackPoint` and `maxSeason` from the new file, plus `latestSource`
  and `latestSourceSha256`.

`deploy.sh` never uploads `polygons/live/`, and skips `latest.json.gz` and
`meta.json` once `hurricane/latest.json.gz` is in the bucket.

## What a run does

The handler is `refreshLatest.handler` in [`../data/refreshLatest.py`](../data/refreshLatest.py).
It converts with the manual build's own code (`read_storms`, `split_storms`,
`latest_document`, `gzip_json`), so there is one converter.

1. Reads `hurricane/meta.json` (a read failure stops the run).
2. Downloads the source and stops unless the response is a complete 200
   (body length equals `Content-Length`), at least 500 KB, and starts with
   the NetCDF4/HDF5 signature.
3. If its SHA-256 equals `latestSourceSha256` in `meta.json`, writes nothing.
4. Converts it and stops if the file has fewer than 60 storms in `fromSeason` or none in
   the next season, runs through an earlier date than the published `dataThrough`, or does not reach back
   to 1 July of the year before `fromSeason` (where a southern season starts).
5. Puts the polygon files, then `latest.json.gz`, then `meta.json`, each as
   `application/json` with `Cache-Control: public, max-age=3600` (what
   `deploy.sh` sets), then invalidates `/hurricane/latest.json.gz` and
   `/hurricane/meta.json`.

Any failure raises; async retries are 0 and the next day's run tries again.
The exception is a failed invalidation: it is not repeated, and the one-hour
cache expires by itself.
`{"force": true}` republishes an unchanged source, for after a change to the
converter code.

## Package, memory and time

`sam build` installs `../data/requirements.txt` (netCDF4 1.7.5.1.post1, numpy
2.5.5, geopy 2.5.0, the test pins) as manylinux x86_64 wheels for Python
3.14 without Docker: 94 MB unzipped, 28 MB zipped, under Lambda's 250 MB
limit. boto3 comes from the runtime. Reading the CSV with the standard library
instead was not done: it would need a second reader beside the NetCDF one.

A local run on the real file took 11 s of CPU (19 s wall, with download) and
about 290 MB peak memory; an unchanged run takes about 5 s. The function has
1024 MB (more memory also means more CPU) and a 300 s timeout.

## Deploy

Needs `sam` and `python3.14` on `PATH`, and the deploy variables loaded as
`deploy.sh` loads them. The build goes to a temporary folder so nothing
lands in the repository.

```bash
cd src/Hurricane/lambda
SAM_CLI_TELEMETRY=0 sam build --build-dir "${TMPDIR:-/tmp}/hurricane-sam"
SAM_CLI_TELEMETRY=0 sam deploy --template-file "${TMPDIR:-/tmp}/hurricane-sam/template.yaml" \
  --stack-name hurricane-latest-updater --region us-east-1 --resolve-s3 \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides "BucketName=$S3_BUCKET" "DistributionId=$CLOUDFRONT_DISTRIBUTION_ID"
```

The role can read `hurricane/meta.json`, write `hurricane/meta.json`,
`hurricane/latest.json.gz` and `hurricane/polygons/live/*`, and invalidate
the one distribution. To remove everything, delete the
`hurricane-latest-updater` stack and the `hurricane` excludes in `deploy.sh`.

### First release, in this order

1. Site deploy (`./deploy.sh`). The bucket has no `hurricane/latest.json.gz`
   yet, so it uploads the repo's `latest.json.gz` and `meta.json` with
   `core.json.gz` and `polygons/`, then the HTML. The page works on its own
   from here, with data through the repo's date.
2. Deploy the stack (above).
3. Run it once instead of waiting for 18:00 UTC:

   ```bash
   aws lambda invoke --function-name hurricane-latest-daily-updater \
     --region us-east-1 --cli-read-timeout 310 /dev/stdout
   ```

   The repo's `meta.json` has no `latestSourceSha256`, so it publishes and
   reports `"changed": true` with the new `dataThrough`. A second invoke
   reports `"changed": false`.

Later site deploys skip the Lambda's files. A manual core rebuild deployed
later uploads `core.json.gz` and `polygons/` only; the page still takes
`fromSeason` on from the Lambda's `latest.json.gz`, so nothing goes back in
time, and the rebuild refreshes the older seasons. If the rebuild changed
the output format, redeploy the stack and invoke it with
`--payload '{"force":true}' --cli-binary-format raw-in-base64-out`.

## Local run and tests

With a folder standing in for the bucket (seed it with
`hurricane/meta.json`); CloudFront invalidations are printed:

```bash
cd src/Hurricane/data
mkdir -p /tmp/bucket/hurricane && cp ../../../public/hurricane/meta.json /tmp/bucket/hurricane/
uv run --with netCDF4==1.7.5.1.post1 --with numpy==2.5.5 --with geopy==2.5.0 \
  python refreshLatest.py --local /tmp/bucket
```

Tests: `bash test-pipelines.sh` from `my-app/`
([`../tests/test_refresh_latest.py`](../tests/test_refresh_latest.py)).
