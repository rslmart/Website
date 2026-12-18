import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { canonicalUrl, ROUTES } from "../src/siteMeta.js";

const buildDir = new URL("../build/", import.meta.url);

function shell(path) {
    return readFileSync(new URL(path, buildDir), "utf8");
}

function entryOf(html) {
    const tag = html.match(/<script\b[^>]*>/gi)?.find((candidate) => /\btype="module"/.test(candidate));
    return tag?.match(/\bsrc="([^"]+)"/)?.[1] ?? "";
}

test("production build emits current, route-specific shells for every canonical URL variant", () => {
    assert.ok(existsSync(fileURLToPath(new URL("index.html", buildDir))),
        "build/index.html is missing; run npm run build before this build-level test");

    const root = shell("index.html");
    const currentEntry = entryOf(root);
    assert.match(currentEntry, /^\/assets\/index-[\w-]+\.js$/, "root must reference the current hashed entry");
    assert.ok(existsSync(fileURLToPath(new URL(currentEntry.slice(1), buildDir))), "current entry must exist in the build");
    assert.ok(root.includes(`<title>${ROUTES[0].title}</title>`));
    assert.ok(root.includes(`<link rel="canonical" href="${canonicalUrl("/")}" />`));

    const outputNames = readdirSync(buildDir);
    for (const route of ROUTES.filter(({ path }) => path !== "/")) {
        const name = route.path.slice(1);
        const directoryName = outputNames.includes(name) ? name : name.toLowerCase();
        assert.ok(outputNames.includes(directoryName), `${name} has an exact-case output directory entry`);
        for (const path of [`${name}.html`, `${directoryName}/index.html`]) {
            const html = shell(path);
            assert.ok(html.includes(`<title>${route.title}</title>`), `${path} has its own title`);
            assert.ok(html.includes(`<meta name="description" content="${route.description}" />`), `${path} has its own description`);
            assert.ok(html.includes(`<link rel="canonical" href="${canonicalUrl(route.path)}" />`), `${path} has its canonical URL`);
            assert.ok(!html.includes(`<title>${ROUTES[0].title}</title>`), `${path} does not contain Home metadata`);
            assert.equal(entryOf(html), currentEntry, `${path} references the current entry`);
        }
    }
});

test("route shells beside public data directories leave representative data files unchanged", () => {
    for (const path of ["hurricane/meta.json", "snow/meta.json", "tectonics/meta.json", "tides/meta.json"]) {
        assert.deepEqual(
            readFileSync(new URL(path, buildDir)),
            readFileSync(new URL(`../public/${path}`, import.meta.url)),
            `${path} is byte-identical to its public source`,
        );
    }
});
