/* Production-build /Tides checks at desktop and 390 px. Run against preview.
 * Example: node src/Tides/measure_browser.mjs --out /path/to/scratch/tides-browser
 */
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";

const args = Object.fromEntries(process.argv.slice(2).map((value, index, all) =>
    value.startsWith("--") ? [value.slice(2), all[index + 1]] : null).filter(Boolean));
const baseUrl = args["base-url"] ?? "http://127.0.0.1:4173";
const output = args.out ?? "/tmp/tides-browser";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
});
const results = [];
const expectedData = [
    "stations.json.gz", "m2-elevation.png", "s2-elevation.png", "n2-elevation.png",
    "k1-elevation.png", "o1-elevation.png", "p1-elevation.png", "ocean-mask.png",
];

async function run(width, height, mobile) {
    const context = await browser.newContext({
        viewport: { width, height }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile,
    });
    const page = await context.newPage();
    const errors = [];
    const responses = new Map();
    const pending = new Map();
    page.on("pageerror", error => errors.push(String(error)));
    page.on("console", message => {
        if (message.type() === "error") errors.push(message.text());
    });
    page.on("response", response => {
        const name = expectedData.find(asset => new URL(response.url()).pathname.endsWith(`/tides/${asset}`));
        if (!name) return;
        const completed = (async () => {
            const body = await response.body();
            const contentLength = Number(response.headers()["content-length"]);
            responses.set(name, {
                status: response.status(),
                bytes: Number.isFinite(contentLength) ? contentLength : body.length,
                decodedBytes: body.length,
            });
        })();
        pending.set(name, completed);
    });

    const started = Date.now();
    await page.goto(`${baseUrl}/Tides`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.querySelector(".tides-panel") && document.querySelector("canvas"));
    await Promise.all(expectedData.map(name => pending.has(name) ? null : page.waitForResponse(
        response => new URL(response.url()).pathname.endsWith(`/tides/${name}`), { timeout: 30000 },
    )));
    await Promise.all(pending.values());
    const canvas = page.locator(".tides-map canvas").first();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // Mark readiness before the forced GPU readback; screenshot time is
    // evidence-collection overhead, not user wait time.
    const firstInteractivePaintMs = Date.now() - started;
    await canvas.screenshot({ path: path.join(output, `surface-${width}.png`) });

    await page.getByLabel("Time (UTC)").fill("2026-06-15T06:00");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    const pausedTime = await page.getByLabel("Time (UTC)").inputValue();
    const pausedA = await canvas.screenshot();
    await page.waitForTimeout(250);
    const pausedB = await canvas.screenshot();
    if (!pausedA.equals(pausedB)) throw new Error(`Paused surface changed at ${width}px`);
    if (await page.getByLabel("Time (UTC)").inputValue() !== pausedTime) {
        throw new Error(`Paused UTC control changed at ${width}px`);
    }

    const surfaceOn = await canvas.screenshot();
    await page.getByLabel("Global tide-height surface").uncheck();
    await page.waitForFunction(() => document.querySelector(".tides-map")?.dataset.surfaceVisible === "false");
    const surfaceOff = await canvas.screenshot();
    if (surfaceOn.equals(surfaceOff)) throw new Error(`Surface toggle did not change pixels at ${width}px`);
    await page.getByLabel("Global tide-height surface").check();
    await page.getByLabel(/Vertical exaggeration/).focus();
    await page.keyboard.press("ArrowRight");
    if (await page.locator(".tides-map").getAttribute("data-vertical-exaggeration") !== "2250") {
        throw new Error(`Exaggeration control failed at ${width}px`);
    }

    let datelineWorldCopyChangedPixels = null;
    if (!mobile) {
        const bounds = await canvas.boundingBox();
        if (!bounds) throw new Error("Canvas has no bounds for the antimeridian check");
        for (let drag = 0; drag < 2; drag += 1) {
            const x = bounds.x + bounds.width * 0.85;
            const y = bounds.y + bounds.height * 0.6;
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x - bounds.width * 0.75, y, { steps: 15 });
            await page.mouse.up();
        }
        await page.waitForTimeout(400);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const clip = {
            x: bounds.x + bounds.width * 0.75,
            y: bounds.y + bounds.height * 0.25,
            width: bounds.width * 0.25,
            height: bounds.height * 0.5,
        };
        const covered = await page.screenshot({ clip, path: path.join(output, `dateline-${width}.png`) });
        await page.getByLabel("Global tide-height surface").uncheck();
        await page.waitForFunction(() => document.querySelector(".tides-map")?.dataset.surfaceVisible === "false");
        const uncovered = await page.screenshot({ clip });
        if (covered.equals(uncovered)) throw new Error("Surface is missing beyond the antimeridian");
        await page.getByLabel("Global tide-height surface").check();
        datelineWorldCopyChangedPixels = true;
    }

    const controls = [
        page.getByLabel("Time (UTC)"),
        page.getByLabel("Global tide-height surface"),
        page.getByLabel(/Vertical exaggeration/),
        page.getByLabel("Tide height legend in meters"),
        page.getByText(/The FES2022 Tide product was funded by CNES/),
        page.getByRole("link", { name: /DOI 10\.24400\/527896\/A01-2024\.004/ }),
    ];
    for (const control of controls) {
        await control.scrollIntoViewIfNeeded();
        if (!await control.isVisible()) throw new Error(`Control not visible at ${width}px`);
    }
    await page.screenshot({ path: path.join(output, `attribution-${width}.png`), fullPage: true });
    const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    if (horizontalOverflow) throw new Error(`Horizontal overflow at ${width}px`);
    if (errors.length) throw new Error(`Browser errors at ${width}px: ${errors.join(" | ")}`);
    if (expectedData.some(name => responses.get(name)?.status !== 200)) {
        throw new Error(`Data response missing at ${width}px: ${JSON.stringify([...responses])}`);
    }
    const coldLoadDataBytes = [...responses.values()].reduce((sum, response) => sum + response.bytes, 0);
    if (coldLoadDataBytes > 15_000_000) throw new Error(`Cold data budget failed: ${coldLoadDataBytes}`);
    if (firstInteractivePaintMs > 5000) throw new Error(`First interactive paint budget failed: ${firstInteractivePaintMs}ms`);
    const paints = await page.evaluate(() => performance.getEntriesByType("paint").map(entry => ({ name: entry.name, startTime: entry.startTime })));
    const record = {
        width, height, mobile, firstInteractivePaintMs, coldLoadDataBytes, paints,
        data: Object.fromEntries(responses), pausedDeterministic: true,
        surfaceToggleChangedPixels: true, datelineWorldCopyChangedPixels,
        controlsLegendAttributionVisible: true,
        horizontalOverflow, errors,
    };
    results.push(record);
    console.log(JSON.stringify({ width, firstInteractivePaintMs, coldLoadDataBytes, errors: errors.length }));
    await context.close();
}

try {
    await run(1440, 900, false);
    await run(390, 844, true);
    await writeFile(path.join(output, "metrics.json"), `${JSON.stringify({
        baseUrl, browser: browser.version(), platform: `${os.platform()} ${os.release()}`,
        cpu: os.cpus()[0]?.model, memoryGiB: Math.round(os.totalmem() / 1024 ** 3), results,
    }, null, 2)}\n`);
} finally {
    await browser.close();
}
