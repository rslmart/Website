# WA Snowfall Lambda (not deployed)

`template.yaml` is an AWS SAM stack for the in-season snowfall publisher. It
has not been deployed, so no schedule is refreshing the site yet. Until it
is, local updates are `npm run snow:refresh` from `my-app`, which writes
`public/snow/`. See the [Snow README](../README.md).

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
- Raises on any failure, so the invocation counts in the `Errors` metric.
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

## Template

- `CodeUri: ../pipeline`, `Handler: snow.handler`. Standard library only;
  boto3 comes from the Lambda runtime.
- IAM: `s3:GetObject`/`s3:PutObject` on the two object ARNs and
  `cloudfront:CreateInvalidation` on the one distribution, plus the
  CloudWatch Logs permissions SAM adds to every function. No `s3:ListBucket`.
- Schedule `cron(0 15 * 10-12,1-5 ? *)` (15:00 UTC, October-May). Its state
  is the `ScheduleEnabled` parameter, default `false`; pass it on every
  deploy so a redeploy never silently flips the rule.
- A CloudWatch alarm on `Errors` (timeouts included) emails `AlarmEmail`
  through SNS once the subscription is confirmed.
- Timeout 900 s covers five passes with retries.
- `BucketName`, `DistributionId` and `AlarmEmail` have no defaults and are
  `NoEcho`. Pass them with `--parameter-overrides` from the local
  environment without printing them. Do not use `sam deploy --guided`:
  `samconfig.toml` and `.aws-sam/` are ignored and never committed.

## Offline checks

No AWS account or network. From `my-app/`:

```bash
npm run test:pipelines
```

`src/Snow/tests/test_handler.py` drives the handler on moto S3; the merge
and failure cases are in `test_snow_updater.py`. Template checks, from this
directory, with credentials and telemetry off:

```bash
SAM_CLI_TELEMETRY=0 env -u AWS_PROFILE -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY \
  -u AWS_SESSION_TOKEN AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null \
  sam validate --lint
# Same prefix, then: sam build   (needs python3.12 on PATH)
```

Plain `sam validate` (without `--lint`) may call AWS. Deploying, invoking
and enabling the schedule are separate, approved steps; none is described
here.
