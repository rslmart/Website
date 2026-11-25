import React, { useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { IconLayer, LineLayer } from "@deck.gl/layers";
import { AttributionControl, Map } from "react-map-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import HomeButton from "../components/HomeButton";
import { isolateMapControls } from "../hooks/mapControls";
import { prepareFrame, predictStation } from "./harmonics.mjs";
import "./tides.css";

/*
 * /Tides - US tidal-current arrows (slice 1).
 *
 * Every NOAA CO-OPS harmonic current station (fetched offline into
 * public/tides/, see pipeline/) is drawn as an arrow whose direction and
 * speed are the client-side harmonic sum at one absolute UTC instant. A
 * single UTC date/time control drives the arrows; the tide-phase readout is
 * display only. CO-OPS attribution is rendered in the info panel.
 */

const STATIONS_URL = process.env.PUBLIC_URL + "/tides/stations.json.gz";
const INITIAL_VIEW = {
    longitude: -98,
    latitude: 38,
    zoom: 4.4,
    minZoom: 2.8,
    maxZoom: 13,
    pitch: 0,
    bearing: 0,
    maxPitch: 0,
};
const MAP_STYLE = "mapbox://styles/mapbox/dark-v9";
const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN;

/** Sim minutes per real second at each playback speed. */
const PLAY_SPEEDS = [
    { label: "15 min/s", minutesPerSecond: 15 },
    { label: "1 h/s", minutesPerSecond: 60 },
    { label: "3 h/s", minutesPerSecond: 180 },
];

/** Arrow geometry: knots -> km length. kmPerKnot grows with zoom so arrows
 * stay legible; capped so they never sprawl across the map. */
export function kmPerKnot(zoom) {
    return Math.min(30, Math.max(0.8, 3 * 2 ** (zoom - 5)));
}

/** Speed color ramp, knots -> rgb. 0 kn still-blue, 6+ kn red. */
export function colorForSpeed(kn) {
    const t = Math.min(1, Math.max(0, kn / 6));
    const stops = [
        [8, 81, 156],
        [43, 140, 190],
        [101, 189, 180],
        [253, 200, 120],
        [240, 90, 60],
        [200, 30, 40],
    ];
    const x = t * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(x));
    const f = x - i;
    const c = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
    return [...c, 235];
}

/** datetime-local value <-> UTC ms. The control reads and writes UTC, labeled as such. */
export function msToUtcInput(ms) {
    const d = new Date(ms);
    const p = (n, w = 2) => String(n).padStart(w, "0");
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function utcInputToMs(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value ?? "");
    if (!m) return null;
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    return Number.isNaN(ms) ? null : ms;
}

export function formatUtc(ms) {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/** One arrow record for a station at a prepared harmonic frame. */
export function arrowForStation(station, frame, zoom) {
    const current = predictStation(station, frame);
    const km = current.speedKn * kmPerKnot(zoom);
    const rad = (current.direction * Math.PI) / 180;
    const dLat = (km * Math.cos(rad)) / 111.32;
    const dLng = (km * Math.sin(rad)) / (111.32 * Math.cos((station.lat * Math.PI) / 180));
    return {
        id: station.id,
        name: station.name,
        lng: station.lng,
        lat: station.lat,
        toLng: station.lng + dLng,
        toLat: station.lat + dLat,
        speedKn: current.speedKn,
        direction: current.direction,
        color: colorForSpeed(current.speedKn),
    };
}

async function loadStations() {
    const response = await fetch(STATIONS_URL);
    if (!response.ok) throw new Error(`Failed to load current stations (${response.status})`);
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    // Decompress ourselves unless the server already did (Content-Encoding).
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

/* Arrowhead icon: a north-pointing triangle; IconLayer's getAngle rotates it
 * clockwise from north to the current direction. */
const HEAD_ICON = {
    url: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
        '<path d="M12 3 L19 19 L12 15 L5 19 Z" fill="#fff"/></svg>',
    ),
    width: 24,
    height: 24,
    anchorY: 12,
    mask: true,
};

const MIN_DRAW_KN = 0.05;

export default function Tides() {
    const [timeMs, setTimeMs] = useState(() => Date.now());
    const [playing, setPlaying] = useState(false);
    const [playIndex, setPlayIndex] = useState(1);
    const [result, setResult] = useState(null); // {stations, meta} | {error}
    const [viewState, setViewState] = useState(INITIAL_VIEW);
    const [hovered, setHovered] = useState(null);
    const rafRef = useRef(null);
    const lastTickRef = useRef(null);

    useEffect(() => {
        let cancelled = false;
        loadStations().then(
            (data) => {
                if (!cancelled) setResult({ stations: data.stations, meta: data.meta });
            },
            () => {
                if (!cancelled) setResult({ error: true });
            },
        );
        return () => {
            cancelled = true;
        };
    }, []);

    /* Playback: advance the absolute UTC instant each frame. */
    useEffect(() => {
        if (!playing) {
            lastTickRef.current = null;
            return undefined;
        }
        const step = (timestamp) => {
            const last = lastTickRef.current ?? timestamp;
            const dt = timestamp - last;
            if (dt > 0) {
                setTimeMs((t) => t + dt * PLAY_SPEEDS[playIndex].minutesPerSecond * 60000 / 1000);
            }
            lastTickRef.current = timestamp;
            rafRef.current = requestAnimationFrame(step);
        };
        rafRef.current = requestAnimationFrame(step);
        return () => cancelAnimationFrame(rafRef.current);
    }, [playing, playIndex]);

    const stations = result?.stations ?? [];

    /* One harmonic frame per instant; arrows for every station. */
    const { arrows, m2Argument } = useMemo(() => {
        if (!stations.length) return { arrows: [], m2Argument: null };
        const frame = prepareFrame(timeMs);
        const zoom = viewState.zoom;
        const list = [];
        for (const station of stations) {
            const arrow = arrowForStation(station, frame, zoom);
            if (arrow.speedKn >= MIN_DRAW_KN) list.push(arrow);
        }
        return { arrows: list, m2Argument: frame.m2Argument };
    }, [stations, timeMs, viewState.zoom]);

    const layers = useMemo(() => {
        if (!arrows.length) return [];
        const lineWidth = viewState.zoom > 7 ? 2 : 1;
        return [
            new LineLayer({
                id: "tide-arrows",
                data: arrows,
                getSourcePosition: (d) => [d.lng, d.lat],
                getTargetPosition: (d) => [d.toLng, d.toLat],
                getColor: (d) => d.color,
                getWidth: lineWidth,
                pickable: true,
                updateTriggers: {
                    getTargetPosition: timeMs,
                    getColor: timeMs,
                },
            }),
            new IconLayer({
                id: "tide-arrow-heads",
                data: arrows,
                getIcon: () => HEAD_ICON,
                getPosition: (d) => [d.toLng, d.toLat],
                getColor: (d) => d.color,
                getSize: 15,
                getAngle: (d) => d.direction,
                pickable: true,
                updateTriggers: {
                    getPosition: timeMs,
                    getColor: timeMs,
                    getAngle: timeMs,
                },
            }),
        ];
    }, [arrows, viewState.zoom, timeMs]);

    const hoveredArrow = hovered && arrows.find((a) => a.id === hovered.id) ? hovered : null;

    return (
        <main className="tides-page">
            <HomeButton />
            <section className="tides-map" aria-label="United States tidal currents map">
                <DeckGL
                    viewState={viewState}
                    onViewStateChange={(e) => setViewState(e.viewState)}
                    controller={{ dragRotate: false }}
                    layers={layers}
                    onHover={({ object }) => setHovered(object ?? null)}
                >
                    {MAPBOX_TOKEN && (
                        <Map
                            reuseMaps
                            mapboxAccessToken={MAPBOX_TOKEN}
                            mapStyle={MAP_STYLE}
                            attributionControl={false}
                            keyboard={false}
                            onLoad={isolateMapControls}
                        >
                            <AttributionControl position="bottom-right" />
                        </Map>
                    )}
                </DeckGL>
            </section>

            <aside className="tides-panel" aria-label="Tidal currents controls">
                <h1>Tidal currents</h1>
                {result?.error ? (
                    <p>Could not load current-station data.</p>
                ) : (
                    <>
                        <p className="tides-phase">
                            {formatUtc(timeMs)} · M2 argument {m2Argument === null ? "–" : m2Argument.toFixed(0)}°
                            <span className="tides-note"> (display only)</span>
                        </p>
                        <div className="tides-time">
                            <button type="button" onClick={() => setTimeMs(Date.now())}>Now</button>
                            <button type="button" onClick={() => setTimeMs((t) => t - 3600000)}>−1 h</button>
                            <button type="button" onClick={() => setTimeMs((t) => t + 3600000)}>+1 h</button>
                        </div>
                        <label className="tides-input">
                            Time (UTC)
                            <input
                                type="datetime-local"
                                value={msToUtcInput(timeMs)}
                                onChange={(e) => {
                                    const ms = utcInputToMs(e.target.value);
                                    if (ms !== null) setTimeMs(ms);
                                }}
                            />
                        </label>
                        <div className="tides-play">
                            <button
                                type="button"
                                aria-pressed={playing}
                                onClick={() => setPlaying((p) => !p)}
                            >
                                {playing ? "Pause" : "Play"}
                            </button>
                            <fieldset
                                className="tides-speed"
                                onChange={(e) => setPlayIndex(Number(e.target.value))}
                            >
                                <legend>Speed</legend>
                                {PLAY_SPEEDS.map((s, i) => (
                                    <label key={s.label}>
                                        <input
                                            type="radio"
                                            name="tides-speed"
                                            value={i}
                                            defaultChecked={i === playIndex}
                                        />
                                        {s.label}
                                    </label>
                                ))}
                            </fieldset>
                        </div>
                        <div className="tides-legend" aria-label="Current speed legend">
                            <span>0 kn</span>
                            <span
                                className="tides-ramp"
                                aria-hidden="true"
                                style={{ background: `linear-gradient(90deg, ${[0, 1, 2, 3, 4, 5, 6].map((k) => `rgb(${colorForSpeed(k).slice(0, 3)})`).join(",")})` }}
                            />
                            <span>6+ kn</span>
                        </div>
                        <p className="tides-hover" role="status">
                            {hoveredArrow
                                ? `${hoveredArrow.name}: ${hoveredArrow.speedKn.toFixed(2)} kn toward ${hoveredArrow.direction.toFixed(0)}°`
                                : "Hover a station for its predicted current."}
                        </p>
                        <p className="tides-count">
                            {arrows.length ? `${stations.length} CO-OPS current stations` : "Loading stations…"}
                        </p>
                        <p className="tides-attribution">
                            Harmonic constituents and current predictions:{" "}
                            <a
                                href="https://api.tidesandcurrents.noaa.gov/mdapi/prod/"
                                target="_blank"
                                rel="noreferrer"
                            >
                                NOAA NOS CO-OPS Metadata API
                            </a>
                            . Arrows are computed in your browser from the published constituents
                            {result?.meta ? ` (data fetched ${result.meta.fetched.slice(0, 10)})` : ""}.
                        </p>
                    </>
                )}
            </aside>
        </main>
    );
}
