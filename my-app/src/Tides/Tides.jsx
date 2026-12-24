import React, { useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { MapView } from "@deck.gl/core";
import { IconLayer, LineLayer, ScatterplotLayer } from "@deck.gl/layers";
import { AttributionControl, Map } from "react-map-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import MapGlobeSwitch, {
    azimuthTo, destinationPoint, GLOBE_CONTROLLER, GLOBE_DATA_PROPS, GLOBE_MARKER_PROPS, GLOBE_VIEW,
    globeBackgroundLayers, GlobeCredit, isNearSide, LAND_ALTITUDE, maxGlobeHeight, toGlobeViewState, toMapViewState,
} from "../components/globe";
import HomeButton from "../components/HomeButton";
import { isolateMapControls } from "../hooks/mapControls";
import { useViewport } from "../hooks/useViewport";
import { prepareFrame, predictStation } from "./harmonics.mjs";
import { colorForElevation, elevationStates } from "./elevation.mjs";
import TideSurfaceLayer from "./TideSurfaceLayer";
import "./tides.css";

/*
 * /Tides - global FES2022b tide height and US tidal-current arrows.
 *
 * One absolute UTC instant drives every layer. The custom deck.gl surface
 * samples six client-side constituent textures with the same V0+u/f harmonic
 * state as the CO-OPS arrows. No animation loop runs while paused.
 */

const DATA_URL = process.env.PUBLIC_URL + "/tides";
const STATIONS_URL = `${DATA_URL}/stations.json.gz`;
const INITIAL_VIEW = {
    longitude: -25,
    latitude: 24,
    zoom: 1.25,
    minZoom: 0,
    maxZoom: 13,
    pitch: 45,
    bearing: 0,
    maxPitch: 60,
};
const MAP_STYLE = "mapbox://styles/mapbox/dark-v9";
const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN;
const MAP_VIEW = new MapView({ repeat: true });
const TEXTURE_PARAMETERS = { addressModeU: "repeat" };

const ARROW_ALTITUDE = 12000;
/** No summed constituent height exceeds this (m), so the globe's ocean sphere
 * sits this far, exaggerated, below the surface. */
const MAX_TIDE_M = 20;
/* On the globe arrows are drawn over everything, so they can lie level with the
 * land: any height between them would shift them off the coast close in. */
const GLOBE_ARROW_PROPS = {
    ...GLOBE_DATA_PROPS,
    parameters: { depthWriteEnabled: false, depthCompare: "always" },
};
const HEAD_PX = 9;
const HEAD_ANGLE = Math.PI / 7;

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
export function arrowForStation(station, frame, zoom, globe = false) {
    const current = predictStation(station, frame);
    const km = current.speedKn * kmPerKnot(zoom);
    const rad = (current.direction * Math.PI) / 180;
    // On the globe the shaft follows a great circle, so it holds its bearing near the poles.
    const [toLng, toLat] = globe
        ? destinationPoint([station.lng, station.lat], rad, km / 111.32)
        : [
            station.lng + (km * Math.sin(rad)) / (111.32 * Math.cos((station.lat * Math.PI) / 180)),
            station.lat + (km * Math.cos(rad)) / 111.32,
        ];
    return {
        id: station.id,
        name: station.name,
        lng: station.lng,
        lat: station.lat,
        toLng,
        toLat,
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

/* Icon angles are screen angles, so on the globe each head is two lines. */
export function arrowBarbs(arrows, zoom) {
    const degrees = (HEAD_PX * 360) / (512 * 2 ** zoom);
    return arrows.flatMap((arrow) => {
        const tip = [arrow.toLng, arrow.toLat];
        const back = azimuthTo(tip, [arrow.lng, arrow.lat]);
        return [-HEAD_ANGLE, HEAD_ANGLE].map((turn) => ({
            ...arrow, from: tip, to: destinationPoint(tip, back + turn, degrees),
        }));
    });
}

export default function Tides() {
    const [timeMs, setTimeMs] = useState(() => Date.now());
    const [playing, setPlaying] = useState(false);
    const [playIndex, setPlayIndex] = useState(1);
    const [verticalExaggeration, setVerticalExaggeration] = useState(2000);
    const [surfaceVisible, setSurfaceVisible] = useState(true);
    const [result, setResult] = useState(null); // {stations, meta} | {error}
    const [viewState, setViewState] = useState(INITIAL_VIEW);
    const [hovered, setHovered] = useState(null);
    const [mode, setMode] = useState("map");
    const globe = mode === "globe";
    const mapRef = useRef(null);
    const [mapHeight, setMapHeight] = useState(window.innerHeight);
    // The flat map's tilt and zoom limits, kept while the globe is up.
    const flatView = useRef(INITIAL_VIEW);
    const { isMobile } = useViewport();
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
    const frame = useMemo(() => prepareFrame(timeMs), [timeMs]);

    const arrows = useMemo(() => {
        const list = [];
        for (const station of stations) {
            // Whole arrows go at the globe's edge: a far one's head could reach over it.
            if (globe && !isNearSide(viewState, mapHeight, [station.lng, station.lat])) continue;
            const arrow = arrowForStation(station, frame, viewState.zoom, globe);
            if (arrow.speedKn >= MIN_DRAW_KN) list.push(arrow);
        }
        return list;
        // The flat map's arrows depend on its zoom alone.
    }, [stations, frame, viewState.zoom, globe, globe && viewState.longitude, globe && viewState.latitude, mapHeight]);

    // Close in, the raised surface would reach past the globe's camera.
    const exaggeration = globe
        ? Math.min(verticalExaggeration, Math.floor(maxGlobeHeight(viewState.zoom, mapHeight) / MAX_TIDE_M))
        : verticalExaggeration;

    const oceanDepth = surfaceVisible ? MAX_TIDE_M * verticalExaggeration : 0;
    const [ocean, land] = useMemo(() => (globe
        // Dark in both themes, like the flat basemap.
        ? globeBackgroundLayers("dark", { oceanAltitude: -8000 - oceanDepth, landOnTop: true })
        : []), [globe, oceanDepth]);

    const layers = useMemo(() => {
        const list = globe ? [ocean] : [];
        if (surfaceVisible) {
            const textures = Object.fromEntries(
                ["m2", "s2", "n2", "k1", "o1", "p1"].map((name) => [
                    `${name}Texture`, `${DATA_URL}/${name}-elevation.png`,
                ]),
            );
            list.push(new TideSurfaceLayer({
                id: "tide-height-surface",
                ...textures,
                maskTexture: `${DATA_URL}/ocean-mask.png`,
                textureParameters: TEXTURE_PARAMETERS,
                states: elevationStates(frame),
                verticalExaggeration: exaggeration,
                opacity: 0.9,
                pickable: false,
                globe,
                extensions: globe ? GLOBE_DATA_PROPS.extensions : [],
            }));
        }
        if (globe) list.push(land);
        if (!arrows.length) return list;
        const lineWidth = viewState.zoom > 7 ? 2 : 1;
        const onGlobe = globe ? GLOBE_ARROW_PROPS : {};
        const altitude = globe ? LAND_ALTITUDE : ARROW_ALTITUDE;
        list.push(
            new LineLayer({
                ...onGlobe,
                id: "tide-arrows",
                data: arrows,
                getSourcePosition: (d) => [d.lng, d.lat, altitude],
                getTargetPosition: (d) => [d.toLng, d.toLat, altitude],
                getColor: (d) => d.color,
                getWidth: lineWidth,
                pickable: true,
                updateTriggers: {
                    getTargetPosition: timeMs,
                    getColor: timeMs,
                },
            }),
        );
        if (globe) {
            list.push(
                new LineLayer({
                    ...onGlobe,
                    id: "tide-arrow-heads",
                    data: arrowBarbs(arrows, viewState.zoom),
                    getSourcePosition: (d) => [...d.from, altitude],
                    getTargetPosition: (d) => [...d.to, altitude],
                    getColor: (d) => d.color,
                    getWidth: lineWidth,
                    pickable: true,
                }),
                // Thin lines are hard to hover or tap; this takes the flat head's place.
                new ScatterplotLayer({
                    ...GLOBE_MARKER_PROPS,
                    id: "tide-arrow-targets",
                    data: arrows,
                    getPosition: (d) => [d.toLng, d.toLat, altitude],
                    radiusUnits: "pixels",
                    getRadius: 7,
                    getFillColor: [0, 0, 0, 0],
                    pickable: true,
                }),
            );
            return list;
        }
        list.push(
            new IconLayer({
                id: "tide-arrow-heads",
                data: arrows,
                getIcon: () => HEAD_ICON,
                getPosition: (d) => [d.toLng, d.toLat, ARROW_ALTITUDE],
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
        );
        return list;
    }, [arrows, viewState.zoom, timeMs, frame, surfaceVisible, exaggeration, globe, ocean, land]);

    const hoveredArrow = hovered ? arrows.find((a) => a.id === hovered.id) ?? null : null;

    // Keeps the time, settings, station and place.
    const switchMode = (next) => {
        setMode(next);
        if (next === "globe") {
            flatView.current = viewState;
            setViewState(toGlobeViewState(viewState));
            return;
        }
        const height = mapRef.current.clientHeight || window.innerHeight;
        const { longitude, latitude, zoom } = toMapViewState(viewState, height);
        setViewState({ ...flatView.current, longitude, latitude, zoom });
    };

    return (
        <main className="tides-page">
            <HomeButton />
            <MapGlobeSwitch mode={mode} onChange={switchMode} isMobile={isMobile} />
            <section
                ref={mapRef}
                className="tides-map"
                aria-label="Global tide height and United States tidal currents map"
                data-view-mode={mode}
                data-surface-visible={surfaceVisible}
                data-vertical-exaggeration={verticalExaggeration}
            >
                {/* Remounted per mode: deck.gl mis-draws when the view type changes in place. */}
                <DeckGL
                    key={mode}
                    views={globe ? GLOBE_VIEW : MAP_VIEW}
                    viewState={viewState}
                    onViewStateChange={(e) => setViewState(e.viewState)}
                    controller={globe ? GLOBE_CONTROLLER : { dragRotate: false }}
                    layers={layers}
                    onResize={({ height }) => setMapHeight(height)}
                    onHover={({ object }) => setHovered(object ?? null)}
                >
                    {MAPBOX_TOKEN && !globe && (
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

            <aside className="tides-panel" aria-label="Tides controls">
                <h1>Tides</h1>
                {result?.error && <p>Could not load current-station data.</p>}
                <>
                        <p className="tides-phase">
                            {formatUtc(timeMs)}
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
                        <label className="tides-toggle">
                            <input
                                type="checkbox"
                                checked={surfaceVisible}
                                onChange={(e) => setSurfaceVisible(e.target.checked)}
                            />
                            Global tide-height surface
                        </label>
                        <div className="tides-legend" aria-label="Tide height legend in meters">
                            <span>−2 m</span>
                            <span
                                className="tides-ramp"
                                aria-hidden="true"
                                style={{ background: `linear-gradient(90deg, ${[-2, -1, 0, 1, 2].map((m) => `rgb(${colorForElevation(m)})`).join(",")})` }}
                            />
                            <span>+2 m</span>
                        </div>
                        <div className="tides-legend-title">Tide height above mean sea level (m)</div>
                        <div className="tides-legend" aria-label="Current speed legend">
                            <span>0 kn</span>
                            <span
                                className="tides-ramp"
                                aria-hidden="true"
                                style={{ background: `linear-gradient(90deg, ${[0, 1, 2, 3, 4, 5, 6].map((k) => `rgb(${colorForSpeed(k).slice(0, 3)})`).join(",")})` }}
                            />
                            <span>6+ kn</span>
                        </div>
                        <div className="tides-legend-title">Current speed (knots)</div>
                        <p className="tides-hover" role="status">
                            {hoveredArrow
                                ? `${hoveredArrow.name}: ${hoveredArrow.speedKn.toFixed(2)} kn toward ${hoveredArrow.direction.toFixed(0)}°`
                                : `${isMobile ? "Tap" : "Hover over"} a station for its predicted current.`}
                        </p>
                        {globe && (
                            <div className="tides-attribution">
                                <GlobeCredit />
                                Tide heights run up to the coast from the nearest ocean cells.
                            </div>
                        )}
                        {/* Folded on phones, so the panel leaves room for the map. */}
                        <details className="tides-more" open={!isMobile}>
                        <summary>More</summary>
                        <label className="tides-input">
                            Vertical exaggeration: {verticalExaggeration}×
                            <input
                                type="range"
                                min="0"
                                max="10000"
                                step="250"
                                value={verticalExaggeration}
                                onChange={(e) => setVerticalExaggeration(Number(e.target.value))}
                            />
                            {exaggeration < verticalExaggeration && "Lowered this close in, to stay below the camera."}
                        </label>
                        <p className="tides-count">
                            {stations.length ? `${stations.length} CO-OPS current stations` : "Loading stations…"}
                        </p>
                        <p className="tides-attribution">
                            The FES2022 Tide product was funded by CNES, produced by LEGOS, NOVELTIS and CLS and made freely available by AVISO.{" "}
                            <a href="https://doi.org/10.24400/527896/A01-2024.004" target="_blank" rel="noreferrer">
                                DOI 10.24400/527896/A01-2024.004
                            </a>
                            . Global height sums six constituents; land is not extrapolated.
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
                        </details>
                </>
            </aside>
        </main>
    );
}
