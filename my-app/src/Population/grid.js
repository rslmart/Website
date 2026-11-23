export const GRID_SIZES = [1, 2, 5, 10, 20, 50, 100];
export const YEAR = 2020;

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

export function decodeCells({ rows, columns, counts }, size) {
    const vertices = rows.map(([west, east, lat]) =>
        Array.from({ length: columns + 1 }, (_, col) => [
            west + (east - west) * col / columns, lat,
        ])
    );

    return counts.map((count, id) => {
        const row = Math.floor(id / columns);
        const col = id % columns;
        const north = vertices[row];
        const south = vertices[row + 1];
        return {
            id,
            count,
            density: count === null ? null : count / size ** 2,
            polygon: [north[col], south[col], south[col + 1], north[col + 1]],
        };
    });
}

export async function loadCells(size, signal) {
    const response = await fetch(`${import.meta.env.BASE_URL}population/${size}km.json.gz`, { signal });
    if (!response.ok) throw new Error(`Population grid returned ${response.status}`);
    const buffer = await response.arrayBuffer();
    const [first, second] = new Uint8Array(buffer, 0, 2);
    if (first === 0x1f && second === 0x8b) {
        const stream = new Response(buffer).body.pipeThrough(new DecompressionStream("gzip"));
        return decodeCells(await new Response(stream).json(), size);
    }
    // A host can supply Content-Encoding, in which case fetch already decoded it.
    return decodeCells(JSON.parse(new TextDecoder().decode(buffer)), size);
}
