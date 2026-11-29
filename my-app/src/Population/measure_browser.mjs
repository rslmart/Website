/* Measured headless-browser checks for the production /Density page.

Run against a local dev or preview server. No Mapbox token is required: the
population layer and its interactions run over the local dark background.
*/
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";

const args = Object.fromEntries(process.argv.slice(2).map((value, index, all) =>
    value.startsWith("--") ? [value.slice(2), all[index + 1]] : null).filter(Boolean));
const baseUrl = args["base-url"] ?? "http://127.0.0.1:5173";
const output = args.out ?? "/tmp/population-browser";
const repeats = Number(args.repeats ?? 3);
await mkdir(output, { recursive: true });

const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
});
const results = [];

function populationPath(url) {
    const pathname = new URL(url, baseUrl).pathname;
    const marker = "/population/";
    return pathname.includes(marker) ? pathname.slice(pathname.indexOf(marker) + marker.length) : null;
}

async function run(width, height, mobile, sample) {
    const context = await browser.newContext({
        viewport: { width, height }, deviceScaleFactor: 1,
        hasTouch: mobile, isMobile: mobile,
    });
    const page = await context.newPage();
    const responses = new Map();
    const requests = [];
    const errors = [];
    page.on("request", request => {
        const asset = populationPath(request.url());
        if (asset) requests.push({ asset, url: request.url() });
    });
    page.on("requestfinished", async request => {
        const asset = populationPath(request.url());
        if (!asset) return;
        try {
            const response = await request.response();
            const body = await response.body();
            const headers = await response.allHeaders();
            const encodedBytes = Number(headers["content-length"]);
            responses.set(asset, {
                bytes: Number.isFinite(encodedBytes) ? encodedBytes : body.length,
                decodedBytes: body.length, status: response.status(),
            });
        } catch { /* An aborted stale viewport is not a settled asset. */ }
    });
    page.on("pageerror", error => errors.push(String(error)));
    page.on("console", message => {
        if (message.type() !== "error") return;
        const asset = populationPath(message.location().url ?? "");
        if (asset?.endsWith(".bin.gz") && message.text().includes("404")) return;
        errors.push(message.text());
    });

    const readout = page.locator(".population-readout");
    const ready = async size => {
        await page.waitForFunction(expected => {
            const element = document.querySelector(".population-readout");
            return element?.dataset.displayedSize === String(expected)
                && Number(element?.dataset.cellCount) > 0
                && element?.dataset.loadedSequence === element?.dataset.loadSequence;
        }, size, { timeout: 30_000 });
    };
    const pick = async (x, y) => {
        if (mobile) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
    };
    const currentAssets = async () => {
        await page.waitForTimeout(100);
        const state = await readout.evaluate(element => ({ ...element.dataset }));
        const size = Number(state.displayedSize);
        const keys = state.requestKeys ? state.requestKeys.split(",") : [];
        const assets = keys.map(key => size === 200 ? "overview-200km.json.gz" : `${size}km/${key}.bin.gz`);
        return {
            size, cells: Number(state.cellCount), requests: keys.length,
            bytes: assets.reduce((sum, asset) => sum + (responses.get(asset)?.bytes ?? 0), 0),
            assets: assets.map(asset => ({ asset, ...responses.get(asset) })),
        };
    };

    const started = Date.now();
    await page.goto(`${baseUrl}/Density`, { waitUntil: "domcontentloaded" });
    await ready(200);
    const coldToOverviewMs = Date.now() - started;
    const overview = await currentAssets();
    await page.screenshot({ path: path.join(output, `overview-${width}-${sample}.png`), fullPage: true });

    const rectangle = await page.locator(".population-map").boundingBox();
    const center = { x: rectangle.x + rectangle.width / 2, y: rectangle.y + rectangle.height / 2 };
    await page.mouse.move(center.x, center.y);
    const zoomStarted = Date.now();
    for (let attempt = 0; attempt < 10; attempt += 1) {
        if (await readout.getAttribute("data-displayed-size") === "5") break;
        await page.mouse.wheel(0, -420);
        await page.waitForTimeout(550);
    }
    await ready(5);
    await page.mouse.click(center.x, center.y);
    await page.waitForFunction(() => document.querySelector(".population-readout")?.dataset.selectedId);
    const zoomToPickMs = Date.now() - zoomStarted;
    const zoom = await currentAssets();

    // Measure a real pan followed by a pick once that viewport's data is ready.
    const panStarted = Date.now();
    const panDistance = mobile ? 30 : 50;
    const startX = center.x - panDistance * 0.35;
    const endX = center.x + panDistance * 0.65;
    if (mobile) {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y: center.y }] });
        for (let step = 1; step <= 4; step += 1) {
            await cdp.send("Input.dispatchTouchEvent", {
                type: "touchMove", touchPoints: [{ x: startX + (endX - startX) * step / 4, y: center.y }],
            });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
        await page.mouse.move(startX, center.y);
        await page.mouse.down();
        await page.mouse.move(endX, center.y, { steps: 4 });
        await page.mouse.up();
    }
    await page.waitForFunction(() => document.querySelector(".population-readout")?.dataset.selectedId === "",
        null, { timeout: 5000 });
    await ready(5);
    await pick(center.x, center.y);
    await page.waitForFunction(() => document.querySelector(".population-readout")?.dataset.selectedId);
    const panToPickMs = Date.now() - panStarted;
    const pan = await currentAssets();
    await page.screenshot({ path: path.join(output, `detail-${width}-${sample}.png`), fullPage: true });

    // At the current detailed zoom every requested width can display natively.
    const slider = page.getByRole("slider", { name: "Equal-area grid width" });
    await slider.focus();
    await page.keyboard.press("Home");
    for (let attempt = 0; attempt < 10 && await readout.getAttribute("data-displayed-size") !== "1"; attempt += 1) {
        await page.mouse.wheel(0, -420);
        await page.waitForTimeout(550);
    }
    await ready(1);
    const levels = {};
    const sizes = [1, 2, 5, 10, 20, 50, 100];
    for (let index = 0; index < sizes.length; index += 1) {
        await slider.focus();
        await page.keyboard.press("Home");
        for (let step = 0; step < index; step += 1) await page.keyboard.press("ArrowRight");
        await ready(sizes[index]);
        levels[sizes[index]] = await currentAssets();
        if (levels[sizes[index]].requests > 8 || levels[sizes[index]].bytes > 1024 * 1024) {
            throw new Error(`Detail budget failed at ${sizes[index]} km: ${JSON.stringify(levels[sizes[index]])}`);
        }
    }
    if (panToPickMs > 250) throw new Error(`Pan-to-pick budget failed: ${panToPickMs} ms at ${width}px`);
    if (overview.bytes > 500 * 1024) throw new Error(`Overview budget failed: ${overview.bytes} bytes`);
    if (errors.length) throw new Error(`Browser errors: ${errors.join(" | ")}`);
    const uniqueFineAssets = [...responses.keys()].filter(asset => asset !== "overview-200km.json.gz");
    const record = {
        width, height, mobile, sample, coldToOverviewMs, zoomToPickMs, panToPickMs,
        overview, zoom, pan, levels, uniqueFineRequests: uniqueFineAssets.length,
        uniqueFineBytes: uniqueFineAssets.reduce((sum, asset) => sum + responses.get(asset).bytes, 0),
        populationRequestEvents: requests.length, errors,
    };
    results.push(record);
    console.log(JSON.stringify({ width, sample, coldToOverviewMs, zoomToPickMs, panToPickMs,
        overviewBytes: overview.bytes, zoomRequests: zoom.requests, zoomBytes: zoom.bytes }));
    await context.close();
}

try {
    for (let sample = 1; sample <= repeats; sample += 1) {
        await run(1440, 900, false, sample);
        await run(390, 844, true, sample);
    }
    const report = {
        baseUrl, browser: browser.version(), platform: `${os.platform()} ${os.release()}`,
        cpu: os.cpus()[0]?.model, memoryGiB: Math.round(os.totalmem() / 1024 ** 3), results,
    };
    await writeFile(path.join(output, "browser-metrics.json"), `${JSON.stringify(report, null, 2)}\n`);
} finally {
    await browser.close();
}
