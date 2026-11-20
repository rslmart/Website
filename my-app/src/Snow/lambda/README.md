# WA Snowfall Lambda sketch (not deployed)

This directory is an AWS SAM sketch. It has never been deployed, so no
schedule is refreshing the site.

Local snowfall and ONI updates are `npm run snow:refresh` from `my-app`.
That command writes `public/snow/` on this machine. See the
[Snow README](../README.md).

## Files

- `handler.py` — would fetch the current WSDOT season for each pass, merge it
  into an S3 object, and invalidate CloudFront. Standard library plus boto3.
  Invoking it uploads to the bucket in `BUCKET_NAME` and invalidates
  `DISTRIBUTION_ID`. There is no dry-run flag.
- `template.yaml` — SAM template for that function, a schedule, and an IAM
  policy limited to one object and one distribution. Applying the template
  would create those resources. It has not been applied.

## Leave the live bucket alone

`python handler.py` writes whatever bucket `BUCKET_NAME` names and
invalidates that CloudFront distribution. The makoa.link bucket is not a
local test target. Use `npm run snow:refresh` when the goal is to update
`public/snow/`.

The automated tests call neither WSDOT nor AWS. From `my-app/`:

```bash
npm run test:pipelines
```

S3 checks use moto. See the Snow README.
