// Storm files written by data/convertIbtracsToJson.py. core.json.gz holds
// every storm with its track points as parallel arrays and no wind polygons.
// latest.json.gz holds the newest seasons (fromSeason on) in the same format,
// loads first and replaces the core for those seasons (see mergeLatest).
// polygons/<key>.json.gz holds one storm's polygons and loads when that storm
// is opened.

const OPTIONAL_COLUMNS = ["wind_source", "pressure", "max_wind_radius"];

// Production serves .json.gz as application/json with a Content-Length and no
// Content-Encoding, so the bytes arrive gzipped. vite preview adds
// Content-Encoding: gzip and the browser inflates them first. The gzip magic
// bytes (0x1f 0x8b) tell the two apart. onProgress gets the share received,
// counted only when the length is the length of these bytes.
export async function fetchJsonGz(url, onProgress) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Failed to load ${url} (${response.status})`);
    }
    const total = onProgress && !response.headers.get("content-encoding")
        ? Number(response.headers.get("content-length")) : 0;
    let received = 0;
    const counted = total && response.body ? new Response(response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
            received += chunk.byteLength;
            onProgress(Math.min(100, Math.floor(100 * received / total)));
            controller.enqueue(chunk);
        },
    }))) : response;
    const buffer = await counted.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const isGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    let text;
    if (isGzip && typeof DecompressionStream !== "undefined") {
        const stream = new Response(buffer).body.pipeThrough(new DecompressionStream("gzip"));
        text = await new Response(stream).text();
    } else {
        text = new TextDecoder().decode(bytes);
    }
    return JSON.parse(text);
}

// The storms object the page works with: keyed by storm id, each storm with
// track_points objects. year, month, hours, minutes and id are derived here
// instead of being stored. An optional column's null leaves the field out.
export function expandCore(core) {
    const storms = {};
    for (const entry of core.storms) {
        const { points, key, ...storm } = entry;
        const times = points.date_time;
        const trackPoints = new Array(times.length);
        for (let i = 0; i < times.length; i++) {
            const dateTime = times[i];
            const point = {
                id: storm.id,
                year: Number(dateTime.slice(0, 4)),
                month: Number(dateTime.slice(5, 7)),
                hours: Number(dateTime.slice(11, 13)),
                minutes: Number(dateTime.slice(14, 16)),
                date_time: dateTime,
                status: points.status[i],
                record_type: points.record_type[i],
                latitude: points.latitude[i],
                longitude: points.longitude[i],
                wind: points.wind[i],
            };
            for (const name of OPTIONAL_COLUMNS) {
                const column = points[name];
                if (column && column[i] != null) point[name] = column[i];
            }
            trackPoints[i] = point;
        }
        storm.track_points = trackPoints;
        storms[key || storm.id] = storm;
    }
    return storms;
}

// The storms once both files are in. NOAA re-issues a storm's id when it
// finalizes the track, so the latest file replaces the core for its seasons
// (fromSeason on) instead of matching storms by id. Older seasons come from
// the core. A latest file without fromSeason only wins where the ids match.
export function mergeLatest(core, latest, fromSeason) {
    if (fromSeason == null) return { ...core, ...latest };
    const merged = {};
    for (const [key, storm] of Object.entries(core)) {
        if (storm.season < fromSeason) merged[key] = storm;
    }
    return Object.assign(merged, latest);
}

// The open storm's points that have polygons, with the wind and time the
// polygon layers colour by. Empty until that storm's own file has arrived.
export function polygonPoints(storm, polygons) {
    if (!storm || !polygons || polygons.key !== storm.polygon_key) return [];
    const result = [];
    storm.track_points.forEach((point, i) => {
        const shapes = polygons.points[i];
        if (shapes) result.push({ ...shapes, wind: point.wind, date_time: point.date_time, longitude: point.longitude });
    });
    return result;
}
