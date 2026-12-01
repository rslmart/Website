import { DEG } from "./harmonics.mjs";

export const ELEVATION_CONSTITUENTS = ["M2", "S2", "N2", "K1", "O1", "P1"];

/** Return shader states [V0+u (radians), nodal amplitude f] in texture order. */
export function elevationStates(frame) {
    return ELEVATION_CONSTITUENTS.map((name) => [frame[name].arg * DEG, frame[name].f]);
}

/** Harmonic sum in metres. Samples are [amplitudeCm, cos(phase), sin(phase)]. */
export function predictElevation(samples, frame) {
    let metres = 0;
    for (let i = 0; i < ELEVATION_CONSTITUENTS.length; i += 1) {
        const [amplitudeCm, phaseCos, phaseSin] = samples[i];
        const norm = Math.hypot(phaseCos, phaseSin) || 1;
        const state = frame[ELEVATION_CONSTITUENTS[i]];
        const arg = state.arg * DEG;
        const value = state.f * amplitudeCm * (
            Math.cos(arg) * phaseCos / norm + Math.sin(arg) * phaseSin / norm
        );
        metres += value / 100;
    }
    return metres;
}

export function colorForElevation(metres) {
    const t = Math.max(-1, Math.min(1, metres / 2));
    const negative = [[220, 239, 226], [37, 157, 173], [35, 70, 160]];
    const positive = [[220, 239, 226], [244, 174, 94], [190, 55, 55]];
    const stops = t < 0 ? negative : positive;
    const x = Math.abs(t) * 2;
    const i = Math.min(1, Math.floor(x));
    const f = x - i;
    return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
}
