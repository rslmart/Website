import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { server } from "../test/networkGuard";
import {
    cellAt, cellGeometry, chunkKeysForBounds, decodeBinaryChunk, decodeChunk, forwardMollweide,
    inverseMollweide, loadGrid, MAX_VIEWPORT_CHUNKS, resolveGrid, splitDateline, visibleBounds,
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
        // The cell itself is two polygons, and picking either finds it.
        expect(cellGeometry(3029, -981, 5)).toHaveLength(2);
        const chunk = decodeChunk({ size: 5, cells: [[0, 0, null], [3029, -981, 7]] }, "5/x");
        expect(chunk.data.length).toBe(3);
        expect(cellAt(chunk, 0)).toEqual({ id: "5km_0_0", size: 5, count: null, density: null });
        for (const polygon of [1, 2]) {
            expect(cellAt(chunk, polygon)).toEqual({ id: "5km_3029_-981", size: 5, count: 7, density: 7 / 25 });
        }
    });

    it("packs closed rings and triangles for deck.gl", () => {
        const { data, tallest } = decodeChunk({ size: 100, cells: [[0, 0, 2e6], [1, 0, 0]] }, "100/world");
        const { getPolygon, getFillColor, getElevation, indices } = data.attributes;
        expect([...data.startIndices]).toEqual([0, 5, 10]);
        expect([...getPolygon.value.slice(0, 2)]).toEqual([...getPolygon.value.slice(8, 10)]);
        expect([...indices.value]).toEqual([0, 1, 2, 0, 2, 3, 5, 6, 7, 5, 7, 8]);
        expect([...getFillColor.value.slice(0, 4)]).toEqual([142, 198, 116, 255]);
        expect(getElevation.value[0]).toBe(200);
        expect(tallest).toBe(200);
    });

    it("decodes exact binary counts and rejects truncated chunks", () => {
        const dimension = 102;
        const bitBytes = Math.ceil(dimension * dimension / 8);
        const countsOffset = 24 + 2 * bitBytes;
        const buffer = new ArrayBuffer(countsOffset + 24);
        const bytes = new Uint8Array(buffer);
        const view = new DataView(buffer);
        bytes.set([71, 72, 83, 49]);
        view.setInt32(4, 1, true);
        view.setInt32(8, 1, true);
        view.setUint32(12, 1, true);
        view.setUint32(16, 100, true);
        view.setUint32(20, 1, true);
        // Three squares of the chunk itself, after one of the halo, which is dropped.
        const mark = (offset, index) => { bytes[offset + Math.floor(index / 8)] |= 1 << (index % 8); };
        for (const index of [102, 103, 104, 105]) mark(24, index);
        mark(24 + bitBytes, 105);
        view.setFloat64(countsOffset, 9, true);
        view.setFloat64(countsOffset + 8, 1.25, true);
        view.setFloat64(countsOffset + 16, 0, true);
        expect(decodeBinaryChunk(buffer).cells).toEqual([
            [100, 100, 1.25], [101, 100, 0], [102, 100, null],
        ]);
        expect(() => decodeBinaryChunk(buffer.slice(0, buffer.byteLength - 1))).toThrow("Truncated");
    });

    it("shows the finest squares that are wide enough to see", () => {
        const size = (requested, zoom, options = { anyZoom: true }) =>
            resolveGrid(requested, { ...view, latitude: 38, longitude: -95, zoom }, 1700, 1100, options).size;
        expect(resolveGrid(5, { ...view, zoom: 1.25 }, 1440, 900, { anyZoom: true })).toEqual({ size: 100, keys: ["world"] });
        expect([2.5, 3.5, 4.2, 5].map(zoom => size(5, zoom))).toEqual([50, 20, 10, 5]);
        // Asking for 2 km gets it at one pixel, once open sea is left out of the file count.
        const published = (_, key) => Number(key.split("_")[1]) % 2 === 0;
        expect([3.5, 4.2, 5].map(zoom => size(2, zoom, { anyZoom: true, published }))).toEqual([20, 10, 2]);
        expect(size(2, 5)).toBe(5);
        // Unticked, each size waits for its usual zoom.
        expect([1.5, 2, 3, 4.5, 5.5, 7].map(zoom => size(5, zoom, {}))).toEqual([200, 100, 50, 20, 10, 5]);
    });

    it("falls back to coarser squares when a huge window needs too many files", () => {
        const wide = { ...view, zoom: 8 };
        expect(resolveGrid(1, wide, 1400, 900, { anyZoom: true }).size).toBe(1);
        const resolved = resolveGrid(1, wide, 10000, 10000, { anyZoom: true });
        expect(resolved.size).toBeGreaterThan(1);
        expect(resolved.keys.length).toBeLessThanOrEqual(MAX_VIEWPORT_CHUNKS);
    });

    it("covers the flat view on both sides of 180 degrees and nothing between", () => {
        const boxes = visibleBounds({ ...view, longitude: 180, latitude: -17, zoom: 5 }, 800, 600);
        const columns = chunkKeysForBounds(boxes, 10).map(key => Number(key.split("_")[0]));
        expect(Math.min(...columns)).toBeLessThan(-14);
        expect(Math.max(...columns)).toBeGreaterThan(14);
        expect(columns.every(column => Math.abs(column) > 14)).toBe(true);
    });

    it("requests both sides of a dateline viewport in native source chunks", () => {
        const boxes = [[15_000_000, 18_000_000, -5_000_000, -4_000_000],
            [-18_000_000, -15_000_000, -5_000_000, -4_000_000]];
        const keys = chunkKeysForBounds(boxes, 20);
        expect(keys.some(key => key.startsWith("15_") || key.startsWith("16_") || key.startsWith("17_"))).toBe(true);
        expect(keys.some(key => key.startsWith("-19_") || key.startsWith("-18_") || key.startsWith("-17_"))).toBe(true);
    });
});

it("covers the inside of a tilted view across 180 degrees", () => {
    const tilted = { longitude: 175, latitude: 45, zoom: 4.5, pitch: 60, bearing: 135 };
    // Fiji, near the far edge of the screen.
    expect(chunkKeysForBounds(visibleBounds(tilted, 1680, 1040), 5)).toEqual(expect.arrayContaining(["35_-5", "-36_-5"]));
});

it("bounds the cache while views are left before they finish loading", async () => {
    const all = Array.from({ length: 2000 }, (_, index) => [Math.floor(index / 20) - 50, index % 20 - 10, 1]);
    let left = 0;
    server.use(http.get(/\/population\//, ({ request }) => {
        if (request.url.includes("world-100km")) return HttpResponse.json({ cells: all });
        // The last file of each view never arrives.
        left -= 1;
        return left === 0 ? new Promise(() => {}) : HttpResponse.json({ cells: [[0, 0, 1]] });
    }));
    const cache = new Map();
    for (const longitude of [-27, -18, -9, 0, 9, 18, 27]) {
        const at = { ...view, longitude, zoom: 7 };
        const options = { anyZoom: true };
        left = resolveGrid(1, at, 1400, 1000, options).keys.length;
        const request = new AbortController();
        const loading = loadGrid(1, at, 1400, 1000, cache, request.signal, options).catch(() => {});
        await new Promise(resolve => { setTimeout(resolve, 400); });
        request.abort();
        await loading;
    }
    expect(cache.size).toBe(MAX_VIEWPORT_CHUNKS + 24);
});

describe("globe viewport", () => {
    // Chunk columns east (+) and south of the middle of the grid, 1,000 km each.
    const chunks = (viewState, size = 10) => resolveGrid(size, viewState, 390, 400, { anyZoom: true, globe: true });
    const columns = ({ keys }) => keys.map(key => Number(key.split("_")[0]));

    it("asks for both sides of 180 degrees and nothing across the world", () => {
        const resolved = chunks({ longitude: 180, latitude: -17, zoom: 5 });
        expect(resolved.size).toBe(10);
        expect(Math.min(...columns(resolved))).toBeLessThan(-14);
        expect(Math.max(...columns(resolved))).toBeGreaterThan(14);
        expect(columns(resolved).every(column => Math.abs(column) > 14)).toBe(true);
    });

    it("covers the strip between the last screen sample and the globe's edge", () => {
        // Manaus, close to the western edge.
        const boxes = visibleBounds({ longitude: 0, latitude: 0, zoom: 3 }, 1120, 900, true);
        expect(chunkKeysForBounds(boxes, 20)).toEqual(expect.arrayContaining(["-7_-1", "-7_0"]));
    });

    it("reaches round the pole, where the screen's corners give no bounds", () => {
        const { keys } = chunks({ longitude: 0, latitude: 85, zoom: 5 });
        const signs = new Set(keys.map(key => Math.sign(Number(key.split("_")[0]) + 0.5)));
        expect(signs).toEqual(new Set([-1, 1]));
        // Every chunk is in the far north, none on the other side of the globe.
        expect(keys.every(key => Number(key.split("_")[1]) >= 6)).toBe(true);
    });

    it("keeps each size's usual zoom in step with the flat map", () => {
        // 1 km squares start at flat zoom 10.5, which is 11 on the globe.
        const at = zoom => resolveGrid(1, { longitude: 0, latitude: 0, zoom }, 390, 400, { globe: true }).size;
        expect(at(11)).toBe(1);
        expect(at(10.9)).toBe(2);
    });
});
