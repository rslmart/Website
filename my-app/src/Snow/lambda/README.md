# WA Snowfall Lambda

`template.yaml` is an AWS SAM stack that refreshes the live snowfall data once
a day at 15:00 UTC, October through May. It is the only writer of
`snow/pass_snowfall_data.json` and `snow/meta.json` on the live site;
`deploy.sh` skips both. If it breaks, the page's "Data through" date stops
moving. See the [Snow README](../README.md).

## What the function runs

There is no separate Lambda code. The function is
`Snow.pipeline.snow.handler` (`pipeline/snow.py`), the same change/repair
flow as `python -m Snow.pipeline.snow --upload`:

- Reads `snow/pass_snowfall_data.json` from S3 (a read failure stops the run;
  the data key is never treated as missing).
- Fetches and validates the current WSDOT season for the five passes (every
  date inside the season's August-July window and not after the run date). A
  season already stored is merged date by date: WSDOT's values win for the
  dates it sends, stored dates it omits stay, and a duplicate date fails the
  run.
- On a change, puts the data and `snow/meta.json`, then invalidates those two
  CloudFront paths.
- When nothing changed, rewrites `meta.json` only if it is missing or its
  `version` is not the served data's, then invalidates. Without
  `s3:ListBucket`, AWS answers a missing `meta.json` with 403, so a 403 on
  that key alone counts as missing.
- Refuses to publish a non-finite number (`Infinity`/`NaN` is not JSON).
- Raises on any failure.
  Error messages name the object key and AWS error code, never the bucket.
  Async retries are 0; the next scheduled run retries.
- Logs to stdout (CloudWatch Logs) and returns the per-pass result
  (`pass`, `year`, `days`, `through`), the `changed` decision and
  `metaRepaired`.

`{"dryRun": true}` reads both objects (data, then `meta.json` under the same
403-as-missing rule), fetches and validates, and returns the same report with
no put and no invalidation. `metaRepaired` then says whether an unchanged run
would rewrite `meta.json`. A scheduled event has no
`dryRun` and publishes.

## Deploy

From this directory, with the deploy variables loaded as `deploy.sh` loads them:

```bash
SAM_CLI_TELEMETRY=0 sam deploy --template-file template.yaml \
  --stack-name wa-snowfall-updater --region us-east-1 --resolve-s3 \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides "BucketName=$S3_BUCKET" "DistributionId=$CLOUDFRONT_DISTRIBUTION_ID"
```

No `sam build` is needed: the code is standard library plus the runtime's
boto3. To remove everything, delete the `wa-snowfall-updater` stack and drop
the two excludes from `deploy.sh`.

## Tests

From `my-app/`, offline: `npm run test:pipelines`. The handler tests are in
`src/Snow/tests/test_handler.py`.
