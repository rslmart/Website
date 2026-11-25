/*
 * Tides slice 1 data pipeline: NOAA CO-OPS current stations -> public/tides/.
 *
 * Fetches, once, offline:
 *   1. The MDAPI current-prediction station list
 *      (.../stations.json?type=currentpredictions). Only harmonic ("H")
 *      stations carry their own constituents; subordinate ("S") and "W"
 *      stations return an empty harcon list and are skipped.
 *   2. Per-station harmonic constituents (.../stations/{id}/harcon.json):
 *      a rotary ellipse per constituent (major/minor amplitude cm/s, GMT
 *      phases deg, axis azimuth) for one depth bin - the station's currbin,
 *      falling back to the highest published bin.
 *   3. Constituent speeds (deg/hr) from a water-level station's harcon
 *      (9414290), the MDAPI resource that publishes them. Coverage of every
 *      current constituent name is asserted; a missing name fails the run.
 *
 * Output (committed):
 *   public/tides/stations.json.gz  compact station records, id-sorted,
 *                                  gzip-mtime 0 for reproducible diffs
 *   public/tides/meta.json        fetch date, sources, counts, attribution
 *
 * Usage: node my-app/src/Tides/pipeline/fetch.mjs [--out DIR]
 * Node >= 18 (built-in fetch). No npm dependencies.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MDAPI = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi";
const DATAGETTER = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter";
const APP = "makoa.link-tides-slice1";
/** Water-level station whose harcon publishes constituent speeds (deg/hr). */
const SPEED_STATION = "9414290";
/** Probe date for the predictions bin (the bin CO-OPS predictions use is
 * date-independent; recorded in meta.binProbeDate). */
const BIN_PROBE_DATE = "20261125";

const outDir = (() => {
    const i = process.argv.indexOf("--out");
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../public/tides");
    return i === -1 ? root : path.resolve(process.argv[i + 1]);
})();

const log = (...a) => console.log("[fetch]", ...a);

async function getJson(url) {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
        try {
            const res = await fetch(url, { headers: { "User-Agent": APP } });
            if (res.status === 404) return null;
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await res.json();
        } catch (e) {
            if (attempt === 4) throw e;
            await new Promise((r) => setTimeout(r, 500 * attempt * attempt));
        }
    }
    return null;
}

/* The depth bin CO-OPS current predictions use (reported as Bin by the
 * datagetter) differs from the listing's currbin at some stations, and from
 * the highest published bin at others. Ask the predictions product once per
 * station; fall back to the highest published bin when it cannot answer.
 * Also returns the station's mean flood/ebb directions for display. */
async function predictionBin(stationId, bins) {
    const url =
        `${DATAGETTER}?product=currents_predictions&station=${stationId}` +
        `&begin_date=${BIN_PROBE_DATE}&end_date=${BIN_PROBE_DATE}&interval=60` +
        `&time_zone=gmt&units=english&format=json&application=${APP}`;
    const body = await getJson(url);
    const cp = body?.current_predictions?.cp;
    const first = cp?.[0];
    if (!first || !bins.includes(Number(first.Bin))) {
        return { bin: Math.max(...bins), floodDir: null, ebbDir: null, probed: false };
    }
    return {
        bin: Number(first.Bin),
        floodDir: first.meanFloodDir ?? null,
        ebbDir: first.meanEbbDir ?? null,
        probed: true,
    };
}

async function main() {
    const fetched = new Date().toISOString();

    log("station list");
    const listing = await getJson(`${MDAPI}/stations.json?type=currentpredictions`);
    const stations = {};
    for (const s of listing.stations) stations[s.id] = { ...stations[s.id], ...s }; // dedupe
    const byType = {};
    for (const s of Object.values(stations)) byType[s.type] = (byType[s.type] ?? 0) + 1;
    log("unique stations", Object.keys(stations).length, "by type", byType);

    log("constituent speeds from water-level harcon", SPEED_STATION);
    const wl = await getJson(`${MDAPI}/stations/${SPEED_STATION}/harcon.json`);
    const speeds = {};
    for (const c of wl.HarmonicConstituents) speeds[c.name] = c.speed;

    const records = [];
    let probed = 0;
    const harmonic = Object.values(stations).filter((s) => s.type === "H");
    log("fetching harcon + prediction bin for", harmonic.length, "harmonic stations");
    let done = 0;
    for (const s of harmonic) {
        const harcon = await getJson(`${MDAPI}/stations/${s.id}/harcon.json`);
        done += 1;
        if (done % 100 === 0) log(done, "/", harmonic.length);
        if (!harcon || !harcon.HarmonicConstituents?.length) continue;
        const rows = harcon.HarmonicConstituents;
        const bins = [...new Set(rows.map((r) => r.binNbr))];
        const probe = await predictionBin(s.id, bins);
        if (probe.probed) probed += 1;
        const bin = probe.bin;
        const binRows = rows.filter((r) => r.binNbr === bin);
        for (const r of binRows) {
            if (!(r.constituentName in speeds)) {
                throw new Error(`no published speed for constituent ${r.constituentName} (${s.id})`);
            }
        }
        const first = binRows[0];
        records.push({
            id: s.id,
            name: s.name,
            lat: Number(s.lat),
            lng: Number(s.lng),
            bin,
            binDepth: first.binDepth,
            azi: first.azi,
            meanMaj: first.majorMeanSpeed,
            meanMin: first.minorMeanSpeed,
            floodDir: probe.floodDir,
            ebbDir: probe.ebbDir,
            cons: binRows.map((r) => [
                r.constituentName,
                speeds[r.constituentName],
                r.majorAmplitude,
                r.majorPhaseGMT,
                r.minorAmplitude,
                r.minorPhaseGMT,
            ]),
        });
    }
    records.sort((a, b) => (a.id < b.id ? -1 : 1));
    log("stations with constituents:", records.length, "(prediction bin probed:", probed + ")");

    const missingSpeed = new Set();
    for (const r of records) for (const c of r.cons) if (!c[1]) missingSpeed.add(c[0]);
    if (missingSpeed.size) throw new Error(`missing speeds: ${[...missingSpeed]}`);

    const meta = {
        fetched,
        source: {
            stations: `${MDAPI}/stations.json?type=currentpredictions`,
            harcon: `${MDAPI}/stations/{id}/harcon.json`,
            speeds: `${MDAPI}/stations/${SPEED_STATION}/harcon.json`,
            predictionBin: `${DATAGETTER}?product=currents_predictions (bin probe ${BIN_PROBE_DATE})`,
            predictions: "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=currents_predictions",
        },
        attribution: "NOAA/NOS Center for Operational Oceanographic Products and Services (CO-OPS)",
        binProbeDate: BIN_PROBE_DATE,
        listingCount: Object.keys(stations).length,
        harmonicCount: records.length,
        units: { amplitude: "cm/s", phase: "degrees GMT", speed: "degrees/hour", azi: "degrees toward" },
    };

    await mkdir(outDir, { recursive: true });
    const payload = JSON.stringify({ meta, stations: records });
    await writeFile(path.join(outDir, "stations.json.gz"), gzipSync(Buffer.from(payload), { mtime: 0 }));
    await writeFile(path.join(outDir, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
    const mb = (n) => (n / 1048576).toFixed(2);
    log(`wrote stations.json.gz (${mb(gzipSync(Buffer.from(payload), { mtime: 0 }).length)} gz) and meta.json to ${outDir}`);
}

main().catch((e) => {
    console.error("[fetch] FAILED:", e);
    process.exit(1);
});
