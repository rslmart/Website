/*
 * Offline check of the derived Tides data (no network).
 *
 * Validates public/tides/stations.json.gz against the schema the page
 * relies on: fetch date present, id-sorted records, per-station constituents
 * with published speeds that the Doodson argument reproduces, azimuths and
 * bin means present, and the three NOAA validation stations included.
 * Also guards total payload size for the cold page load.
 *
 * Usage: node my-app/src/Tides/pipeline/check.mjs
 * Exit 1 on any failure. Part of the slice-1 evidence; run after fetch.mjs.
 */

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { astro, doodsonSpeed } from "../harmonics.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GZ = path.resolve(HERE, "../../../public/tides/stations.json.gz");
const META = path.resolve(HERE, "../../../public/tides/meta.json");

const VALIDATION_STATIONS = new Set(["n03020", "SFB1201", "g09010"]);
const MAX_GZ_BYTES = 8 * 1024 * 1024;

const failures = [];
const fail = (msg) => failures.push(msg);

const gz = statSync(GZ);
if (gz.size > MAX_GZ_BYTES) fail(`stations.json.gz is ${gz.size} bytes (> ${MAX_GZ_BYTES})`);

const data = JSON.parse(gunzipSync(readFileSync(GZ)));
const meta = JSON.parse(readFileSync(META, "utf8"));

if (!/^\d{4}-\d{2}-\d{2}T/.test(data.meta.fetched ?? "")) fail("data file has no fetch date");
if (data.meta.fetched !== meta.fetched) fail("meta.json and stations.json.gz disagree on fetch date");
if (!data.meta.attribution?.includes("CO-OPS")) fail("attribution missing from data meta");
if (data.stations.length < 500) fail(`only ${data.stations.length} stations derived`);

const sampleA = astro(Date.now());
let sorted = true;
const seenIds = new Set();
for (const s of data.stations) {
    if (seenIds.has(s.id)) fail(`duplicate station ${s.id}`);
    seenIds.add(s.id);
    const prev = s;
    void prev;
    if (typeof s.lat !== "number" || typeof s.lng !== "number") fail(`${s.id}: bad coordinates`);
    if (typeof s.azi !== "number") fail(`${s.id}: no azimuth`);
    if (typeof s.meanMaj !== "number" || typeof s.meanMin !== "number") fail(`${s.id}: no bin mean`);
    if (!Array.isArray(s.cons) || s.cons.length === 0) fail(`${s.id}: no constituents`);
    for (const [name, speed, aMaj, gMaj, aMin, gMin] of s.cons) {
        if (typeof speed !== "number" || speed <= 0) fail(`${s.id}/${name}: bad published speed`);
        const implied = doodsonSpeed(name, sampleA);
        /* Documented convention quirks where the integer Doodson rate only
         * approximates CO-OPS' published speed. */
        const QUIRK = { M1: 0.005, T2: 0.005, R2: 0.005 };
        const tol = QUIRK[name] ?? 1e-4;
        if (implied === undefined) fail(`${s.id}/${name}: unknown constituent name`);
        else if (Math.abs(implied - speed) > tol) fail(`${s.id}/${name}: speed ${speed} vs Doodson ${implied.toFixed(6)}`);
        for (const [label, v] of [["A_maj", aMaj], ["g_maj", gMaj], ["A_min", aMin], ["g_min", gMin]]) {
            if (typeof v !== "number" || Number.isNaN(v)) fail(`${s.id}/${name}: bad ${label}`);
        }
    }
}
for (let i = 1; i < data.stations.length; i += 1) {
    if (data.stations[i - 1].id > data.stations[i].id) {
        sorted = false;
        fail(`stations not id-sorted at index ${i}`);
        break;
    }
}
void sorted;
for (const id of VALIDATION_STATIONS) {
    if (!seenIds.has(id)) fail(`validation station ${id} missing`);
}

const mb = (gz.size / 1048576).toFixed(2);
if (failures.length) {
    console.error("[check] FAILED");
    for (const f of failures) console.error("  " + f);
    process.exit(1);
}
console.log(`[check] OK: ${data.stations.length} stations, ${mb} MB gzipped, fetched ${data.meta.fetched.slice(0, 10)}`);
