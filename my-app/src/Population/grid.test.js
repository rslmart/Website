import { describe, expect, it, vi } from "vitest";
import {
    cellGeometry, chunkKeysForBounds, decodeBinaryChunk, decodeChunk, forwardMollweide,
    inverseMollweide, mergeChunks, resolveGrid, splitDateline,
} from "./grid";

// The globe's viewport maths is deck.gl's own.
vi.unmock("@deck.gl/core");

const view = { longitude: 0, latitude: 0, zoom: 11, pitch: 0, bearing: 0 };

describe("global population grid", () => {
    it("matches pyproj ESRI:54009 and round-trips global coordinates", () => {
        expect(forwardMollweide(-122.55, 47.54)[0]).toBeCloseTo(-9613997.05210697, 6);
        expect(forwardMollweide(-122.55, 47.54)[1]).toBeCloseTo(5613477.183881478, 6);
        for (const [longitude, latitude] of [[-122.55, 47.54], [179.8, -41], [-179.8, -41], [30, 82]]) {
            const projected = forwardMollweide(longitude, latitude);
            const actual = inverseMollweide(...projected);
            expect(actual[0]).toBeCloseTo(longitude, 8);
            expect(actual[1]).toBeCloseTo(latitude, 8);
        }
    });

    it("splits an antimeridian-crossing footprint without duplicating its cell ID", () => {
        const parts = splitDateline([[179, -40], [181, -40], [181, -41], [179, -41]]);
        expect(parts).toHaveLength(2);
        expect(parts.flat(2).filter((_, index) => index % 2 === 0)
            .every(longitude => longitude >= -180 && longitude <= 180)).toBe(true);
        const cells = decodeChunk({ size: 20, cells: [[880, -90, 4]] });
        expect(cells[0].polygons.length).toBeGreaterThan(0);
        expect(cellGeometry(880, -90, 20)).toEqual(cells[0].polygons);
        const crossing = decodeChunk({ size: 5, cells: [[3029, -981, 7]] });
        const merged = mergeChunks([crossing, crossing]);
        expect(crossing[0].polygons).toHaveLength(2);
        expect(merged.renderData).toHaveLength(2);
        expect(merged.cells).toHaveLength(1);
        expect(merged.cells[0]).toMatchObject({ id: "5km_3029_-981", count: 7 });
    });

    it("decodes exact binary counts and rejects truncated chunks", () => {
        const dimension = 102;
        const bitBytes = Math.ceil(dimension * dimension / 8);
        const countsOffset = 24 + 2 * bitBytes;
        const buffer = new ArrayBuffer(countsOffset + 16);
        const bytes = new Uint8Array(buffer);
        const view = new DataView(buffer);
        bytes.set([71, 72, 83, 49]);
        view.setInt32(4, 1, true);
        view.setInt32(8, 1, true);
        view.setUint32(12, 1, true);
        view.setUint32(16, 100, true);
        view.setUint32(20, 1, true);
        bytes[24] = 0b111;
        bytes[24 + bitBytes] = 0b100;
        view.setFloat64(countsOffset, 1.25, true);
        view.setFloat64(countsOffset + 8, 0, true);
        expect(decodeBinaryChunk(buffer).cells).toEqual([
            [99, 99, 1.25], [100, 99, 0], [101, 99, null],
        ]);
        expect(() => decodeBinaryChunk(buffer.slice(0, buffer.byteLength - 1))).toThrow("Truncated");
    });

    it("deduplicates overlapping chunks by source ID and rejects inconsistent counts", () => {
        const left = decodeChunk({ size: 5, cells: [[0, 0, 12.5], [1, 0, 0]] });
        const right = decodeChunk({ size: 5, cells: [[0, 0, 12.5], [1, 0, 0], [2, 0, null]] });
        const merged = mergeChunks([left, right]);
        expect(merged.cells.map(cell => cell.id)).toEqual(["5km_0_0", "5km_1_0", "5km_2_0"]);
        expect(merged.cells[0].count).toBe(12.5);
        expect(merged.cells[1].density).toBe(0);
        expect(merged.cells[2].density).toBeNull();
        const conflict = decodeChunk({ size: 5, cells: [[0, 0, 13]] });
        expect(() => mergeChunks([left, conflict])).toThrow("Conflicting population cell 5km_0_0");
    });

    it("uses one 200 km overview request and bounds fine viewport requests", () => {
        expect(resolveGrid(5, { ...view, zoom: 1.25 }, 1440, 900)).toMatchObject({
            size: 200, keys: ["overview"],
        });
        for (const requested of [1, 2, 5, 10, 20, 50, 100]) {
            for (const zoom of [4, 7, 9, 11, 13]) {
                const resolved = resolveGrid(requested, { ...view, zoom }, 1440, 900);
                expect(resolved.keys.length).toBeLessThanOrEqual(8);
                expect(resolved.size).toBeGreaterThanOrEqual(requested);
            }
        }
        expect(resolveGrid(5, view, 800, 600).keys).toEqual(["-1_-1", "-1_0", "0_-1", "0_0"]);
        expect(resolveGrid(1, view, 1440, 900).size).toBe(1);
        expect(resolveGrid(1, view, 1440, 900).keys.length).toBeGreaterThan(0);
    });

    it("requests both sides of a dateline viewport in native source chunks", () => {
        const boxes = [[15_000_000, 18_000_000, -5_000_000, -4_000_000],
            [-18_000_000, -15_000_000, -5_000_000, -4_000_000]];
        const keys = chunkKeysForBounds(boxes, 20);
        expect(keys.some(key => key.startsWith("15_") || key.startsWith("16_") || key.startsWith("17_"))).toBe(true);
        expect(keys.some(key => key.startsWith("-19_") || key.startsWith("-18_") || key.startsWith("-17_"))).toBe(true);
    });

    it("renders the requested grid below its minZoom when anyZoom is on and chunks fit", () => {
        const lowZoom = { ...view, zoom: 9 };
        expect(resolveGrid(1, lowZoom, 800, 600, { anyZoom: true })).toMatchObject({ size: 1 });
        expect(resolveGrid(1, lowZoom, 800, 600, { anyZoom: true }).keys.length).toBeLessThanOrEqual(8);
        // default (off) keeps the minZoom gate
        expect(resolveGrid(1, lowZoom, 800, 600).size).toBeGreaterThan(1);
        expect(resolveGrid(1, lowZoom, 800, 600, false).size).toBeGreaterThan(1);
    });

    it("falls back up the size ladder when the requested grid exceeds the chunk cap", () => {
        const lowZoom = { ...view, zoom: 9 };
        const resolved = resolveGrid(1, lowZoom, 10000, 10000, { anyZoom: true });
        expect(resolved.size).toBeGreaterThan(1);
        expect(resolved.keys.length).toBeLessThanOrEqual(8);
    });

    it("keeps fallback minZoom gating while anyZoom is on", () => {
        // Requested 5 km at zoom 5 needs 16 chunks; 10 km fits (4) but stays
        // gated until 5.5, so the ladder must land on 20 km with four requests.
        const zoom = { ...view, zoom: 5 };
        const resolved = resolveGrid(5, zoom, 800, 600, { anyZoom: true });
        expect(resolved.size).toBe(20);
        expect(resolved.keys.length).toBe(4);
    });
});

describe("globe viewport", () => {
    // Chunk columns east (+) and south of the middle of the grid, 1,000 km each.
    const chunks = (viewState, size = 100) => resolveGrid(size, viewState, 390, 400, { anyZoom: true, globe: true });
    const columns = ({ keys }) => keys.map(key => Number(key.split("_")[0]));

    it("asks for both sides of 180 degrees and nothing across the world", () => {
        const resolved = chunks({ longitude: 180, latitude: -17, zoom: 5 });
        expect(resolved.size).toBe(100);
        expect(Math.min(...columns(resolved))).toBeLessThan(-14);
        expect(Math.max(...columns(resolved))).toBeGreaterThan(14);
        expect(columns(resolved).every(column => Math.abs(column) > 14)).toBe(true);
    });

    it("reaches round the pole, where the screen's corners give no bounds", () => {
        const { keys } = chunks({ longitude: 0, latitude: 85, zoom: 5 });
        const signs = new Set(keys.map(key => Math.sign(Number(key.split("_")[0]) + 0.5)));
        expect(signs).toEqual(new Set([-1, 1]));
        // Every chunk is in the far north, none on the other side of the globe.
        expect(keys.every(key => Number(key.split("_")[1]) >= 6)).toBe(true);
    });

    it("shows the same size of square as the flat map it was switched from", () => {
        // 1 km squares start at flat zoom 10.5, which is 11 on the globe.
        const at = zoom => resolveGrid(1, { longitude: 0, latitude: 0, zoom }, 390, 400, { globe: true }).size;
        expect(at(11)).toBe(1);
        expect(at(10.9)).toBe(2);
    });
});
