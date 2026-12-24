import { WebMercatorViewport } from "@deck.gl/core";
import { destinationPoint, GLOBE_VIEW, GLOBE_ZOOM_BOOST } from "../components/globe";

export const GRID_SIZES = [1, 2, 5, 10, 20, 50, 100];
export const OVERVIEW_SIZE = 200;
export const YEAR = 2020;
export const MAX_VIEWPORT_REQUESTS = 8;
export const LEVELS = {
    1: { chunkKm: 100, minZoom: 10.5 },
    2: { chunkKm: 200, minZoom: 9 },
    5: { chunkKm: 500, minZoom: 7 },
    10: { chunkKm: 1000, minZoom: 5.5 },
    20: { chunkKm: 1000, minZoom: 4.5 },
    50: { chunkKm: 1000, minZoom: 4 },
    100: { chunkKm: 1000, minZoom: 4 },
};
// PROJ's ESRI:54009 uses the WGS84 datum's semi-major axis for +proj=moll.
const RADIUS = 6378137;
const SQRT2 = Math.sqrt(2);

export const NO_DATA_COLOR = [131, 135, 151];
export const DENSITY_BANDS = [
    { max: 0, label: "0", color: [56, 70, 78] },
    { max: 10, label: ">0–<10", color: [30, 104, 76] },
    { max: 100, label: "10–<100", color: [56, 155, 106] },
    { max: 1000, label: "100–<1,000", color: [142, 198, 116] },
    { max: Infinity, label: "1,000+", color: [246, 199, 67] },
];

export function colorForCell({ density }) {
    if (density === null) return NO_DATA_COLOR;
    if (density === 0) return DENSITY_BANDS[0].color;
    return DENSITY_BANDS.find(({ max }) => density < max).color;
}

function normalizeLongitude(longitude) {
    return ((longitude + 180) % 360 + 360) % 360 - 180;
}

export function forwardMollweide(longitude, latitude) {
    const phi = latitude * Math.PI / 180;
    if (Math.abs(Math.abs(phi) - Math.PI / 2) < 1e-12) {
        return [0, Math.sign(phi) * RADIUS * SQRT2];
    }
    let theta = phi;
    for (let iteration = 0; iteration < 12; iteration += 1) {
        const denominator = 2 + 2 * Math.cos(2 * theta);
        if (Math.abs(denominator) < 1e-12) break;
        const change = (2 * theta + Math.sin(2 * theta) - Math.PI * Math.sin(phi)) / denominator;
        theta -= change;
        if (Math.abs(change) < 1e-12) break;
    }
    const lambda = longitude * Math.PI / 180;
    return [RADIUS * 2 * SQRT2 / Math.PI * lambda * Math.cos(theta), RADIUS * SQRT2 * Math.sin(theta)];
}

export function inverseMollweide(x, y) {
    const theta = Math.asin(Math.max(-1, Math.min(1, y / (RADIUS * SQRT2))));
    const latitude = Math.asin(Math.max(-1, Math.min(1,
        (2 * theta + Math.sin(2 * theta)) / Math.PI))) * 180 / Math.PI;
    const cosine = Math.cos(theta);
    const longitude = Math.abs(cosine) < 1e-12 ? 0 : x * 180 / (2 * SQRT2 * RADIUS * cosine);
    return [normalizeLongitude(longitude), latitude];
}

function longitudeRanges(west, east) {
    if (east - west >= 360) return [[-180, 180]];
    let start = normalizeLongitude(west);
    let remaining = Math.max(0, east - west);
    const ranges = [];
    while (remaining > 1e-9) {
        const length = Math.min(remaining, 180 - start);
        ranges.push([start, start + length]);
        remaining -= length;
        start = -180;
    }
    return ranges.length ? ranges : [[start, start]];
}

export function viewportMollweideBounds(viewState, width, height) {
    const viewport = new WebMercatorViewport({ ...viewState, width, height });
    const bounds = viewport.getBounds();
    const [west, south, east, north] = Array.isArray(bounds[0])
        ? [...bounds[0], ...bounds[1]] : bounds;
    const boxes = [];
    for (const [lon0, lon1] of longitudeRanges(west, east)) {
        const xs = [];
        const ys = [];
        const steps = 12;
        for (let index = 0; index <= steps; index += 1) {
            const fraction = index / steps;
            const longitude = lon0 + (lon1 - lon0) * fraction;
            const latitude = south + (north - south) * fraction;
            for (const [lon, lat] of [
                [longitude, south], [longitude, north], [lon0, latitude], [lon1, latitude],
            ]) {
                const [x, y] = forwardMollweide(lon, lat);
                if (Number.isFinite(x) && Number.isFinite(y)) {
                    xs.push(x);
                    ys.push(y);
                }
            }
        }
        if (xs.length) boxes.push([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]);
    }
    return boxes;
}

export function globeViewport(viewState, width, height) {
    return GLOBE_VIEW.makeViewport({ width, height, viewState });
}

/** Whether the ground at [lng, lat] is turned towards the globe's viewer. */
export function isNearSide(viewport, [longitude, latitude]) {
    const at = viewport.projectPosition([longitude, latitude, 0]);
    const camera = viewport.cameraPosition;
    return at.reduce((sum, value, axis) => sum + value * (camera[axis] - value), 0) > 0;
}

const SCREEN_STEPS = 48;

/* The globe's getBounds() is wrong once its edge is on screen, and a box would
 * reach round to the far side. So: the ground under a grid of screen points,
 * plus the points of the horizon that are on screen, each as an empty box. */
function globeMollweideBounds(viewState, width, height) {
    const viewport = globeViewport(viewState, width, height);
    const points = [];
    for (let column = 0; column <= SCREEN_STEPS; column += 1) {
        for (let row = 0; row <= SCREEN_STEPS; row += 1) {
            const pixel = [width * column / SCREEN_STEPS, height * row / SCREEN_STEPS];
            const ground = viewport.unproject(pixel);
            const [x, y] = viewport.project(ground);
            // Off the globe, unproject answers with a point that is not under the pixel.
            if (Math.hypot(x - pixel[0], y - pixel[1]) < 1) points.push(ground);
        }
    }
    const centre = [viewport.longitude, viewport.latitude];
    const radius = Math.hypot(...viewport.projectPosition([...centre, 0]));
    const horizon = Math.acos(radius / Math.hypot(...viewport.cameraPosition)) * 180 / Math.PI;
    for (let degrees = 0; degrees < 360; degrees += 1) {
        const [longitude, latitude] = destinationPoint(centre, degrees * Math.PI / 180, horizon - 0.1);
        const [x, y] = viewport.project([longitude, latitude]);
        if (x >= 0 && x <= width && y >= 0 && y <= height) {
            points.push([normalizeLongitude(longitude), latitude]);
        }
    }
    return points.map(([longitude, latitude]) => {
        const [x, y] = forwardMollweide(longitude, latitude);
        return [x, x, y, y];
    });
}

export function chunkKeysForBounds(boxes, size) {
    if (size === OVERVIEW_SIZE) return ["overview"];
    const { chunkKm } = LEVELS[size];
    const chunkCells = chunkKm / size;
    const keys = new Set();
    for (const [xmin, xmax, ymin, ymax] of boxes) {
        const pixels = size * 1000;
        const firstChunkX = Math.floor(Math.floor(xmin / pixels) / chunkCells);
        const lastChunkX = Math.floor(Math.floor(xmax / pixels) / chunkCells);
        const firstChunkY = Math.floor(Math.floor(ymin / pixels) / chunkCells);
        const lastChunkY = Math.floor(Math.floor(ymax / pixels) / chunkCells);
        for (let x = firstChunkX; x <= lastChunkX; x += 1) {
            for (let y = firstChunkY; y <= lastChunkY; y += 1) keys.add(`${x}_${y}`);
        }
    }
    return [...keys].sort();
}

export function resolveGrid(requestedSize, viewState, width, height, options) {
    const anyZoom = typeof options === "boolean"
        ? options
        : (options?.anyZoom ?? false);
    const globe = options?.globe ?? false;
    const boxes = (globe ? globeMollweideBounds : viewportMollweideBounds)(viewState, width, height);
    // The globe's zoom runs ahead of the flat map's, so switching keeps the size shown.
    const zoom = viewState.zoom - (globe ? GLOBE_ZOOM_BOOST : 0);
    const candidates = [...GRID_SIZES.filter(size => size >= requestedSize), OVERVIEW_SIZE];
    let fallback = { size: OVERVIEW_SIZE, keys: ["overview"], boxes };
    for (const size of candidates) {
        // The "requested grid at any zoom" toggle lifts the minZoom gate for the
        // requested size only; the chunk cap still applies, so oversized
        // viewports fall back up the size ladder as before.
        const isRequested = size === requestedSize;
        if (size !== OVERVIEW_SIZE && !(anyZoom && isRequested) &&
            zoom < LEVELS[size].minZoom) continue;
        const keys = chunkKeysForBounds(boxes, size);
        fallback = { size, keys, boxes };
        if (keys.length <= MAX_VIEWPORT_REQUESTS) return fallback;
    }
    return fallback;
}

function clipLongitude(polygon, boundary, keepBelow) {
    const output = [];
    for (let index = 0; index < polygon.length; index += 1) {
        const current = polygon[index];
        const previous = polygon[(index + polygon.length - 1) % polygon.length];
        const currentInside = keepBelow ? current[0] <= boundary : current[0] >= boundary;
        const previousInside = keepBelow ? previous[0] <= boundary : previous[0] >= boundary;
        if (currentInside !== previousInside) {
            const fraction = (boundary - previous[0]) / (current[0] - previous[0]);
            output.push([boundary, previous[1] + (current[1] - previous[1]) * fraction]);
        }
        if (currentInside) output.push(current);
    }
    return output;
}

export function splitDateline(polygon) {
    if (polygon.every(([longitude]) => longitude >= -180 && longitude <= 180)) return [polygon];
    if (Math.max(...polygon.map(([longitude]) => longitude)) > 180) {
        const below = clipLongitude(polygon, 180, true);
        const above = clipLongitude(polygon, 180, false)
            .map(([longitude, latitude]) => [longitude - 360, latitude]);
        return [below, above].filter(part => part.length >= 3);
    }
    const above = clipLongitude(polygon, -180, false);
    const below = clipLongitude(polygon, -180, true)
        .map(([longitude, latitude]) => [longitude + 360, latitude]);
    return [above, below].filter(part => part.length >= 3);
}

export function cellGeometry(cx, cy, size) {
    const width = size * 1000;
    const x0 = cx * width;
    const x1 = (cx + 1) * width;
    const y0 = cy * width;
    const y1 = (cy + 1) * width;
    const corners = [[x0, y1], [x0, y0], [x1, y0], [x1, y1]];
    const polygon = corners.map(([x, y]) => inverseMollweide(x, y));
    const unwrapped = [polygon[0]];
    for (const point of polygon.slice(1)) {
        const previous = unwrapped[unwrapped.length - 1];
        unwrapped.push([point[0] + 360 * Math.round((previous[0] - point[0]) / 360), point[1]]);
    }
    return splitDateline(unwrapped);
}

export function decodeChunk(payload) {
    return payload.cells.map(([cx, cy, count]) => {
        const size = payload.size;
        return {
            id: `${size}km_${cx}_${cy}`,
            cx, cy, size, count,
            density: count === null ? null : count / size ** 2,
            polygons: cellGeometry(cx, cy, size),
        };
    });
}

export function mergeChunks(chunks) {
    const unique = new Map();
    for (const chunk of chunks) {
        for (const cell of chunk) {
            const previous = unique.get(cell.id);
            if (previous && previous.count !== cell.count) {
                throw new Error(`Conflicting population cell ${cell.id}`);
            }
            if (!previous) unique.set(cell.id, cell);
        }
    }
    const cells = [...unique.values()];
    const renderData = cells.flatMap(cell => cell.polygons.map(polygon => ({ id: cell.id, cell, polygon })));
    return { cells, renderData };
}

export function decodeBinaryChunk(buffer) {
    if (buffer.byteLength < 24) throw new Error("Truncated population chunk header");
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    if (bytes[0] !== 71 || bytes[1] !== 72 || bytes[2] !== 83 || bytes[3] !== 49) {
        throw new Error("Unexpected population chunk format");
    }
    const chunkX = view.getInt32(4, true);
    const chunkY = view.getInt32(8, true);
    const size = view.getUint32(12, true);
    const chunkCells = view.getUint32(16, true);
    const halo = view.getUint32(20, true);
    if (halo > 1 || !chunkCells) throw new Error("Invalid population chunk header");
    const dimension = chunkCells + 2 * halo;
    const bitBytes = Math.ceil(dimension * dimension / 8);
    const countsOffset = 24 + 2 * bitBytes;
    if (countsOffset > buffer.byteLength) throw new Error("Truncated population chunk bitsets");
    const cells = [];
    let complete = 0;
    for (let index = 0; index < dimension * dimension; index += 1) {
        const bit = 1 << (index % 8);
        if (!(bytes[24 + Math.floor(index / 8)] & bit)) continue;
        const cx = chunkX * chunkCells - halo + index % dimension;
        const cy = chunkY * chunkCells - halo + Math.floor(index / dimension);
        const incomplete = bytes[24 + bitBytes + Math.floor(index / 8)] & bit;
        let count = null;
        if (!incomplete) {
            if (countsOffset + 8 * (complete + 1) > buffer.byteLength) {
                throw new Error("Truncated population cell counts");
            }
            count = view.getFloat64(countsOffset + 8 * complete, true);
            complete += 1;
        }
        cells.push([cx, cy, count]);
    }
    if (countsOffset + 8 * complete !== buffer.byteLength) {
        throw new Error("Trailing population chunk data");
    }
    return { size, chunk: [chunkX, chunkY], cells };
}

async function fetchPayload(url, signal, allowMissing = false) {
    const response = await fetch(url, { signal });
    if (allowMissing && response.status === 404) return { cells: [] };
    if (!response.ok) throw new Error(`Population grid returned ${response.status}`);
    let buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        const stream = new Response(buffer).body.pipeThrough(new DecompressionStream("gzip"));
        buffer = await new Response(stream).arrayBuffer();
    }
    const decoded = new Uint8Array(buffer);
    if (decoded[0] === 71 && decoded[1] === 72 && decoded[2] === 83 && decoded[3] === 49) {
        return decodeBinaryChunk(buffer);
    }
    return JSON.parse(new TextDecoder().decode(buffer));
}

export async function loadGrid(requestedSize, viewState, width, height, cache, signal, options) {
    const resolved = resolveGrid(requestedSize, viewState, width, height, options);
    const base = `${import.meta.env.BASE_URL}population`;
    const chunks = await Promise.all(resolved.keys.map(async key => {
        const cacheKey = `${resolved.size}/${key}`;
        if (cache.has(cacheKey)) {
            // Refresh LRU position without keeping an unbounded pan history.
            const value = cache.get(cacheKey);
            cache.delete(cacheKey);
            cache.set(cacheKey, value);
            return value;
        }
        const url = resolved.size === OVERVIEW_SIZE
            ? `${base}/overview-200km.json.gz`
            : `${base}/${resolved.size}km/${key}.bin.gz`;
        const payload = await fetchPayload(url, signal, resolved.size !== OVERVIEW_SIZE);
        const decoded = decodeChunk({ ...payload, size: resolved.size });
        cache.set(cacheKey, decoded);
        while (cache.size > 16) cache.delete(cache.keys().next().value);
        return decoded;
    }));
    return { ...resolved, ...mergeChunks(chunks) };
}
