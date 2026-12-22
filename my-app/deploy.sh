#!/usr/bin/env bash
#
# Build the site and deploy it to S3 + invalidate CloudFront.
#
# Configuration (set via environment or a gitignored my-app/.env.deploy file):
#   S3_BUCKET                   (required) target bucket name, e.g. my-site-bucket
#   CLOUDFRONT_DISTRIBUTION_ID  (required) distribution to invalidate, e.g. E1234ABCDEF
#   AWS_PROFILE                 (optional) named AWS CLI profile to use
#   AWS_REGION                  (optional) bucket region, defaults to us-east-1
#   BUILD_PATH                  (optional) build output dir, defaults to "build"
#
# Usage:
#   ./deploy.sh                 build, sync, invalidate
#   ./deploy.sh --skip-build    deploy the existing build/ without rebuilding
#   ./deploy.sh --dry-run       show what would be uploaded, change nothing
#   ./deploy.sh --yes           skip the confirmation prompt
#   ./deploy.sh --help
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

DRY_RUN=false
SKIP_BUILD=false
ASSUME_YES=false

for arg in "$@"; do
    case "$arg" in
        --dry-run)    DRY_RUN=true ;;
        --skip-build) SKIP_BUILD=true ;;
        --yes|-y)     ASSUME_YES=true ;;
        -h|--help)
            sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *)
            echo "Unknown option: $arg (try --help)" >&2
            exit 1
            ;;
    esac
done

# Load local, gitignored config if present.
if [[ -f .env.deploy ]]; then
    set -a
    # shellcheck disable=SC1091
    source .env.deploy
    set +a
fi

: "${S3_BUCKET:?Missing S3_BUCKET. Set it in my-app/.env.deploy (see .env.deploy.example).}"
: "${CLOUDFRONT_DISTRIBUTION_ID:?Missing CLOUDFRONT_DISTRIBUTION_ID. Set it in my-app/.env.deploy (see .env.deploy.example).}"

BUILD_DIR="${BUILD_PATH:-build}"
AWS_REGION="${AWS_REGION:-us-east-1}"

# Shared AWS CLI flags (profile is optional).
AWS_ARGS=()
[[ -n "${AWS_PROFILE:-}" ]] && AWS_ARGS+=(--profile "$AWS_PROFILE")

DRY_RUN_ARG=()
$DRY_RUN && DRY_RUN_ARG+=(--dryrun)

command -v aws >/dev/null 2>&1 || { echo "Error: aws CLI not found. Install it: https://aws.amazon.com/cli/" >&2; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "Error: npm not found." >&2; exit 1; }

echo "Verifying AWS credentials..."
if ! aws sts get-caller-identity "${AWS_ARGS[@]}" >/dev/null 2>&1; then
    echo "Error: AWS credentials are not configured or the profile is invalid." >&2
    echo "Configure with 'aws configure'${AWS_PROFILE:+ --profile $AWS_PROFILE} or set AWS_PROFILE." >&2
    exit 1
fi

echo
echo "  Bucket:       s3://$S3_BUCKET"
echo "  Distribution: $CLOUDFRONT_DISTRIBUTION_ID"
echo "  Region:       $AWS_REGION"
echo "  Profile:      ${AWS_PROFILE:-<default>}"
echo "  Build dir:    $BUILD_DIR"
$DRY_RUN && echo "  Mode:         DRY RUN (no changes will be made)"
echo

if ! $ASSUME_YES && ! $DRY_RUN; then
    read -r -p "Deploy to the above bucket/distribution? [y/N] " reply
    [[ "$reply" =~ ^[Yy]$ ]] || { echo "Aborted."; exit 0; }
fi

# 1. Build (unless skipped).
if $SKIP_BUILD; then
    echo "Skipping build (--skip-build)."
else
    echo "Building production bundle..."
    npm run build
    # The build gives copied public/ files a new timestamp, which makes the sync
    # below re-upload all of them. Restore the originals so it skips unchanged ones.
    cp -Rp public/. "$BUILD_DIR"/
fi

if [[ ! -d "$BUILD_DIR" ]]; then
    echo "Error: build directory '$BUILD_DIR' does not exist. Run without --skip-build." >&2
    exit 1
fi

# 2. Upload fingerprinted assets first with a long, immutable cache. These
#    filenames change on every content change, so they are safe to cache forever.
#    Keep every old generation during publication: cached or open HTML may still
#    reference it. Old-asset cleanup is a separate maintenance operation that
#    needs its own approval and must first retain all assets referenced by live
#    and rollback HTML plus a complete previous generation. This script never
#    performs that cleanup.
echo "Uploading hashed assets (immutable cache, retaining old generations)..."
aws s3 sync "$BUILD_DIR/assets" "s3://$S3_BUCKET/assets" \
    --cache-control "public, max-age=31536000, immutable" \
    "${DRY_RUN_ARG[@]}" "${AWS_ARGS[@]}" --region "$AWS_REGION"

# 3. Upload non-HTML files with a short cache (favicons, manifest, and the
#    non-hashed data files under hurricane/, royalty/, snow/, tectonics/).
#    NOTE: deliberately no deletion here. The bucket also hosts large,
#    externally-managed content that is not produced by the build (e.g. the
#    hurricane-ir/ satellite imagery uploaded by the data pipeline). A root-level
#    deletion would erase all of it, so we only ever add/update at the root.
#    The Snow Lambda owns the two excluded snow/ data files; the repo copies are
#    older and must not overwrite them. The Hurricane Lambda owns
#    hurricane/latest.json.gz, hurricane/meta.json and hurricane/polygons/live/
#    (src/Hurricane/lambda/README.md). Until it has published, the bucket has
#    no hurricane/latest.json.gz and this deploy seeds both files from the repo.
#    Never sync the bucket root: that lists every satellite image (470,000+) and
#    takes minutes. Copy the few root files and sync each built directory.
# True once hurricane/latest.json.gz is in the bucket. Any error other than
# "not found" stops the deploy rather than overwrite the Lambda's files.
hurricane_seeded() {
    local err
    if err=$(aws s3api head-object --bucket "$S3_BUCKET" --key hurricane/latest.json.gz \
            "${AWS_ARGS[@]}" --region "$AWS_REGION" 2>&1 >/dev/null); then
        return 0
    fi
    if [[ "$err" == *"(404)"* || "$err" == *"Not Found"* ]]; then
        return 1
    fi
    echo "Error: could not check hurricane/latest.json.gz in the bucket: $err" >&2
    exit 1
}

echo "Uploading remaining non-HTML files (short cache)..."
aws s3 cp "$BUILD_DIR" "s3://$S3_BUCKET" --recursive \
    --exclude "*/*" \
    --exclude "*.html" \
    --cache-control "public, max-age=3600" \
    "${DRY_RUN_ARG[@]}" "${AWS_ARGS[@]}" --region "$AWS_REGION"
for DIR in "$BUILD_DIR"/*/; do
    NAME="$(basename "$DIR")"
    [[ "$NAME" == assets ]] && continue
    EXCLUDES=(--exclude "*.html")
    [[ "$NAME" == snow ]] && EXCLUDES+=(--exclude "snow-update.log" --exclude "pass_snowfall_data.json" --exclude "meta.json")
    if [[ "$NAME" == hurricane ]]; then
        EXCLUDES+=(--exclude "polygons/live/*")
        if hurricane_seeded; then
            EXCLUDES+=(--exclude "latest.json.gz" --exclude "meta.json")
        else
            echo "No hurricane/latest.json.gz in the bucket yet: seeding it and hurricane/meta.json from the repo."
        fi
    fi
    aws s3 sync "$BUILD_DIR/$NAME" "s3://$S3_BUCKET/$NAME" \
        "${EXCLUDES[@]}" \
        --cache-control "public, max-age=3600" \
        "${DRY_RUN_ARG[@]}" "${AWS_ARGS[@]}" --region "$AWS_REGION"
done

# 4. Upload every HTML shell last with revalidation. This includes root
#    index.html, Name.html, and Name/index.html, so none can point at new assets
#    before those assets exist or keep stale metadata after publication.
echo "Uploading all HTML shells (no-cache)..."
aws s3 cp "$BUILD_DIR" "s3://$S3_BUCKET" --recursive \
    --exclude "*" \
    --include "*.html" \
    --cache-control "no-cache, must-revalidate" \
    --content-type "text/html" \
    "${DRY_RUN_ARG[@]}" "${AWS_ARGS[@]}" --region "$AWS_REGION"

# Case-insensitive build volumes expose these shells under lowercase data
# directory names, so publish their exact-case S3 keys explicitly.
for ROUTE in Hurricane Snow Tectonics Tides; do
    aws s3 cp "$BUILD_DIR/$ROUTE/index.html" "s3://$S3_BUCKET/$ROUTE/index.html" \
        --cache-control "no-cache, must-revalidate" \
        --content-type "text/html" \
        "${DRY_RUN_ARG[@]}" "${AWS_ARGS[@]}" --region "$AWS_REGION"
done

if $DRY_RUN; then
    echo
    echo "Dry run complete. No CloudFront invalidation was created."
    exit 0
fi

# 5. Invalidate the CloudFront cache (global service, no --region).
echo "Creating CloudFront invalidation..."
INVALIDATION_ID=$(aws cloudfront create-invalidation \
    --distribution-id "$CLOUDFRONT_DISTRIBUTION_ID" \
    --paths "/*" \
    --query 'Invalidation.Id' --output text \
    "${AWS_ARGS[@]}")

echo
echo "Deploy complete."
echo "  CloudFront invalidation: $INVALIDATION_ID (may take a few minutes to finish)"
