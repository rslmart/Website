import { WebMercatorViewport } from "@deck.gl/core";
import { destinationPoint, GLOBE_VIEW, GLOBE_ZOOM_BOOST, horizonDegrees } from "../components/globe";

export const GRID_SIZES = [1, 2, 5, 10, 20, 50, 100];
export const OVERVIEW_SIZE = 200;
export const YEAR = 2020;
// The narrowest a square is drawn, in pixels, which bounds how many are on
// screen. 1 and 2 km are never the default, so asking for them buys more detail.
const minCellPixels = size => (size < 5 ? 1 : 2);
// About 1.8 million squares; only very large windows reach it.
export const MAX_VIEWPORT_CHUNKS = 180;
const KM_PER_DEGREE = 111.2;
// Sizes without chunkKm are one file for the whole world.
export const LEVELS = {
    1: { chunkKm: 100, minZoom: 10.5 },
    2: { chunkKm: 200, minZoom: 9 },
    5: { chunkKm: 500, minZoom: 7 },
    10: { chunkKm: 1000, minZoom: 5.5 },
    20: { chunkKm: 1000, minZoom: 4.5 },
    50: { minZoom: 3 },
    100: { minZoom: 2 },
    200: { minZoom: 0 },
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

const SCREEN_STEPS = 48;

const makeViewport = (viewState, width, height, globe) => (globe
    ? GLOBE_VIEW.makeViewport({ width, height, viewState })
    : new WebMercatorViewport({ ...viewState, width, height }));

/* Mollweide boxes covering the ground on screen: one per tile of a grid of
 * screen points. getBounds() is no use here: the globe's is wrong once its edge
 * is on screen, and one box round a wide flat view takes in twice the ground. */
export function visibleBounds(viewState, width, height, globe = false) {
    const viewport = makeViewport(viewState, width, height, globe);
    const points = [];
    const at = (column, row) => points[column * (SCREEN_STEPS + 1) + row];
    for (let column = 0; column <= SCREEN_STEPS; column += 1) {
        for (let row = 0; row <= SCREEN_STEPS; row += 1) {
            const pixel = [width * column / SCREEN_STEPS, height * row / SCREEN_STEPS];
            const ground = viewport.unproject(pixel);
            const [x, y] = viewport.project(ground);
            // Off the globe, unproject answers with a point that is not under the pixel.
            points.push(Math.hypot(x - pixel[0], y - pixel[1]) < 1
                ? [normalizeLongitude(ground[0]), ground[1]] : null);
        }
    }
    const boxes = [];
    const cover = corners => {
        const longitudes = corners.map(([longitude]) => longitude);
        // Round a pole or across 180 degrees, one box would span the world.
        if (Math.max(...longitudes) - Math.min(...longitudes) > 180) {
            corners.forEach(corner => cover([corner]));
            return;
        }
        const projected = corners.map(corner => forwardMollweide(...corner));
        const xs = projected.map(([x]) => x);
        const ys = projected.map(([, y]) => y);
        boxes.push([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]);
    };
    for (let column = 0; column < SCREEN_STEPS; column += 1) {
        for (let row = 0; row < SCREEN_STEPS; row += 1) {
            const corners = [at(column, row), at(column + 1, row), at(column, row + 1), at(column + 1, row + 1)]
                .filter(Boolean);
            if (corners.length) cover(corners);
        }
    }
    if (!globe) return boxes;
    const centre = [viewport.longitude, viewport.latitude];
    const horizon = horizonDegrees(viewState.zoom, height);
    for (let degrees = 0; degrees < 360; degrees += 1) {
        const [longitude, latitude] = destinationPoint(centre, degrees * Math.PI / 180, horizon - 0.1);
        const [x, y] = viewport.project([longitude, latitude]);
        if (x >= 0 && x <= width && y >= 0 && y <= height) cover([[normalizeLongitude(longitude), latitude]]);
    }
    return boxes;
}

/** Width on screen of one kilometre at the middle of the view. */
function pixelsPerKm(viewState, width, height, globe) {
    const { longitude, latitude } = viewState;
    const viewport = makeViewport({ ...viewState, pitch: 0, bearing: 0 }, width, height, globe);
    const step = latitude > 0 ? -0.01 : 0.01;
    const [x0, y0] = viewport.project([longitude, latitude]);
    const [x1, y1] = viewport.project([longitude, latitude + step]);
    return Math.hypot(x1 - x0, y1 - y0) / (0.01 * KM_PER_DEGREE);
}

export function chunkKeysForBounds(boxes, size) {
    const { chunkKm } = LEVELS[size];
    if (!chunkKm) return ["world"];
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

/** The finest size, no finer than requested, that suits the view, and its
 * chunks. `published` answers whether a chunk has a file; open sea has none. */
export function resolveGrid(requestedSize, viewState, width, height, { anyZoom = false, globe = false, published = () => true } = {}) {
    // The globe's zoom runs ahead of the flat map's, so the usual zooms are the same on both.
    const boost = globe ? GLOBE_ZOOM_BOOST : 0;
    const scale = pixelsPerKm(viewState, width, height, globe);
    let boxes;
    for (const size of GRID_SIZES.filter(candidate => candidate >= requestedSize)) {
        const { chunkKm, minZoom } = LEVELS[size];
        if (!anyZoom && viewState.zoom - boost < minZoom) continue;
        if (size * scale < minCellPixels(size)) continue;
        if (chunkKm) boxes ??= visibleBounds(viewState, width, height, globe);
        const keys = chunkKeysForBounds(boxes, size).filter(key => published(size, key));
        if (keys.length <= MAX_VIEWPORT_CHUNKS) return { size, keys };
    }
    return { size: OVERVIEW_SIZE, keys: ["world"] };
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

/* One chunk as flat arrays that deck.gl uploads as they are; an object per
 * square is too slow for the hundreds of thousands on screen. A square cut at
 * 180 degrees is two polygons, so `cellOfPolygon` maps a picked polygon back. */
export function decodeChunk({ size, cells }, id) {
    const polygons = [];
    const cellOfPolygon = [];
    let vertexCount = 0;
    let tallest = 0;
    cells.forEach(([cx, cy, count], index) => {
        for (const polygon of cellGeometry(cx, cy, size)) {
            polygons.push(polygon);
            cellOfPolygon.push(index);
            vertexCount += polygon.length + 1;
        }
        tallest = Math.max(tallest, (count ?? 0) / size ** 2);
    });
    const startIndices = new Uint32Array(polygons.length + 1);
    const positions = new Float32Array(vertexCount * 2);
    const colors = new Uint8Array(vertexCount * 4);
    const elevations = new Float32Array(vertexCount);
    // A closed ring of n + 1 points is n - 2 triangles.
    const indices = new Uint32Array((vertexCount - 3 * polygons.length) * 3);
    let vertex = 0;
    let corner = 0;
    polygons.forEach((polygon, index) => {
        const count = cells[cellOfPolygon[index]][2];
        const density = count === null ? null : count / size ** 2;
        const color = colorForCell({ density });
        for (let point = 1; point < polygon.length - 1; point += 1) {
            indices.set([vertex, vertex + point, vertex + point + 1], corner);
            corner += 3;
        }
        for (let point = 0; point <= polygon.length; point += 1) {
            positions.set(polygon[point % polygon.length], vertex * 2);
            colors.set(color, vertex * 4);
            colors[vertex * 4 + 3] = 255;
            elevations[vertex] = density ?? 0;
            vertex += 1;
        }
        startIndices[index + 1] = vertex;
    });
    return {
        id, size, tallest,
        cellCount: cells.length,
        // Packed too: a small array per square takes more memory than the drawing.
        coordinates: Int32Array.from(cells.flatMap(([cx, cy]) => [cx, cy])),
        counts: Float64Array.from(cells, ([, , count]) => count ?? NaN),
        cellOfPolygon: Uint32Array.from(cellOfPolygon),
        data: {
            chunkId: id,
            length: polygons.length,
            startIndices,
            attributes: {
                getPolygon: { value: positions, size: 2 },
                getFillColor: { value: colors, size: 4 },
                getElevation: { value: elevations, size: 1 },
                indices: { value: indices, size: 1 },
            },
        },
    };
}

/** The square a picked polygon belongs to. */
export function cellAt({ size, coordinates, counts, cellOfPolygon }, polygonIndex) {
    const index = cellOfPolygon[polygonIndex];
    const [cx, cy] = coordinates.subarray(index * 2);
    const count = Number.isNaN(counts[index]) ? null : counts[index];
    return { id: `${size}km_${cx}_${cy}`, size, count, density: count === null ? null : count / size ** 2 };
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
        // The halo repeats the neighbours' squares; drawn twice they would show darker.
        if (Math.floor(cx / chunkCells) !== chunkX || Math.floor(cy / chunkCells) !== chunkY) continue;
        cells.push([cx, cy, count]);
    }
    if (countsOffset + 8 * complete !== buffer.byteLength) {
        throw new Error("Trailing population chunk data");
    }
    return { size, chunk: [chunkX, chunkY], cells };
}

async function fetchPayload(url, signal) {
    const response = await fetch(url, { signal });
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

async function loadChunk(size, key, cache, signal) {
    const id = `${size}/${key}`;
    // Taken out and put back, so the oldest entry is the least recently used.
    let chunk = cache.get(id);
    cache.delete(id);
    if (!chunk) {
        const file = LEVELS[size].chunkKm ? `${size}km/${key}.bin.gz` : `world-${size}km.json.gz`;
        const payload = await fetchPayload(`${import.meta.env.BASE_URL}population/${file}`, signal);
        chunk = decodeChunk({ ...payload, size }, id);
    }
    cache.set(id, chunk);
    return chunk;
}

/** A chunk has a file if any 100 km square inside it has data. */
function publishedChunks({ coordinates }) {
    const bySize = new Map();
    return (size, key) => {
        const { chunkKm } = LEVELS[size];
        if (!chunkKm) return true;
        if (!bySize.has(size)) {
            const keys = new Set();
            for (let index = 0; index < coordinates.length; index += 2) {
                const [x, y] = [coordinates[index], coordinates[index + 1]].map(value => Math.floor(value * 100 / chunkKm));
                keys.add(`${x}_${y}`);
            }
            bySize.set(size, keys);
        }
        return bySize.get(size).has(key);
    };
}

const SPARE_CHUNKS = 24;

export async function loadGrid(requestedSize, viewState, width, height, cache, signal, options) {
    const published = publishedChunks(await loadChunk(100, "world", cache, signal));
    const { size, keys } = resolveGrid(requestedSize, viewState, width, height, { ...options, published });
    const chunks = await Promise.all(keys.map(key => loadChunk(size, key, cache, signal)));
    while (cache.size > keys.length + SPARE_CHUNKS) cache.delete(cache.keys().next().value);
    return { size, keys, chunks };
}
