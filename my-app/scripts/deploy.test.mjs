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
    const nonHtml = script.indexOf('aws s3 sync "$BUILD_DIR"', assets + 1);
    const html = script.indexOf('aws s3 sync "$BUILD_DIR"', nonHtml + 1);
    const invalidation = script.indexOf("aws cloudfront create-invalidation");
    assert.ok(assets >= 0 && nonHtml > assets && html > nonHtml && invalidation > html,
        "expected assets, non-HTML, all HTML, then invalidation");

    const assetBlock = commandBlock(assets);
    assert.ok(!assetBlock.includes("--delete"), "asset publication must retain previous generations");
    assert.match(assetBlock, /--cache-control "public, max-age=31536000, immutable"/);

    const nonHtmlBlock = commandBlock(nonHtml);
    assert.match(nonHtmlBlock, /--exclude "assets\/\*"/);
    assert.match(nonHtmlBlock, /--exclude "\*\.html"/);
    assert.match(nonHtmlBlock, /--cache-control "public, max-age=3600"/);

    const htmlBlock = commandBlock(html);
    assert.match(htmlBlock, /--exclude "\*"/);
    assert.match(htmlBlock, /--include "\*\.html"/);
    assert.match(htmlBlock, /--cache-control "no-cache, no-store, must-revalidate"/);
    assert.match(htmlBlock, /--content-type "text\/html"/);
    assert.ok(!htmlBlock.includes("max-age=3600"), "HTML must not receive the data cache policy");
    assert.ok(!script.includes('aws s3 cp "$BUILD_DIR/index.html"'), "root HTML must be in the all-shell upload");
});

test("old-asset cleanup is documented as separate, retention-checked, and separately approved", () => {
    const documentation = script.replace(/^# ?/gm, "");
    assert.match(documentation, /Old-asset cleanup is a separate maintenance operation/);
    assert.match(documentation, /needs its own approval/);
    assert.match(documentation, /live\s+and rollback HTML plus a complete previous generation/);
    assert.match(documentation, /This script never\s+performs that cleanup/);
    assert.ok(!script.includes("--delete"), "no deploy path may implicitly delete old objects");
});
