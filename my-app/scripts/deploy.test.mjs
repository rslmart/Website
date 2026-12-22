import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const script = readFileSync(new URL("../deploy.sh", import.meta.url), "utf8");

function commandBlock(start) {
    const end = script.indexOf("\n\n", start);
    return script.slice(start, end === -1 ? undefined : end);
}

test("normal publication retains old assets and uploads every HTML shell last with revalidation", () => {
    const assets = script.indexOf('aws s3 sync "$BUILD_DIR/assets"');
    const nonHtml = script.indexOf('aws s3 cp "$BUILD_DIR"', assets + 1);
    const html = script.indexOf('aws s3 cp "$BUILD_DIR"', nonHtml + 1);
    const invalidation = script.indexOf("aws cloudfront create-invalidation");
    assert.ok(assets >= 0 && nonHtml > assets && html > nonHtml && invalidation > html,
        "expected assets, non-HTML, all HTML, then invalidation");

    const restore = script.indexOf('cp -Rp public/. "$BUILD_DIR"/');
    assert.ok(restore > script.indexOf("npm run build") && restore < assets,
        "public timestamps are restored so unchanged data is not re-uploaded");

    const assetBlock = commandBlock(assets);
    assert.ok(!assetBlock.includes("--delete"), "asset publication must retain previous generations");
    assert.match(assetBlock, /--cache-control "public, max-age=31536000, immutable"/);

    const nonHtmlBlock = commandBlock(nonHtml);
    assert.match(nonHtmlBlock, /--exclude "\*\/\*"/);
    assert.match(nonHtmlBlock, /EXCLUDES=\(--exclude "\*\.html"\)/);
    assert.match(nonHtmlBlock, /"\$NAME" == snow .*"pass_snowfall_data\.json".*"meta\.json"/);
    assert.ok(!/s3 sync "\$BUILD_DIR" /.test(script), "syncing the bucket root lists every satellite image");
    assert.match(nonHtmlBlock, /--cache-control "public, max-age=3600"/);

    const htmlBlock = commandBlock(html);
    assert.match(htmlBlock, /--exclude "\*"/);
    assert.match(htmlBlock, /--include "\*\.html"/);
    assert.match(htmlBlock, /--cache-control "no-cache, must-revalidate"/);
    assert.match(htmlBlock, /--content-type "text\/html"/);
    assert.ok(!htmlBlock.includes("max-age=3600"), "HTML must not receive the data cache policy");
    assert.ok(!script.includes('aws s3 cp "$BUILD_DIR/index.html"'), "root HTML must be in the all-shell upload");
});

test("colliding route shells use exact-case S3 keys after the HTML sync", () => {
    const html = script.indexOf('--include "*.html"');
    const loop = script.indexOf("for ROUTE in Hurricane Snow Tectonics Tides; do");
    const copy = script.indexOf('aws s3 cp "$BUILD_DIR/$ROUTE/index.html" "s3://$S3_BUCKET/$ROUTE/index.html"', loop);
    const invalidation = script.indexOf("aws cloudfront create-invalidation");
    assert.ok(loop > html && copy > loop && invalidation > copy, "exact-case copies run after HTML and before invalidation");
    const routes = script.match(/for ROUTE in ([^;]+); do/)[1].split(" ");
    const destination = script.slice(copy, script.indexOf("\n", copy)).match(/"(s3:\/\/[^"]+)"/)[1];
    assert.deepEqual(routes.map((route) => destination.replace("$ROUTE", route)),
        ["s3://$S3_BUCKET/Hurricane/index.html", "s3://$S3_BUCKET/Snow/index.html", "s3://$S3_BUCKET/Tectonics/index.html", "s3://$S3_BUCKET/Tides/index.html"]);
    assert.match(commandBlock(copy), /--cache-control "no-cache, must-revalidate"/);
    assert.match(commandBlock(copy), /--content-type "text\/html"/);
});

test("old-asset cleanup is documented as separate, retention-checked, and separately approved", () => {
    const documentation = script.replace(/^# ?/gm, "");
    assert.match(documentation, /Old-asset cleanup is a separate maintenance operation/);
    assert.match(documentation, /needs its own approval/);
    assert.match(documentation, /live\s+and rollback HTML plus a complete previous generation/);
    assert.match(documentation, /This script never\s+performs that cleanup/);
    assert.ok(!script.includes("--delete"), "no deploy path may implicitly delete old objects");
});
