#!/usr/bin/env node
/* Read-only public HTTP checks for the deployed route shells and entry asset. */
import { pathToFileURL } from "node:url";
import { canonicalUrl, ROUTES } from "../src/siteMeta.js";

const DEFAULT_BASE_URL = "https://makoa.link";
const HOME = ROUTES[0];
const POPULATION_QUERY = "?smoke=population&from=post-deploy";

function decodeHtml(value = "") {
    return value.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (match, decimal, hex, named) => {
        if (decimal) return String.fromCodePoint(Number(decimal));
        if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
        return { amp: "&", apos: "'", gt: ">", lt: "<", quot: '"' }[named.toLowerCase()] ?? match;
    });
}

function attribute(tag, name) {
    const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    return decodeHtml(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function titleOf(html) {
    return decodeHtml(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? "");
}

function canonicalOf(html) {
    const tag = html.match(/<link\b[^>]*>/gi)?.find((candidate) =>
        attribute(candidate, "rel").split(/\s+/).includes("canonical"));
    return tag ? attribute(tag, "href") : "";
}

function descriptionOf(html) {
    const tag = html.match(/<meta\b[^>]*>/gi)?.find((candidate) =>
        attribute(candidate, "name").toLowerCase() === "description");
    return tag ? attribute(tag, "content") : "";
}

function entryOf(html) {
    const tag = html.match(/<script\b[^>]*>/gi)?.find((candidate) =>
        attribute(candidate, "type").toLowerCase() === "module" && attribute(candidate, "src"));
    return tag ? attribute(tag, "src") : "";
}

function normalizeBaseUrl(input) {
    const url = new URL(input);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new Error("Base URL must use http or https");
    }
    url.search = "";
    url.hash = "";
    url.pathname = url.pathname.replace(/\/+$/, "");
    return url.toString().replace(/\/$/, "");
}

async function request(fetchImpl, url) {
    const response = await fetchImpl(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
    });
    return {
        status: response.status,
        headers: response.headers,
        text: await response.text(),
        url: response.url || url,
    };
}

function result(name, url, problems) {
    return { name, url, ok: problems.length === 0, problems };
}

async function checkRoute(fetchImpl, baseUrl, route, trailingSlash, entryChecks) {
    const path = route.path === "/" ? "/" : `${route.path}${trailingSlash ? "/" : ""}`;
    const name = path;
    const url = `${baseUrl}${path}`;
    const problems = [];
    let response;
    try {
        response = await request(fetchImpl, url);
    } catch (error) {
        return result(name, url, [`request failed: ${error.message}`]);
    }

    if (response.status !== 200) problems.push(`status ${response.status}, expected 200`);
    const title = titleOf(response.text);
    const canonical = canonicalOf(response.text);
    const description = descriptionOf(response.text);
    if (title !== route.title) problems.push(`title ${JSON.stringify(title || "<missing>")}, expected ${JSON.stringify(route.title)}`);
    if (canonical !== canonicalUrl(route.path)) problems.push(`canonical ${JSON.stringify(canonical || "<missing>")}, expected ${JSON.stringify(canonicalUrl(route.path))}`);
    if (description !== route.description) problems.push("description is missing or not route-specific");
    if (route.path !== "/" && (title === HOME.title || canonical === canonicalUrl(HOME.path) || description === HOME.description)) {
        problems.push("contains Home metadata");
    }

    const entry = entryOf(response.text);
    if (!entry) {
        problems.push("module entry script is missing");
    } else {
        const entryUrl = new URL(entry, url).href;
        if (!entryChecks.has(entryUrl)) {
            entryChecks.set(entryUrl, request(fetchImpl, entryUrl).then(
                (asset) => asset.status === 200 ? null : `entry ${entryUrl} returned ${asset.status}, expected 200`,
                (error) => `entry ${entryUrl} request failed: ${error.message}`,
            ));
        }
        const entryProblem = await entryChecks.get(entryUrl);
        if (entryProblem) problems.push(entryProblem);
    }
    return result(name, url, problems);
}

async function checkPopulation(fetchImpl, baseUrl) {
    const url = `${baseUrl}/population${POPULATION_QUERY}`;
    const problems = [];
    try {
        const response = await request(fetchImpl, url);
        if (![301, 308].includes(response.status)) problems.push(`status ${response.status}, expected 301 or 308`);
        const location = response.headers.get("location");
        const expected = new URL(`${baseUrl}/Density${POPULATION_QUERY}`);
        const actual = location && new URL(location, url);
        const params = (target) => JSON.stringify([...target.searchParams].sort());
        if (!actual || actual.origin !== expected.origin || actual.pathname !== expected.pathname || params(actual) !== params(expected)) {
            problems.push(`location ${JSON.stringify(location || "<missing>")}, expected ${JSON.stringify(expected)}`);
        }
    } catch (error) {
        problems.push(`request failed: ${error.message}`);
    }
    return result("/population redirect", url, problems);
}

async function checkUnknown(fetchImpl, baseUrl) {
    const url = `${baseUrl}/__post-deploy-smoke-missing__`;
    const problems = [];
    try {
        const response = await request(fetchImpl, url);
        if (response.status !== 404) problems.push(`status ${response.status}, expected 404`);
    } catch (error) {
        problems.push(`request failed: ${error.message}`);
    }
    return result("unknown URL", url, problems);
}

async function checkSitemap(fetchImpl, baseUrl) {
    const url = `${baseUrl}/sitemap.xml`;
    const problems = [];
    try {
        const response = await request(fetchImpl, url);
        if (response.status !== 200) problems.push(`status ${response.status}, expected 200`);
        const locations = [...response.text.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((match) => decodeHtml(match[1]));
        for (const route of ROUTES) {
            if (!locations.includes(canonicalUrl(route.path))) problems.push(`missing ${canonicalUrl(route.path)}`);
        }
    } catch (error) {
        problems.push(`request failed: ${error.message}`);
    }
    return result("sitemap", url, problems);
}

async function checkRobots(fetchImpl, baseUrl) {
    const url = `${baseUrl}/robots.txt`;
    const problems = [];
    try {
        const response = await request(fetchImpl, url);
        if (response.status !== 200) problems.push(`status ${response.status}, expected 200`);
        if (!/^\s*Sitemap:\s*https:\/\/makoa\.link\/sitemap\.xml\s*$/im.test(response.text)) {
            problems.push("missing Sitemap: https://makoa.link/sitemap.xml");
        }
    } catch (error) {
        problems.push(`request failed: ${error.message}`);
    }
    return result("robots", url, problems);
}

export async function runSmoke({ baseUrl = DEFAULT_BASE_URL, fetchImpl = fetch } = {}) {
    const base = normalizeBaseUrl(baseUrl);
    const entryChecks = new Map();
    const routeChecks = ROUTES.flatMap((route) => {
        const paths = route.path === "/" ? [false] : [false, true];
        return paths.map((trailingSlash) => () => checkRoute(fetchImpl, base, route, trailingSlash, entryChecks));
    });
    const checks = [
        ...routeChecks,
        () => checkPopulation(fetchImpl, base),
        () => checkUnknown(fetchImpl, base),
        () => checkSitemap(fetchImpl, base),
        () => checkRobots(fetchImpl, base),
    ];
    return Promise.all(checks.map((check) => check()));
}

export function printResults(results, log = console.log) {
    for (const check of results) {
        log(`${check.ok ? "PASS" : "FAIL"} ${check.name}${check.ok ? "" : ` — ${check.problems.join("; ")}`}`);
    }
    const passed = results.filter((check) => check.ok).length;
    log(`${passed}/${results.length} post-deploy smoke checks passed`);
}

function parseArgs(args) {
    let baseUrl = DEFAULT_BASE_URL;
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === "--base-url") {
            if (!args[index + 1]) throw new Error("--base-url requires a URL");
            baseUrl = args[++index];
        } else if (arg.startsWith("--base-url=")) {
            baseUrl = arg.slice("--base-url=".length);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return { baseUrl };
}

export async function main(args = process.argv.slice(2)) {
    let options;
    try {
        options = parseArgs(args);
    } catch (error) {
        console.error(`${error.message}\nUsage: node scripts/post-deploy-smoke.mjs [--base-url https://makoa.link]`);
        return 2;
    }
    try {
        const results = await runSmoke(options);
        printResults(results);
        return results.every((check) => check.ok) ? 0 : 1;
    } catch (error) {
        console.error(`Smoke setup failed: ${error.message}`);
        return 2;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = await main();
}
