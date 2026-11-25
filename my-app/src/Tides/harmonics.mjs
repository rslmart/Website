/*
 * Tidal-current harmonic prediction from CO-OPS harmonic constituents.
 *
 * The page computes, entirely client-side, the rotary current at each NOAA
 * CO-OPS current-prediction station from its published harmonic constituents
 * (MDAPI .../harcon.json): every constituent is an ellipse with a major and
 * minor axis (amplitude in cm/s, Greenwich phase in degrees, shared azimuth),
 * plus a bin-level mean drift.
 *
 * The constituent argument is the astronomical equilibrium argument V0 plus
 * the nodal correction u (the "TPXO formula" named in the goal's time model):
 *
 *     arg(t) = V0(t) + u(t) - kappa
 *     major(t) = mean + sum_c f_c * A_c * cos(arg_c(t))   [cm/s, A = amplitude]
 *
 * V0 is evaluated directly at the requested instant from the six Doodson
 * astronomical elements, so there is no epoch constant to keep in sync and
 * no linear time drift. The nodal factor f multiplies the amplitude. kappa is
 * CO-OPS' published majorPhaseGMT / minorPhaseGMT. Constituent speeds are
 * published by CO-OPS (deg/hr); V0's derivative reproduces them (asserted by
 * the pipeline check), and they are stored in the derived data.
 *
 * The astronomical-argument and nodal-correction formulas are the standard
 * Schureman development (Special Publication 98) as ported from pytides
 * (MIT License, Copyright (c) 2017 Sam Cox, github.com/sam-cox/pytides,
 * files astro.py and
 * nodal_corrections.py); see the Tides README for provenance.
 */

export const DEG = Math.PI / 180;
export const MS_PER_HOUR = 3600000;
/** cm/s to knots (1 kn = 51.4444... cm/s). */
export const CMPS_TO_KN = 1 / 51.444444;

/* Julian day from a UTC calendar date (Meeus formula 7.1 via pytides JD). */
export function julianDay(date) {
    let year = date.getUTCFullYear();
    let month = date.getUTCMonth() + 1;
    const day =
        date.getUTCDate() +
        date.getUTCHours() / 24 +
        date.getUTCMinutes() / 1440 +
        date.getUTCSeconds() / 86400 +
        date.getUTCMilliseconds() / 86400000;
    if (month <= 2) {
        year -= 1;
        month += 12;
    }
    const a = Math.floor(year / 100);
    const b = 2 - a + Math.floor(a / 4);
    return (
        Math.floor(365.25 * (year + 4716)) +
        Math.floor(30.6001 * (month + 1)) +
        day +
        b -
        1524.5
    );
}

function polynomial(coeffs, x) {
    let sum = 0;
    for (let i = 0; i < coeffs.length; i += 1) sum += coeffs[i] * x ** i;
    return sum;
}

function dPolynomial(coeffs, x) {
    let sum = 0;
    for (let i = 1; i < coeffs.length; i += 1) sum += coeffs[i] * i * x ** (i - 1);
    return sum;
}

const dT_dHour = 1 / (24 * 365.25 * 100);

/* Meeus polynomial coefficients, degrees per Julian century T. */
const LUNAR_LONGITUDE = [218.3164591, 481267.88134236, -0.0013268, 1 / 538841, -1 / 65194000];
const SOLAR_LONGITUDE = [280.46645, 36000.76983, 0.0003032];
const LUNAR_PERIGEE = [83.353243, 4069.0137111, -0.0103238, -1 / 80053, 1 / 18999000];
const LUNAR_NODE = [125.044555, -1934.1361849, 0.0020762, 1 / 467410, -1 / 60616000];
const SOLAR_PERIGEE = [
    280.46645 - 357.5291,
    36000.76932 - 35999.0503,
    0.0003032 + 0.0001559,
    0.00000048,
];
const LUNAR_INCLINATION = 5.145;
/* Schureman's omega (obliquity of the ecliptic), pytides' T-adjusted fit. */
const OBLIQUITY = (() => {
    const arcsec = (s) => s / 3600;
    const raw = [
        23 + 26 / 60 + arcsec(21.448),
        -arcsec(4680.93),
        -arcsec(1.55),
        arcsec(1999.25),
        -arcsec(51.38),
        -arcsec(249.67),
        -arcsec(39.05),
        -arcsec(7.12),
        -arcsec(27.87),
        -arcsec(5.79),
        -arcsec(2.45),
    ];
    return raw.map((c, i) => c * 1e-2 ** i);
})();

const mod360 = (x) => ((x % 360) + 360) % 360;

/* Schureman auxiliary angles (Table 6 notes; pytides astro.py). The obliquity
 * omega is the value at the instant, as in pytides' astro(). */
function inclinationI(n, omegaDeg) {
    const N = n * DEG;
    const i = LUNAR_INCLINATION * DEG;
    const omega = omegaDeg * DEG;
    const cosI = Math.cos(i) * Math.cos(omega) - Math.sin(i) * Math.sin(omega) * Math.cos(N);
    return Math.acos(cosI) / DEG;
}

function xiNu(n, omegaDeg) {
    const N = n * DEG;
    const i = LUNAR_INCLINATION * DEG;
    const omega = omegaDeg * DEG;
    const e1 =
        Math.atan(
            (Math.cos(0.5 * (omega - i)) / Math.cos(0.5 * (omega + i))) * Math.tan(0.5 * N),
        ) - 0.5 * N;
    const e2 =
        Math.atan(
            (Math.sin(0.5 * (omega - i)) / Math.sin(0.5 * (omega + i))) * Math.tan(0.5 * N),
        ) - 0.5 * N;
    return { xi: -(e1 + e2) / DEG, nu: (e1 - e2) / DEG };
}

function nuprime(n, omegaDeg) {
    const I = inclinationI(n, omegaDeg) * DEG;
    const { nu } = xiNu(n, omegaDeg);
    return (
        Math.atan((Math.sin(2 * I) * Math.sin(nu * DEG)) /
            (Math.sin(2 * I) * Math.cos(nu * DEG) + 0.3347)) / DEG
    );
}

function nuprimeprime(n, omegaDeg) {
    const I = inclinationI(n, omegaDeg) * DEG;
    const { nu } = xiNu(n, omegaDeg);
    const sinI = Math.sin(I);
    const tan2 =
        (sinI ** 2 * Math.sin(2 * nu * DEG)) / (sinI ** 2 * Math.cos(2 * nu * DEG) + 0.0727);
    return 0.5 * Math.atan(tan2) / DEG;
}

/*
 * Astronomical arguments at an instant, degrees. The spanning set is
 * [T+h-s, s, h, p, N, pp, 90] (pytides' astro_xdo ordering) plus the
 * Schureman auxiliaries needed by the nodal corrections.
 */
export function astro(dateMs) {
    const date = new Date(dateMs);
    const jd = julianDay(date);
    const t = (jd - 2451545) / 36525;
    const hour = (jd - Math.floor(jd)) * 360;

    const s = { value: mod360(polynomial(LUNAR_LONGITUDE, t)), speed: dPolynomial(LUNAR_LONGITUDE, t) * dT_dHour };
    const h = { value: mod360(polynomial(SOLAR_LONGITUDE, t)), speed: dPolynomial(SOLAR_LONGITUDE, t) * dT_dHour };
    const p = { value: mod360(polynomial(LUNAR_PERIGEE, t)), speed: dPolynomial(LUNAR_PERIGEE, t) * dT_dHour };
    const N = { value: mod360(polynomial(LUNAR_NODE, t)), speed: dPolynomial(LUNAR_NODE, t) * dT_dHour };
    const pp = { value: mod360(polynomial(SOLAR_PERIGEE, t)), speed: dPolynomial(SOLAR_PERIGEE, t) * dT_dHour };
    const omega = { value: mod360(polynomial(OBLIQUITY, t)), speed: dPolynomial(OBLIQUITY, t) * dT_dHour };
    const tau = { value: hour + h.value - s.value, speed: 15 + h.speed - s.speed };
    const { xi, nu } = xiNu(N.value, omega.value);
    const I = inclinationI(N.value, omega.value);
    return {
        s, h, p, N, pp, omega, tau,
        i: LUNAR_INCLINATION,
        I, xi, nu,
        nup: nuprime(N.value, omega.value),
        nupp: nuprimeprime(N.value, omega.value),
        P: mod360(p.value - xi),
    };
}

/*
 * Nodal node factors u (degrees) and f (amplitude multipliers) by base
 * family, Schureman Table 2 and equations (pytides nodal_corrections.py).
 */
const d2 = DEG;
function fUnity() { return 1; }
function fM2(a) {
    const mean = Math.cos(0.5 * a.omega * d2) ** 4 * Math.cos(0.5 * a.i * d2) ** 4;
    return Math.cos(0.5 * a.I * d2) ** 4 / mean;
}
function fO1(a) {
    const mean =
        Math.sin(a.omega * d2) * Math.cos(0.5 * a.omega * d2) ** 2 * Math.cos(0.5 * a.i * d2) ** 4;
    return (Math.sin(a.I * d2) * Math.cos(0.5 * a.I * d2) ** 2) / mean;
}
function fJ1(a) {
    const mean = Math.sin(2 * a.omega * d2) * (1 - 1.5 * Math.sin(a.i * d2) ** 2);
    return Math.sin(2 * a.I * d2) / mean;
}
function fOO1(a) {
    const mean =
        Math.sin(a.omega * d2) * Math.sin(0.5 * a.omega * d2) ** 2 * Math.cos(0.5 * a.i * d2) ** 4;
    return (Math.sin(a.I * d2) * Math.sin(0.5 * a.I * d2) ** 2) / mean;
}
function fK1(a) {
    const mean = 0.5023 * Math.sin(2 * a.omega * d2) * (1 - 1.5 * Math.sin(a.i * d2) ** 2) + 0.1681;
    return Math.sqrt(
        0.2523 * Math.sin(2 * a.I * d2) ** 2 +
            0.1689 * Math.sin(2 * a.I * d2) * Math.cos(a.nu * d2) +
            0.0283,
    ) / mean;
}
function fK2(a) {
    const mean = 0.5023 * Math.sin(a.omega * d2) ** 2 * (1 - 1.5 * Math.sin(a.i * d2) ** 2) + 0.0365;
    return Math.sqrt(
        0.2523 * Math.sin(a.I * d2) ** 4 +
            0.0367 * Math.sin(a.I * d2) ** 2 * Math.cos(2 * a.nu * d2) +
            0.0013,
    ) / mean;
}
function fL2(a) {
    const RaInv = Math.sqrt(
        1 - 12 * Math.tan(0.5 * a.I * d2) ** 2 * Math.cos(2 * a.P * d2) +
            36 * Math.tan(0.5 * a.I * d2) ** 4,
    );
    return fM2(a) * RaInv;
}
function fM1(a) {
    const QaInv = Math.sqrt(
        0.25 +
            1.5 * Math.cos(a.I * d2) * Math.cos(2 * a.P * d2) * Math.cos(0.5 * a.I * d2) ** -0.5 +
            2.25 * Math.cos(a.I * d2) ** 2 * Math.cos(0.5 * a.I * d2) ** -4,
    );
    return fO1(a) * QaInv;
}
/* Schureman equations 73, 65 (long-period Mm). */
function fMm(a) {
    const mean = (2 / 3 - Math.sin(a.omega * d2) ** 2) * (1 - 1.5 * Math.sin(a.i * d2) ** 2);
    return (2 / 3 - Math.sin(a.I * d2) ** 2) / mean;
}
/* Schureman equations 74, 66 (fortnightly Mf). */
function fMf(a) {
    const mean = Math.sin(a.omega * d2) ** 2 * Math.cos(0.5 * a.i * d2) ** 4;
    return Math.sin(a.I * d2) ** 2 / mean;
}

const F_BASES = { unity: fUnity, M2: fM2, O1: fO1, J1: fJ1, OO1: fOO1, K1: fK1, K2: fK2, L2: fL2, M1: fM1, Mm: fMm, Mf: fMf };

function uZero() { return 0; }
function uM2(a) { return 2 * a.xi - 2 * a.nu; }
function uO1(a) { return 2 * a.xi - a.nu; }
function uK1(a) { return -a.nup; }
function uJ1(a) { return -a.nu; }
function uOO1(a) { return -2 * a.xi - a.nu; }
function uK2(a) { return -2 * a.nupp; }
function uL2(a) {
    const R =
        Math.atan(
            Math.sin(2 * a.P * d2) /
                (1 / 6 * Math.tan(0.5 * a.I * d2) ** -2 - Math.cos(2 * a.P * d2)),
        ) / d2;
    return 2 * a.xi - 2 * a.nu - R;
}
function uM1(a) {
    const Q =
        Math.atan(((5 * Math.cos(a.I * d2) - 1) / (7 * Math.cos(a.I * d2) + 1)) * Math.tan(a.P * d2)) / d2;
    return a.xi - a.nu + Q;
}
function uMf(a) {
    return -2 * a.xi;
}

const U_BASES = { zero: uZero, M2: uM2, O1: uO1, K1: uK1, J1: uJ1, OO1: uOO1, K2: uK2, L2: uL2, M1: uM1, Mf: uMf };

/*
 * Constituent table: Doodson coefficients over [T+h-s, s, h, p, N, pp, 90]
 * and the nodal terms, each a sum/product of base factors. Matches pytides'
 * constituent.py (simple and compound constituents). Keys are the CO-OPS
 * constituent names used by MDAPI harcon.
 */
export const CONSTITUENTS = {
    M2: { c: [2, 0, 0, 0, 0, 0, 0], u: [["M2", 1]], f: [["M2", 1]] },
    S2: { c: [2, 2, -2, 0, 0, 0, 0], u: [["zero", 1]], f: [["unity", 1]] },
    N2: { c: [2, -1, 0, 1, 0, 0, 0], u: [["M2", 1]], f: [["M2", 1]] },
    K1: { c: [1, 1, 0, 0, 0, 0, -1], u: [["K1", 1]], f: [["K1", 1]] },
    M4: { c: [4, 0, 0, 0, 0, 0, 0], u: [["M2", 2]], f: [["M2", 2]] },
    O1: { c: [1, -1, 0, 0, 0, 0, 1], u: [["O1", 1]], f: [["O1", 1]] },
    M6: { c: [6, 0, 0, 0, 0, 0, 0], u: [["M2", 3]], f: [["M2", 3]] },
    MK3: { c: [3, 1, 0, 0, 0, 0, -1], u: [["M2", 1], ["K1", 1]], f: [["M2", 1], ["K1", 1]] },
    S4: { c: [4, 4, -4, 0, 0, 0, 0], u: [["zero", 1]], f: [["unity", 1]] },
    MN4: { c: [4, -1, 0, 1, 0, 0, 0], u: [["M2", 2]], f: [["M2", 2]] },
    NU2: { c: [2, -1, 2, -1, 0, 0, 0], u: [["M2", 1]], f: [["M2", 1]] },
    S6: { c: [6, 6, -6, 0, 0, 0, 0], u: [["zero", 1]], f: [["unity", 1]] },
    MU2: { c: [2, -2, 2, 0, 0, 0, 0], u: [["M2", 2]], f: [["M2", 2]] },
    "2N2": { c: [2, -2, 0, 2, 0, 0, 0], u: [["M2", 1]], f: [["M2", 1]] },
    OO1: { c: [1, 3, 0, 0, 0, 0, -1], u: [["OO1", 1]], f: [["OO1", 1]] },
    LAM2: { c: [2, 1, -2, 1, 0, 0, 2], u: [["M2", 1]], f: [["M2", 1]] },
    M1: { c: [1, 0, 0, 0, 0, 0, 1], u: [["M1", 1]], f: [["M1", 1]] },
    J1: { c: [1, 2, 0, -1, 0, 0, -1], u: [["J1", 1]], f: [["J1", 1]] },
    RHO: { c: [1, -2, 2, -1, 0, 0, 1], u: [["M2", 1], ["K1", -1]], f: [["M2", 1], ["K1", -1]] },
    Q1: { c: [1, -2, 0, 1, 0, 0, 1], u: [["O1", 1]], f: [["O1", 1]] },
    "2Q1": { c: [1, -3, 0, 2, 0, 0, 1], u: [["M2", 1], ["J1", -1]], f: [["M2", 1], ["J1", -1]] },
    P1: { c: [1, 1, -2, 0, 0, 0, 1], u: [["zero", 1]], f: [["unity", 1]] },
    "2SM2": { c: [2, 4, -4, 0, 0, 0, 0], u: [["M2", -1]], f: [["M2", -1]] },
    M3: { c: [3, 0, 0, 0, 0, 0, 0], u: [["M2", 1.5]], f: [["M2", 1.5]] },
    L2: { c: [2, 1, 0, -1, 0, 0, 2], u: [["L2", 1]], f: [["L2", 1]] },
    "2MK3": { c: [3, -1, 0, 0, 0, 0, 1], u: [["M2", 1], ["O1", 1]], f: [["M2", 1], ["O1", 1]] },
    K2: { c: [2, 2, 0, 0, 0, 0, 0], u: [["K2", 1]], f: [["K2", 1]] },
    M8: { c: [8, 0, 0, 0, 0, 0, 0], u: [["M2", 4]], f: [["M2", 4]] },
    MS4: { c: [4, 2, -2, 0, 0, 0, 0], u: [["M2", 1]], f: [["M2", 1]] },
    /* Long-period, solar-elliptical and compound extras published by some
     * CO-OPS current stations (pytides' S1, T2, R2, Mm, Ssa, Sa, MSF, Mf). */
    S1: { c: [1, 1, -1, 0, 0, 0, 0], u: [["zero", 1]], f: [["unity", 1]] },
    T2: { c: [2, 2, -3, 0, 0, 1, 0], u: [["zero", 1]], f: [["unity", 1]] },
    R2: { c: [2, 2, -1, 0, 0, -1, 2], u: [["zero", 1]], f: [["unity", 1]] },
    SA: { c: [0, 0, 1, 0, 0, 0, 0], u: [["zero", 1]], f: [["unity", 1]] },
    SSA: { c: [0, 0, 2, 0, 0, 0, 0], u: [["zero", 1]], f: [["unity", 1]] },
    MM: { c: [0, 1, 0, -1, 0, 0, 0], u: [["zero", 1]], f: [["Mm", 1]] },
    MSF: { c: [0, 2, -2, 0, 0, 0, 0], u: [["M2", -1]], f: [["M2", 1]] },
    MF: { c: [0, 2, 0, 0, 0, 0, 0], u: [["Mf", 1]], f: [["Mf", 1]] },
};

/*
 * The instantaneous constituent speed (deg/hr) implied by the Doodson
 * coefficients, for cross-checking CO-OPS' published speeds.
 */
export function doodsonSpeed(name, a) {
    const def = CONSTITUENTS[name];
    if (!def) return undefined;
    const rates = [a.tau.speed, a.s.speed, a.h.speed, a.p.speed, a.N.speed, a.pp.speed, 0];
    return def.c.reduce((sum, c, i) => sum + c * rates[i], 0);
}

/*
 * Per-instant constituent state: argument V0+u (degrees) and nodal factor f.
 * Computing everything at the requested instant avoids any epoch convention.
 */
export function prepareFrame(dateMs) {
    const a = astro(dateMs);
    /* Nodal f/u want scalar arguments; astro keeps rate objects for speeds. */
    const na = {
        omega: a.omega.value, i: a.i, I: a.I, xi: a.xi, nu: a.nu,
        nup: a.nup, nupp: a.nupp, P: a.P,
    };
    const values = [a.tau.value, a.s.value, a.h.value, a.p.value, a.N.value, a.pp.value, 90];
    const frame = {};
    for (const [name, def] of Object.entries(CONSTITUENTS)) {
        const v0 = def.c.reduce((sum, c, i) => sum + c * values[i], 0);
        let u = 0;
        let f = 1;
        /* u adds signed; f multiplies with absolute exponents (pytides). */
        for (const [base, k] of def.u) u += k * U_BASES[base](na);
        for (const [base, k] of def.f) f *= F_BASES[base](na) ** Math.abs(k);
        frame[name] = { arg: mod360(v0 + u), f };
    }
    frame.m2Argument = mod360(2 * values[0]);
    frame.dateMs = dateMs;
    return frame;
}

/*
 * Predict the rotary current at one station for a prepared frame.
 * station.cons rows are [name, speedDegHr, A_maj, g_maj, A_min, g_min]
 * (cm/s, degrees); azi is the major-axis direction-toward (deg from north).
 * Internally east/north in cm/s; returns knots and direction-toward.
 */
export function predictStation(station, frame) {
    let maj = station.meanMaj;
    let min = station.meanMin;
    for (const [name, , aMaj, gMaj, aMin, gMin] of station.cons) {
        const c = frame[name];
        if (!c) continue;
        maj += c.f * aMaj * Math.cos((c.arg - gMaj) * DEG);
        min += c.f * aMin * Math.cos((c.arg - gMin) * DEG);
    }
    const azi = station.azi * DEG;
    const east = maj * Math.sin(azi) + min * Math.sin(azi + 0.5 * Math.PI);
    const north = maj * Math.cos(azi) + min * Math.cos(azi + 0.5 * Math.PI);
    const speedKn = Math.hypot(east, north) * CMPS_TO_KN;
    const direction = mod360(Math.atan2(east, north) / DEG);
    return { maj, min, east, north, speedKn, direction };
}
