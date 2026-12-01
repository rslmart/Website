import { describe, expect, it } from "vitest";
import { prepareFrame } from "./harmonics.mjs";
import {
    colorForElevation,
    ELEVATION_CONSTITUENTS,
    elevationStates,
    predictElevation,
} from "./elevation.mjs";
import { createTideMesh } from "./TideSurfaceLayer";
import validation from "./testdata/fes2022-validation.json";

const samples = ELEVATION_CONSTITUENTS.map((name, i) => [i === 0 ? 100 : 0, 1, 0]);

describe("global elevation harmonics", () => {
    it("uses the shared V0+u and nodal factor in texture order", () => {
        const frame = prepareFrame(Date.UTC(2026, 10, 25));
        const states = elevationStates(frame);
        expect(states).toHaveLength(6);
        states.forEach(([arg, f], i) => {
            const name = ELEVATION_CONSTITUENTS[i];
            expect(arg).toBeCloseTo(frame[name].arg * Math.PI / 180, 12);
            expect(f).toBe(frame[name].f);
        });
    });

    it("sums phase-vector samples in metres", () => {
        const frame = prepareFrame(Date.UTC(2026, 10, 25));
        expect(predictElevation(samples, frame)).toBeCloseTo(frame.M2.f * Math.cos(frame.M2.arg * Math.PI / 180), 12);
        const opposite = samples.map((sample, i) => i === 0 ? [100, -1, 0] : sample);
        expect(predictElevation(opposite, frame)).toBeCloseTo(-predictElevation(samples, frame), 12);
    });

    it("is deterministic for identical paused UTC instants", () => {
        const ms = Date.UTC(2026, 5, 15, 6);
        expect(predictElevation(samples, prepareFrame(ms))).toBe(predictElevation(samples, prepareFrame(ms)));
    });
});

describe("tide surface mesh and legend", () => {
    it("creates a global indexed mesh with north-up PNG coordinates", () => {
        const mesh = createTideMesh(5);
        expect(mesh.positions.length / 3).toBe(73 * 37);
        expect(mesh.indices.length).toBe(72 * 36 * 6);
        expect(mesh.texCoords[0]).toBe(0);
        expect(mesh.texCoords[1]).toBeCloseTo((90 + 85.051129) / 180, 6);
        expect(mesh.texCoords[mesh.texCoords.length - 1]).toBeCloseTo((90 - 85.051129) / 180, 6);
        expect(Math.max(...mesh.indices)).toBeLessThan(mesh.positions.length / 3);
    });
    it("has a diverging meter-based color ramp", () => {
        expect(colorForElevation(0)).toEqual([220, 239, 226]);
        expect(colorForElevation(-2)).toEqual([35, 70, 160]);
        expect(colorForElevation(2)).toEqual([190, 55, 55]);
        expect(colorForElevation(100)).toEqual(colorForElevation(2));
    });
});

describe("official PyFES validation fixture", () => {
    it("meets 5 cm at every named point/time and isolates harmonic fidelity", () => {
        expect(validation.pyfesVersion).toBe("2026.5.2");
        expect(validation.cases.length).toBeGreaterThanOrEqual(12);
        for (const item of validation.cases) {
            expect(Math.abs(item.errorCm), item.id).toBeLessThanOrEqual(5);
            expect(Math.abs(item.harmonicErrorCm), item.id).toBeLessThan(0.05);
        }
        expect(validation.maxAbsoluteErrorCm).toBeLessThanOrEqual(5);
    });
});
