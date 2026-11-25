/*
 * Tides slice 1 NOAA validation: the page's harmonic sum versus NOAA's own
 * current predictions, at the three named validation stations (one semidiurnal,
 * one mixed semidiurnal, one diurnal regime).
 *
 * For each station the script fetches one full day of 6-minute NOAA predicted
 * currents (datagetter product=currents_predictions), which reports the signed
 * along-major-axis velocity (knots, flood/ebb by sign) and the station's mean
 * flood/ebb directions, plus the prediction bin. It then picks five comparison
 * times: maximum flood, maximum ebb, both slacks, and a mid-range sample, and
 * computes the page's prediction from the committed derived constituents with
 * the same harmonics module the page uses (src/Tides/harmonics.mjs).
 *
 * Acceptance (goal website-prop-tidal-currents-map, time model):
 *   speed     within max(0.1 kn, 15%) of NOAA's predicted speed
 *   direction within 10 degrees of the predicted flood/ebb direction
 *
 * Modes:
 *   node validate.mjs            fetch predictions, (re)write the fixture, print table
 *   node validate.mjs --check    recompute from the committed fixture and assert
 *                                tolerances (exit 1 on any failure); no network
 *
 * The fixture my-app/src/Tides/testdata/noaa-validation.json is committed so
 * the vitest suite can re-assert the tolerances offline (noaaValidation.test).
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { prepareFrame, predictStation, CMPS_TO_KN, DEG } from "../harmonics.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_GZ = path.resolve(HERE, "../../../public/tides/stations.json.gz");
const FIXTURE = path.resolve(HERE, "../testdata/noaa-validation.json");
const APP = "makoa.link-tides-slice1";
/** One semidiurnal, one mixed-semidiurnal, one diurnal regime (goal time model). */
const NAMED = [
    { id: "n03020", name: "The Narrows", regime: "semidiurnal" },
    { id: "SFB1201", name: "San Francisco Bay Entrance (Outside)", regime: "mixed semidiurnal" },
    { id: "g09010", name: "Galveston Channel, west end", regime: "diurnal" },
];
/** Validation day: any recent day works; the harmonic model has no epoch. */
const VALIDATION_DATE = "20261125";
const SPEED_TOL_KN = 0.1;
const SPEED_TOL_FRAC = 0.15;
const DIRECTION_TOL_DEG = 10;

const log = (...a) => console.log("[validate]", ...a);

function loadStations() {
    const data = JSON.parse(gunzipSync(readFileSync(DATA_GZ)));
    const byId = new Map(data.stations.map((s) => [s.id, s]));
    return { meta: data.meta, byId };
}

async function fetchPredictions(stationId, date) {
    const url =
        `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=currents_predictions` +
        `&station=${stationId}&begin_date=${date}&end_date=${date}&interval=6` +
        `&time_zone=gmt&units=english&format=json&application=${APP}`;
    const res = await fetch(url, { headers: { "User-Agent": APP } });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    return body.current_predictions.cp;
}

/** Five comparison times: max flood, max ebb, both slacks, one mid sample. */
function pickTimes(cp) {
    let flood = cp[0], ebb = cp[0];
    for (const p of cp) {
        if (p.Velocity_Major > flood.Velocity_Major) flood = p;
        if (p.Velocity_Major < ebb.Velocity_Major) ebb = p;
    }
    const slacks = [...cp].sort((a, b) => Math.abs(a.Velocity_Major) - Math.abs(b.Velocity_Major));
    const mid = cp[Math.round(cp.length / 2)];
    const chosen = [
        { label: "max flood", p: flood },
        { label: "max ebb", p: ebb },
        { label: "slack 1", p: slacks[0] },
        { label: "slack 2", p: slacks[Math.floor(slacks.length / 6)] },
        { label: "mid-day", p: mid },
    ];
    // dedupe by timestamp while keeping order
    const seen = new Set();
    return chosen.filter((c) => (seen.has(c.p.Time) ? false : seen.add(c.p.Time)));
}

function computeCases(station, cases) {
    const frame = {};
    return cases.map(({ label, p }) => {
        const ms = Date.parse(p.Time + "Z");
        Object.assign(frame, prepareFrame(ms));
        const r = predictStation(station, frame);
        const predictedSpeed = Math.abs(p.Velocity_Major);
        const predictedDirection = p.Velocity_Major >= 0 ? p.meanFloodDir : p.meanEbbDir;
        const majorSpeedKn = Math.abs(r.maj) * CMPS_TO_KN;
        return {
            label,
            time: p.Time + "Z",
            predicted: { speedKn: predictedSpeed, direction: predictedDirection, velocityMajor: p.Velocity_Major },
            computed: {
                speedKn: r.speedKn,
                majorSpeedKn,
                velocityMajorKn: r.maj * CMPS_TO_KN,
                direction: r.direction,
            },
            /* NOAA's published speed is the along-major-axis component; the
             * page's vector speed additionally carries the minor-axis rotary
             * flow. Speed is compared along-axis; the direction of a current
             * is only asserted when NOAA's own speed is meaningful. */
            speedError: majorSpeedKn - predictedSpeed,
            directionError: ((r.direction - predictedDirection + 540) % 360) - 180,
            directionAssertable: predictedSpeed >= 0.2,
        };
    });
}

function tolerance(predSpeed) {
    return Math.max(SPEED_TOL_KN, SPEED_TOL_FRAC * predSpeed);
}

function checkRecord(rec) {
    const failures = [];
    for (const c of rec.cases) {
        if (Math.abs(c.speedError) > tolerance(c.predicted.speedKn)) {
            failures.push(`${rec.id} ${c.label}: speed error ${c.speedError.toFixed(3)} kn > tol ${tolerance(c.predicted.speedKn).toFixed(3)} kn`);
        }
        if (c.directionAssertable && Math.abs(c.directionError) > DIRECTION_TOL_DEG) {
            failures.push(`${rec.id} ${c.label}: direction error ${c.directionError.toFixed(1)} deg > ${DIRECTION_TOL_DEG} deg`);
        }
    }
    return failures;
}

async function buildFixture() {
    const { meta, byId } = loadStations();
    const out = { fetched: new Date().toISOString(), validationDate: VALIDATION_DATE, tolerances: { speedTolKn: SPEED_TOL_KN, speedTolFrac: SPEED_TOL_FRAC, directionTolDeg: DIRECTION_TOL_DEG }, dataFetched: meta.fetched, stations: [] };
    for (const named of NAMED) {
        const station = byId.get(named.id);
        if (!station) throw new Error(`${named.id} (${named.name}) missing from derived data`);
        const cp = await fetchPredictions(named.id, VALIDATION_DATE);
        const predBin = Number(cp[0].Bin);
        const cases = computeCases(station, pickTimes(cp));
        log(named.id, "bin", station.bin, "prediction bin", predBin);
        out.stations.push({
            ...named, bin: station.bin, predictionBin: predBin,
            meanFloodDir: cp[0].meanFloodDir, meanEbbDir: cp[0].meanEbbDir,
            cases,
        });
    }
    mkdirSync(path.dirname(FIXTURE), { recursive: true });
    writeFileSync(FIXTURE, JSON.stringify(out, null, 2) + "\n");
    log("wrote", FIXTURE);
    return out;
}

function checkFixture() {
    const { meta, byId } = loadStations();
    const fixture = JSON.parse(readFileSync(FIXTURE));
    let failures = [];
    for (const rec of fixture.stations) {
        const station = byId.get(rec.id);
        if (!station) throw new Error(`${rec.id} missing from derived data`);
        /* Recompute from the committed constituents at the fixture's times. */
        const cases = computeCases(station, rec.cases.map((c) => ({
            label: c.label,
            p: {
                Time: c.time.slice(0, 16),
                Velocity_Major: c.predicted.velocityMajor,
                meanFloodDir: rec.meanFloodDir,
                meanEbbDir: rec.meanEbbDir,
            },
        })));
        for (let i = 0; i < rec.cases.length; i++) {
            const c = rec.cases[i];
            /* cases[i] recomputes errors along-axis; keep the fixture's
             * predicted values for comparison and reporting. */
            rec.cases[i] = { ...cases[i], predicted: c.predicted };
        }
        failures = failures.concat(checkRecord(rec));
    }
    return { fixture, failures };
}

function printTable(fixture) {
    console.log("\nNOAA current-prediction validation (goal website-prop-tidal-currents-map)");
    console.log(`validation date ${fixture.validationDate}, data fetched ${fixture.dataFetched}`);
    for (const rec of fixture.stations) {
        console.log(`\n${rec.id} ${rec.name} (${rec.regime}); harcon bin ${rec.bin}, prediction bin ${rec.predictionBin}`);
        console.log("  time                 case       predicted        computed         | maj err   dir err");
        for (const c of rec.cases) {
            console.log(
                `  ${c.time}  ${c.label.padEnd(9)}  ${c.predicted.speedKn.toFixed(2)}kn @${String(Math.round(c.predicted.direction)).padStart(3)}deg  ${c.computed.majorSpeedKn.toFixed(2)}kn @${String(Math.round(c.computed.direction)).padStart(3)}deg  | ${c.speedError >= 0 ? "+" : ""}${c.speedError.toFixed(2)}  ${c.directionAssertable ? `${c.directionError >= 0 ? "+" : ""}${c.directionError.toFixed(1)}deg` : "slack"}`,
            );
        }
    }
}

if (process.argv.includes("--check")) {
    const { fixture, failures } = checkFixture();
    printTable(fixture);
    if (failures.length) {
        console.error("\n[validate] FAILED");
        for (const f of failures) console.error("  " + f);
        process.exit(1);
    }
    console.log("\n[validate] OK: all cases within tolerance");
} else {
    buildFixture().then((fixture) => {
        const failures = fixture.stations.flatMap(checkRecord);
        printTable(fixture);
        if (failures.length) {
            console.error("\n[validate] FAILED");
            for (const f of failures) console.error("  " + f);
            process.exit(1);
        }
        console.log("\n[validate] OK: all cases within tolerance");
    }).catch((e) => {
        console.error("[validate] FAILED:", e);
        process.exit(1);
    });
}
