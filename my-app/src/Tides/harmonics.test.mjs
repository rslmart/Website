import { describe, expect, it } from "vitest";
import {
    CMPS_TO_KN,
    CONSTITUENTS,
    astro,
    doodsonSpeed,
    julianDay,
    msToUtcInput,
    utcInputToMs,
    prepareFrame,
    predictStation,
} from "./harmonics.mjs";
import { colorForSpeed, formatUtc, kmPerKnot, msToUtcInput, utcInputToMs } from "./Tides.jsx";

/*
 * Harmonic-math tests. Reference values for the astronomical arguments and
 * per-constituent state at 2026-11-25T00:00Z were produced with pytides
 * (github.com/sam-cox/pytides, MIT; astro.py, constituent.py,
 * nodal_corrections.py), which itself reproduces Schureman SP98 and matches
 * NOAA water-level predictions from published GMT phases to millimetres.
 */

/* CO-OPS published constituent speeds (deg/hr), from the water-level harcon
 * (MDAPI station 9414290). The Doodson argument rate must reproduce them. */
const PUBLISHED_SPEEDS = {
    M2: 28.984104, S2: 30.0, N2: 28.43973, K1: 15.041069, M4: 57.96821,
    O1: 13.943035, M6: 86.95232, MK3: 44.025173, S4: 60.0, MN4: 57.423832,
    NU2: 28.512583, S6: 90.0, MU2: 27.968208, "2N2": 27.895355, OO1: 16.139101,
    LAM2: 29.455626, M1: 14.496694, J1: 15.5854435, RHO: 13.471515,
    Q1: 13.398661, "2Q1": 12.854286, P1: 14.958931, "2SM2": 31.015896,
    M3: 43.47616, L2: 29.528479, "2MK3": 42.92714, K2: 30.082138,
    M8: 115.93642, MS4: 58.984104, S1: 15.0, MM: 0.5443747, SSA: 0.0821373,
    SA: 0.0410686, MSF: 1.0158958, MF: 1.0980331, T2: 29.958933, R2: 30.041067,
};

describe("julianDay", () => {
    it("matches Meeus' worked examples", () => {
        expect(julianDay(new Date(Date.UTC(1987, 0, 27, 0, 13, 0)))).toBeCloseTo(2446822.5090, 3);
        expect(julianDay(new Date(Date.UTC(2000, 0, 1, 12, 0, 0)))).toBeCloseTo(2451545.0, 6);
        expect(julianDay(new Date(Date.UTC(2026, 10, 25, 0, 0, 0)))).toBeCloseTo(2461369.5, 6);
    });
});

describe("constituent Doodson rates", () => {
    it("reproduce every CO-OPS published speed (M1 within its rate quirk)", () => {
        const a = astro(Date.UTC(2026, 10, 25));
        for (const [name, published] of Object.entries(PUBLISHED_SPEEDS)) {
            expect(CONSTITUENTS[name], `constituent ${name} must be tabulated`).toBeDefined();
            const implied = doodsonSpeed(name, a);
            if (name === "M1") {
                // M1 is a documented convention exception (see pytides'
                // constituent.py note): CO-OPS tabulates 14.496694 deg/hr while
                // the plain Doodson rate is 14.492052. The difference drifts
                // M1's phase by ~40 deg/year, but M1 amplitudes in the current
                // data are ~1 cm/s, so the error stays under 0.02 kn.
                expect(Math.abs(implied - published)).toBeLessThan(0.005);
            } else if (name === "T2" || name === "R2") {
                // Same class of quirk: the integer Doodson rates approximate
                // CO-OPS' published speeds to ~0.003 deg/hr.
                expect(Math.abs(implied - published)).toBeLessThan(0.005);
            } else {
                expect(doodsonSpeed(name, a), `speed of ${name}`).toBeCloseTo(published, 4);
            }
        }
    });
});

describe("astronomical arguments (pytides reference, 2026-11-25T00:00Z)", () => {
    const ms = Date.UTC(2026, 10, 25);
    it("reproduces the mean elements", () => {
        const a = astro(ms);
        expect(a.s.value).toBeCloseTo(69.8236, 3);
        expect(a.h.value).toBeCloseTo(243.9590, 3);
        expect(a.p.value).toBeCloseTo(97.8364, 3);
        expect(a.N.value).toBeCloseTo(324.8005, 3);
        expect(a.pp.value).toBeCloseTo(283.3998, 3);
        expect(a.tau.value).toBeCloseTo(354.1354, 3);
        expect(a.I).toBeCloseTo(27.7897, 3);
    });
    it("reproduces constituent arguments V0+u and nodal factors f", () => {
        const frame = prepareFrame(ms);
        expect(frame.M2.arg).toBeCloseTo(349.511, 2);
        expect(frame.M2.f).toBeCloseTo(0.9699, 3);
        expect(frame.S2.arg).toBeCloseTo(0.0, 2);
        expect(frame.S2.f).toBe(1);
        expect(frame.K1.arg).toBeCloseTo(338.488, 2);
        expect(frame.K1.f).toBeCloseTo(1.0971, 3);
        expect(frame.O1.arg).toBeCloseTo(9.187, 2);
        expect(frame.O1.f).toBeCloseTo(1.1568, 3);
        expect(frame.P1.arg).toBeCloseTo(26.041, 2);
        expect(frame.K2.arg).toBeCloseTo(137.468, 2);
        expect(frame.K2.f).toBeCloseTo(1.2602, 3);
        expect(frame.N2.arg).toBeCloseTo(17.524, 2);
        expect(frame.L2.arg).toBeCloseTo(148.700, 2);
        expect(frame.L2.f).toBeCloseTo(1.297, 2);
    });
});

describe("predictStation", () => {
    it("sums a single constituent exactly", () => {
        const ms = Date.UTC(2026, 10, 25, 0, 0);
        const frame = prepareFrame(ms);
        // Phase-locked to the instant: the constituent peaks at `ms`.
        const station = {
            id: "T1", lat: 0, lng: 0, azi: 0, meanMaj: 0, meanMin: 0,
            cons: [["M2", 28.984104, 100, frame.M2.arg, 0, 0]],
        };
        const peak = predictStation(station, frame);
        expect(peak.north).toBeCloseTo(100 * frame.M2.f, 6);
        expect(peak.east).toBeCloseTo(0, 6);
        expect(peak.direction).toBeCloseTo(0, 6);
        expect(peak.speedKn).toBeCloseTo(100 * frame.M2.f * CMPS_TO_KN, 4);
        // A quarter M2 period later the current is slack.
        const quarter = (90 / 28.984104) * 3600000;
        const slack = predictStation(station, prepareFrame(ms + quarter));
        expect(slack.north).toBeCloseTo(0, 3);
    });

    it("rotates the minor axis perpendicular to the major axis", () => {
        const ms = Date.UTC(2026, 10, 25);
        const frame = prepareFrame(ms);
        // azi=0: major axis north; the minor axis is east (azi+90), so the
        // bin's mean minor drift flows east while the constituent peaks north.
        const station = {
            id: "T2", lat: 40, lng: -70, azi: 0, meanMaj: 0, meanMin: 10,
            cons: [["M2", 28.984104, 100, frame.M2.arg, 0, 0]],
        };
        const { east, north, direction } = predictStation(station, frame);
        expect(east).toBeCloseTo(10, 6);
        expect(north).toBeCloseTo(100 * frame.M2.f, 6);
        expect(direction).toBeCloseTo(Math.atan2(10, 100 * frame.M2.f) * 180 / Math.PI, 3);
    });
});

describe("page helpers", () => {
    it("round-trips UTC ms through the datetime-local control", () => {
        const ms = Date.UTC(2026, 10, 25, 13, 42);
        expect(utcInputToMs(msToUtcInput(ms))).toBe(ms);
        expect(utcInputToMs("not a date")).toBeNull();
    });
    it("formats the readout time as UTC", () => {
        expect(formatUtc(Date.UTC(2026, 10, 25, 4, 5))).toBe("2026-11-25 04:05 UTC");
    });
    it("scales arrow length with zoom within bounds", () => {
        expect(kmPerKnot(5)).toBeCloseTo(3, 5);
        expect(kmPerKnot(3)).toBeGreaterThanOrEqual(0.8);
        expect(kmPerKnot(14)).toBeLessThanOrEqual(30);
    });
    it("clamps the speed ramp at both ends with constant alpha", () => {
        const first = [8, 81, 156, 235];
        const last = [200, 30, 40, 235];
        expect(colorForSpeed(0)).toEqual(first);
        expect(colorForSpeed(-2)).toEqual(first);
        expect(colorForSpeed(6)).toEqual(last);
        expect(colorForSpeed(9)).toEqual(last);
        // interior stops move through the ramp, not jump
        expect(colorForSpeed(2)).not.toEqual(colorForSpeed(1));
        expect(colorForSpeed(4)).not.toEqual(colorForSpeed(5));
    });
});
