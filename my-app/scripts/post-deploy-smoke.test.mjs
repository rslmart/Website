import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { canonicalUrl, ROUTES, siteMetaBlock } from "../src/siteMeta.js";

const scriptPath = fileURLToPath(new URL("./post-deploy-smoke.mjs", import.meta.url));
const appDir = fileURLToPath(new URL("../", import.meta.url));

function fixtureHtml(route, entry = "/assets/index-current.js") {
    return `<!doctype html><html><head>${siteMetaBlock(route)}<script type="module" src="${entry}"></script></head><body></body></html>`;
}

async function fixtureServer(t, { staleHurricaneSlash = false, populationLocation } = {}) {
    const shells = new Map();
    for (const route of ROUTES) {
        if (route.path === "/") {
            shells.set("/", fixtureHtml(route));
        } else {
            shells.set(route.path, fixtureHtml(route));
            shells.set(`${route.path}/`, fixtureHtml(route));
        }
    }
    if (staleHurricaneSlash) {
        shells.set("/Hurricane/", fixtureHtml(ROUTES[0], "/assets/index-stale.js"));
    }
    const sitemap = `<?xml version="1.0"?><urlset>${ROUTES.map((route) => `<url><loc>${canonicalUrl(route.path)}</loc></url>`).join("")}</urlset>`;
    const server = createServer((request, response) => {
        const url = new URL(request.url, "http://fixture.local");
        if (url.pathname === "/population") {
            const location = populationLocation ?? `/Density?${new URLSearchParams([...url.searchParams].reverse())}`;
            response.writeHead(308, { Location: location });
            response.end();
        } else if (url.pathname === "/assets/index-current.js") {
            response.writeHead(200, { "Content-Type": "text/javascript" });
            response.end("export {};\n");
        } else if (url.pathname === "/sitemap.xml") {
            response.writeHead(200, { "Content-Type": "application/xml" });
            response.end(sitemap);
        } else if (url.pathname === "/robots.txt") {
            response.writeHead(200, { "Content-Type": "text/plain" });
            response.end("User-agent: *\nDisallow:\n\nSitemap: https://makoa.link/sitemap.xml\n");
        } else if (shells.has(url.pathname)) {
            response.writeHead(200, { "Content-Type": "text/html" });
            response.end(shells.get(url.pathname));
        } else {
            response.writeHead(404, { "Content-Type": "text/html" });
            response.end(fixtureHtml(ROUTES[0], "/assets/index-stale.js"));
        }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        server.close();
        await once(server, "close");
    });
    const { port } = server.address();
    return `http://127.0.0.1:${port}`;
}

function runCli(baseUrl) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--no-warnings", scriptPath, "--base-url", baseUrl], {
            cwd: appDir,
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
        child.stdout.on("data", (chunk) => { stdout += chunk; });
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.on("error", reject);
        child.on("close", (code, signal) => {
            clearTimeout(timer);
            if (signal) reject(new Error(`smoke CLI terminated by ${signal}`));
            else resolve({ code, stdout, stderr });
        });
    });
}

test("smoke CLI passes routes, reordered relative redirect, 404, sitemap and robots against local fixtures", async (t) => {
    const baseUrl = await fixtureServer(t);
    const { code, stdout, stderr } = await runCli(baseUrl);
    assert.equal(code, 0, stdout + stderr);
    assert.equal(stderr, "");
    assert.match(stdout, /^PASS \/$/m);
    assert.match(stdout, /^PASS \/Tides\/$/m);
    assert.match(stdout, /^PASS \/population redirect$/m);
    assert.match(stdout, /19\/19 post-deploy smoke checks passed/);
});

test("smoke CLI exits nonzero with a concise route failure for stale HTML and a missing entry", async (t) => {
    const baseUrl = await fixtureServer(t, { staleHurricaneSlash: true });
    const { code, stdout, stderr } = await runCli(baseUrl);
    assert.equal(code, 1, stdout + stderr);
    assert.equal(stderr, "");
    assert.match(stdout, /^FAIL \/Hurricane\/ — .*title .*expected.*entry .*index-stale\.js returned 404/m);
    assert.match(stdout, /^PASS \/Hurricane$/m);
    assert.match(stdout, /18\/19 post-deploy smoke checks passed/);
});

test("smoke CLI rejects a population redirect with a dropped query parameter", async (t) => {
    const baseUrl = await fixtureServer(t, { populationLocation: "/Density?smoke=population" });
    const { code, stdout, stderr } = await runCli(baseUrl);
    assert.equal(code, 1, stdout + stderr);
    assert.equal(stderr, "");
    assert.match(stdout, /^FAIL \/population redirect — .*location/m);
    assert.match(stdout, /18\/19 post-deploy smoke checks passed/);
});
