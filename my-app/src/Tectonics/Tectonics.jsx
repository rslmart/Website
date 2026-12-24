import React, {useEffect, useMemo, useRef, useState} from 'react';
import DeckGL from '@deck.gl/react';
import {MapView} from '@deck.gl/core';
import {GeoJsonLayer, LineLayer} from '@deck.gl/layers';
import {AttributionControl, Map} from 'react-map-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import LegendPanel from './LegendPanel';
import InfoPanel from './InfoPanel';
import HelpPanel from './help-panel';
import HomeButton from '../components/HomeButton';
import ControlsFab from '../components/ControlsFab';
import MobileDrawer from '../components/MobileDrawer';
import MapGlobeSwitch, {
    GLOBE_CONTROLLER,
    GLOBE_DATA_PROPS,
    GLOBE_VIEW,
    azimuthTo,
    destinationPoint,
    globeBackgroundLayers,
    subdivideSegments,
    toGlobeViewState,
    toMapViewState,
} from '../components/globe';
import useViewport from '../hooks/useViewport';
import useThemeTokens, {cssColorToRgba} from '../hooks/useThemeTokens';
import {isolateMapControls} from '../hooks/mapControls';
import {
    CATEGORIES,
    STEP_CLASS_LABEL,
    TOOTH_LENGTH_PX,
    TOOTH_SPACING_PX,
    categoryForStepClass,
    colorForStepClass,
} from './constants';
import {fromColumnar} from './boundaries.mjs';

// PB2002 data prepared by src/Tectonics/data/build.mjs and served gzipped from
// public/. Fetched and gunzipped at runtime, matching the Hurricane page.
const dataUrl = (name) => process.env.PUBLIC_URL + '/tectonics/' + name;

const loadGz = async (name) => {
    const response = await fetch(dataUrl(name));
    if (!response.ok) {
        throw new Error(`Failed to load ${name} (${response.status})`);
    }
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const isGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    let text;
    if (isGzip && typeof DecompressionStream !== 'undefined') {
        const stream = new Response(buffer).body.pipeThrough(new DecompressionStream('gzip'));
        text = await new Response(stream).text();
    } else {
        text = new TextDecoder().decode(bytes);
    }
    return JSON.parse(text);
};

// Desktop and landscape keep this zoom. A 390px-wide phone at zoom 1.6 shows
// about 90° of longitude (360 × width / (512 × 2^zoom)).
export const DESKTOP_ZOOM = 1.6;
// deck.gl / mapbox Web Mercator world size at zoom 0.
export const MERCATOR_TILE_SIZE = 512;
// The Mapbox basemap never zooms out past filling the screen's height. The
// controller's default normalize keeps the plates to the same limit, so the
// two stay lined up.
export const MAP_CONTROLLER = {maxZoom: 20};

// .controls-fab is 48×48 and 16px from the right (global.css). This inset
// leaves that column, plus a 12px gap, clear of the plate sheet.
export const PLATE_SHEET_RIGHT_INSET =
    'calc(16px + 48px + 12px + env(safe-area-inset-right, 0px))';

export const MAPBOX_TOKEN_MESSAGE =
    'Map tiles are unavailable. The Mapbox access token is missing or invalid.';

// The shared landscape rule sets the drawer to 96dvh, so it covers the map.
// Keep this page's drawer in the bottom 46% and let taps pass through to the
// map above it. MobileDrawer.jsx itself is unchanged.
export const TECTONICS_LAYOUT_CSS = `
@media (max-width: 900px) and (max-height: 480px) {
  .tectonics-page .mobile-drawer-overlay {
    top: 54dvh;
    background: transparent;
    pointer-events: none;
  }
  .tectonics-page .mobile-drawer {
    max-height: 100%;
    pointer-events: auto;
  }
}
`;

export function isPhonePortrait(width, height) {
    return width > 0 && width <= 768 && height > width;
}

/** Degrees of longitude across `width` CSS pixels at `zoom`. Pitch and bearing are 0. */
export function longitudeSpanDegrees(width, zoom) {
    if (!(width > 0) || !Number.isFinite(zoom)) return 0;
    return (360 * width) / (MERCATOR_TILE_SIZE * 2 ** zoom);
}

export function defaultViewState(width, height) {
    // Widest zoom the basemap allows. Only the equator can be centred there.
    const fill = height > 0 ? Math.log2(height / MERCATOR_TILE_SIZE) : 0;
    const widest = isPhonePortrait(width, height) || fill > DESKTOP_ZOOM;
    return {longitude: 150, latitude: widest ? 0 : 5, zoom: widest ? fill : DESKTOP_ZOOM, pitch: 0, bearing: 0};
}

// Missing token, or a Mapbox error that is the token being rejected.
export function mapboxTokenFailed(token, error) {
    if (token == null || String(token).trim() === '') return true;
    if (!error) return false;
    const status = error.status ?? error.error?.status;
    const message = `${error.message || ''} ${error.error?.message || ''}`;
    return status === 401 || status === 403
        || /access token|unauthorized|not authorized|invalid token/i.test(message);
}

const readWindowSize = () => (
    typeof window === 'undefined'
        ? {width: 0, height: 0}
        : {width: window.innerWidth, height: window.innerHeight}
);

// Basemap per site theme. v10, not v11: the v11 styles use fog/globe
// properties that mapbox-gl 2.8.2 rejects (console errors, and the switch to
// dark silently failed in the Conductor's check with a token, 2026-11-17).
// Moving to v11 needs a mapbox-gl upgrade. Pinned to Web Mercator below,
// because deck.gl's MapView draws in Web Mercator.
export const MAP_STYLES = {
    light: 'mapbox://styles/mapbox/light-v10',
    dark: 'mapbox://styles/mapbox/dark-v10',
};

const BOUNDARY_WIDTH = 2.5;
const BOUNDARY_MIN_WIDTH = 1.5;
// Lines are about 2px wide. This extra radius makes a boundary hittable when
// the pointer is a few pixels off the stroke.
export const BOUNDARY_PICKING_RADIUS = 5;
const TOOTH_WIDTH = 1.5;

// Draw the deck.gl layers on every world copy the basemap shows. The default
// view is centred on the Pacific (longitude 150), so the Americas and the
// eastern Pacific sit on the copy east of the antimeridian.
const MAP_VIEW = new MapView({repeat: true});

const DEFAULT_VISIBILITY = {
    convergent: true,
    ridge: true,
    transform: true,
    subduction: true,
    orogens: true,
    plates: true,
    velocity: false,
};

// Screen size, so an arrow stays readable at the default zoom and when zoomed
// in. Slower than the floor and faster than the cap share those lengths.
export const VELOCITY_ARROW_MIN_PX = 16;
export const VELOCITY_ARROW_MAX_PX = 48;
export const VELOCITY_ARROW_OFFSET_PX = 12;
// 0.8 px per mm/yr: a 30 mm/yr arrow is 24 px and anything past 60 mm/yr caps.
// The legend states the 16–48 px clamp in these same units (20–60 mm/yr).
export const VELOCITY_ARROW_PX_PER_MM_YR = 0.8;
export const VELOCITY_SCALE = {
    minPx: VELOCITY_ARROW_MIN_PX,
    maxPx: VELOCITY_ARROW_MAX_PX,
    minMmYr: VELOCITY_ARROW_MIN_PX / VELOCITY_ARROW_PX_PER_MM_YR,
    maxMmYr: VELOCITY_ARROW_MAX_PX / VELOCITY_ARROW_PX_PER_MM_YR,
};
const VELOCITY_BARB_FRAC = 0.3;
const VELOCITY_BARB_ANGLE = (25 * Math.PI) / 180;

export function velocityArrowLengthPx(speed) {
    const px = Math.abs(Number(speed) || 0) * VELOCITY_ARROW_PX_PER_MM_YR;
    return Math.min(VELOCITY_ARROW_MAX_PX, Math.max(VELOCITY_ARROW_MIN_PX, px));
}

export function mercatorLatitudeDegreesPerPixel(zoom) {
    return 360 / (MERCATOR_TILE_SIZE * 2 ** zoom);
}

// A plain object: this module imports Map from react-map-gl.
function plateLabels(plates) {
    const names = {};
    for (const feature of plates?.features ?? []) {
        const code = feature?.properties?.Code;
        const name = feature?.properties?.PlateName;
        if (code && name) names[code] = name;
    }
    return names;
}

function splitPlateBound(plateBound) {
    const parts = String(plateBound ?? '').split(/[-\\/]/);
    if (parts.length < 2 || parts[0] === '' || parts[1] === '') return null;
    return parts;
}

function namedPair(plateBound, plates) {
    const parts = splitPlateBound(plateBound);
    if (!parts) return null;
    const names = plateLabels(plates);
    const label = (code) => names[code] || code;
    return [label(parts[0]), label(parts[1])];
}

// "Pacific relative to Australia": the left plate of plateBound, then the right.
export function velocityReference(plateBound, plates) {
    const pair = namedPair(plateBound, plates);
    if (!pair) return String(plateBound ?? '');
    return `${pair[0]} relative to ${pair[1]}`;
}

// Full names in boundary order: left plate, then right plate.
export function platePairLabel(plateBound, plates) {
    const pair = namedPair(plateBound, plates);
    if (!pair) return String(plateBound ?? '');
    return `${pair[0]} (left), ${pair[1]} (right)`;
}

function formatMmYr(value) {
    const rounded = Math.round(Math.abs(value) * 100) / 100;
    return `${rounded} mm/yr`;
}

// VELOCITYDI is positive when the plates move apart and negative when they
// converge. VELOCITYRI is the right-lateral slip; negative is left-lateral.
export function motionLines(divergence, rightLateral) {
    const lines = [];
    if (typeof divergence === 'number' && Number.isFinite(divergence)) {
        lines.push(divergence < 0
            ? `Convergence: ${formatMmYr(divergence)}`
            : `Divergence: ${formatMmYr(divergence)}`);
    }
    if (typeof rightLateral === 'number' && Number.isFinite(rightLateral)) {
        if (rightLateral < 0) lines.push(`Left-lateral slip: ${formatMmYr(rightLateral)}`);
        else if (rightLateral > 0) lines.push(`Right-lateral slip: ${formatMmYr(rightLateral)}`);
        else lines.push('Slip: 0 mm/yr');
    }
    return lines;
}

// Longitude offsets are divided by cos(latitude). The flat map floors it, as
// Web Mercator ends at 85 degrees; the globe shows the poles.
const MAP_MIN_COS = 0.2;
const GLOBE_MIN_COS = 0.01;

// Shaft plus two barbs. The whole arrow is shifted to the left of the step
// (left of stepAzimuth, looking from the step start toward its end), which is
// the left plate's side. Length is in pixels at `zoom`.
export function buildVelocityArrows(points, zoom = DESKTOP_ZOOM, plates, {globe = false} = {}) {
    const z = Number.isFinite(zoom) ? zoom : DESKTOP_ZOOM;
    const degPerPxLat = mercatorLatitudeDegreesPerPixel(z);
    const segments = [];
    for (const p of points ?? []) {
        const cosLat = Math.max(Math.cos((p.lat * Math.PI) / 180), MAP_MIN_COS);
        // On the globe, arrows follow great circles so they hold their shape at the poles.
        const move = (point, azimuth, degrees) => (globe
            ? destinationPoint(point, azimuth, degrees)
            : [point[0] + (Math.sin(azimuth) * degrees) / cosLat, point[1] + Math.cos(azimuth) * degrees]);
        let from = [p.lon, p.lat];
        let az = (p.azimuthDeg * Math.PI) / 180;
        if (Number.isFinite(p.stepAzimuth)) {
            const left = ((p.stepAzimuth - 90) * Math.PI) / 180;
            from = move(from, left, VELOCITY_ARROW_OFFSET_PX * degPerPxLat);
            // North differs at the shifted spot, a lot near a pole; turn with it.
            if (globe) az += azimuthTo(from, [p.lon, p.lat]) + Math.PI - left;
        }
        const lenDeg = velocityArrowLengthPx(p.speed) * degPerPxLat;
        const tip = move(from, az, lenDeg);
        const meta = {
            plateBound: p.plateBound,
            reference: velocityReference(p.plateBound, plates),
            speed: p.speed,
            divergence: p.divergence,
            rightLateral: p.rightLateral,
        };
        segments.push({from, to: tip, ...meta});
        const barbLen = lenDeg * VELOCITY_BARB_FRAC;
        // A great circle's bearing changes along the way, most of all near the poles.
        const back = globe ? azimuthTo(tip, from) : az + Math.PI;
        for (const bAz of [back - VELOCITY_BARB_ANGLE, back + VELOCITY_BARB_ANGLE]) {
            segments.push({from: tip, to: move(tip, bAz, barbLen), ...meta});
        }
    }
    return globe ? subdivideSegments(segments) : segments;
}

function lineParts(feature) {
    const coordinates = feature?.geometry?.coordinates;
    if (!coordinates) return [];
    return feature.geometry.type === 'MultiLineString' ? coordinates : [coordinates];
}

// East/north offset in degrees, with longitude scaled by cos(latitude) so a
// pixel length matches the Web Mercator scale used for the velocity barbs.
function eastNorth(from, to, minCos) {
    const lat = ((from[1] + to[1]) / 2) * Math.PI / 180;
    const cosLat = Math.max(Math.cos(lat), minCos);
    return {
        east: (to[0] - from[0]) * cosLat,
        north: to[1] - from[1],
    };
}

function chordsOf(part, degPerPx, minCos) {
    const chords = [];
    for (let i = 1; i < part.length; i++) {
        const from = part[i - 1];
        const to = part[i];
        const {east, north} = eastNorth(from, to, minCos);
        const px = Math.hypot(east, north) / degPerPx;
        if (px > 0) chords.push({from, to, px, east, north});
    }
    return chords;
}

function pointAlong(chord, t) {
    return [
        chord.from[0] + (chord.to[0] - chord.from[0]) * t,
        chord.from[1] + (chord.to[1] - chord.from[1]) * t,
    ];
}

// deck.gl 9 removed GeoJsonLayer getLineDashArray. Each category's dash run
// is drawn as its own line segments, and the legend swatch repeats that run.
export function buildBoundarySegments(features, zoom = DESKTOP_ZOOM, {globe = false} = {}) {
    const z = Number.isFinite(zoom) ? zoom : DESKTOP_ZOOM;
    const degPerPx = mercatorLatitudeDegreesPerPixel(z);
    const segments = [];
    for (const feature of features ?? []) {
        const stepClass = feature.properties?.stepClass;
        const category = categoryForStepClass(stepClass);
        const dash = category ? CATEGORIES[category].dash : null;
        const color = colorForStepClass(stepClass);
        for (const part of lineParts(feature)) {
            const chords = chordsOf(part, degPerPx, globe ? GLOBE_MIN_COS : MAP_MIN_COS);
            if (!dash) {
                for (const chord of chords) {
                    segments.push({
                        from: chord.from,
                        to: chord.to,
                        properties: feature.properties,
                        category,
                        color,
                    });
                }
                continue;
            }
            let chordIndex = 0;
            let consumed = 0;
            let patternIndex = 0;
            let remaining = dash[0];
            let drawing = true;
            let guard = 0;
            while (chordIndex < chords.length && guard < 100000) {
                guard += 1;
                const chord = chords[chordIndex];
                const available = chord.px - consumed;
                const take = Math.min(available, remaining);
                if (drawing && take > 0.05) {
                    segments.push({
                        from: pointAlong(chord, consumed / chord.px),
                        to: pointAlong(chord, (consumed + take) / chord.px),
                        properties: feature.properties,
                        category,
                        color,
                    });
                }
                consumed += take;
                remaining -= take;
                if (consumed >= chord.px - 1e-6) {
                    chordIndex += 1;
                    consumed = 0;
                }
                if (remaining <= 1e-6) {
                    patternIndex = (patternIndex + 1) % dash.length;
                    remaining = dash[patternIndex];
                    drawing = patternIndex % 2 === 0;
                    if (!(remaining > 0)) break;
                }
            }
        }
    }
    return segments;
}

// R: the right-hand plate subducts, so the tooth points left of travel.
// L: the left-hand plate subducts, so the tooth points right of travel.
// A null side, and any non-SUB row, grows no teeth. plateBound is not read.
export function overridingSign(subducting, stepClass) {
    if (stepClass !== 'SUB') return 0;
    if (subducting === 'R') return -1;
    if (subducting === 'L') return 1;
    return 0;
}

export function buildSubductionTeeth(features, zoom = DESKTOP_ZOOM, {globe = false} = {}) {
    const z = Number.isFinite(zoom) ? zoom : DESKTOP_ZOOM;
    const degPerPx = mercatorLatitudeDegreesPerPixel(z);
    const teeth = [];
    for (const feature of features ?? []) {
        const sign = overridingSign(feature.properties?.subducting, feature.properties?.stepClass);
        if (!sign) continue;
        for (const part of lineParts(feature)) {
            const chords = chordsOf(part, degPerPx, globe ? GLOBE_MIN_COS : MAP_MIN_COS);
            const total = chords.reduce((sum, chord) => sum + chord.px, 0);
            if (!(total > 0)) continue;
            const places = total <= TOOTH_SPACING_PX
                ? [total / 2]
                : Array.from(
                    {length: Math.floor((total - TOOTH_SPACING_PX / 2) / TOOTH_SPACING_PX) + 1},
                    (_, i) => TOOTH_SPACING_PX / 2 + i * TOOTH_SPACING_PX,
                );
            for (const distance of places) {
                let walked = 0;
                for (const chord of chords) {
                    if (walked + chord.px < distance) {
                        walked += chord.px;
                        continue;
                    }
                    const t = (distance - walked) / chord.px;
                    const [lon, lat] = pointAlong(chord, t);
                    const az = Math.atan2(chord.east, chord.north);
                    const toothAz = az + sign * (Math.PI / 2);
                    const lenDeg = TOOTH_LENGTH_PX * degPerPx;
                    const cosLat = Math.max(Math.cos((lat * Math.PI) / 180), MAP_MIN_COS);
                    teeth.push({
                        from: [lon, lat],
                        to: globe
                            ? destinationPoint([lon, lat], toothAz, lenDeg)
                            : [
                                lon + (Math.sin(toothAz) * lenDeg) / cosLat,
                                lat + Math.cos(toothAz) * lenDeg,
                            ],
                        properties: feature.properties,
                        color: colorForStepClass('SUB'),
                    });
                    break;
                }
            }
        }
    }
    return teeth;
}

function tooltipModel(info, plates) {
    const object = info?.object;
    const layer = info?.layer;
    if (!object || !layer) return null;
    if (layer.id === 'boundaries') {
        const p = object.properties;
        return {
            title: STEP_CLASS_LABEL[p.stepClass] || p.stepClass,
            lines: [
                `Plates: ${platePairLabel(p.plateBound, plates)}`,
                `Relative velocity: ${p.velocity} mm/yr`,
                ...motionLines(p.divergence, p.rightLateral),
            ],
        };
    }
    if (layer.id === 'plates') {
        const p = object.properties;
        return {title: p.PlateName, lines: [p.Code]};
    }
    if (layer.id === 'velocity') {
        const speed = object.speed;
        return {
            title: object.reference || platePairLabel(object.plateBound, plates),
            lines: [
                ...(Number.isFinite(speed) ? [`Relative velocity: ${speed} mm/yr`] : []),
                ...motionLines(object.divergence, object.rightLateral),
            ],
        };
    }
    return null;
}

function Tectonics() {
    const rootRef = useRef(null);
    const userMovedRef = useRef(false);
    // The view state below is in whichever units `mode` uses; the ref lets the
    // resize refit, set up once, convert to them.
    const [mode, setMode] = useState('map');
    const modeRef = useRef(mode);
    const globe = mode === 'globe';
    const [measured, setMeasured] = useState(readWindowSize);
    const [viewState, setViewState] = useState(() => {
        const {width, height} = readWindowSize();
        return defaultViewState(width, height);
    });
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [mapError, setMapError] = useState(null);
    const [visibility, setVisibility] = useState(DEFAULT_VISIBILITY);
    const [selectedPlate, setSelectedPlate] = useState(null);
    const [tapTip, setTapTip] = useState(null);
    const [legendOpen, setLegendOpen] = useState(true);
    const [controlsDrawerOpen, setControlsDrawerOpen] = useState(false);
    const [helpOpen, setHelpOpen] = useState(false);
    const { isMobile } = useViewport();
    const tokenFailed = mapboxTokenFailed(import.meta.env.VITE_MAPBOX_TOKEN, mapError);
    const {theme, tokens} = useThemeTokens(['--map-ink']);
    const ink = tokens['--map-ink'];

    // Refit until the user pans or zooms, so a resize into phone portrait
    // (and the preview viewport) lands on the wide view.
    useEffect(() => {
        const root = rootRef.current;
        if (!root) return undefined;
        const fit = () => {
            if (userMovedRef.current) return;
            const width = root.clientWidth;
            const height = root.clientHeight;
            if (width < 1 || height < 1) return;
            const fitted = defaultViewState(width, height);
            const next = modeRef.current === 'globe' ? toGlobeViewState(fitted) : fitted;
            setMeasured({width, height});
            setViewState((prev) => (
                prev.zoom === next.zoom && prev.longitude === next.longitude && prev.latitude === next.latitude
                    ? prev
                    : next
            ));
        };
        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(root);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const [plates, boundaryFile, orogens, velocity] = await Promise.all([
                    loadGz('plates.json.gz'),
                    loadGz('boundaries.json.gz'),
                    loadGz('orogens.json.gz'),
                    loadGz('velocity.json.gz'),
                ]);
                if (cancelled) return;
                // boundaries.json.gz is columnar. A FeatureCollection is left as-is.
                setData({plates, boundaries: fromColumnar(boundaryFile), orogens, velocity});
                setLoading(false);
            } catch (error) {
                console.error(error);
                if (cancelled) return;
                setLoadError(error.message);
                setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const toggle = (key) => setVisibility((prev) => ({...prev, [key]: !prev[key]}));

    // Boundaries filtered to the currently-visible categories.
    const visibleBoundaries = useMemo(() => {
        if (!data) return null;
        return {
            type: 'FeatureCollection',
            features: data.boundaries.features.filter((f) => {
                const cat = categoryForStepClass(f.properties.stepClass);
                return cat && visibility[cat];
            }),
        };
    }, [data, visibility]);

    const boundarySegments = useMemo(
        () => buildBoundarySegments(visibleBoundaries?.features, viewState.zoom, {globe}),
        [visibleBoundaries, viewState.zoom, globe],
    );
    const subductionTeeth = useMemo(
        () => buildSubductionTeeth(visibleBoundaries?.features, viewState.zoom, {globe}),
        [visibleBoundaries, viewState.zoom, globe],
    );

    const velocityArrows = useMemo(
        () => (data && visibility.velocity ? buildVelocityArrows(data.velocity, viewState.zoom, data.plates, {globe}) : []),
        [data, visibility.velocity, viewState.zoom, globe],
    );

    const background = useMemo(() => (globe ? globeBackgroundLayers(theme) : []), [globe, theme]);

    const layers = useMemo(() => {
        if (!data) return background;
        const out = [...background];
        const onGlobe = globe ? GLOBE_DATA_PROPS : {};

        if (visibility.plates) {
            out.push(
                new GeoJsonLayer({
                    id: 'plates',
                    ...onGlobe,
                    data: data.plates,
                    // No outline: the plate rings include artificial edges on
                    // lon ±180 and along the poles (a visible seam), and the
                    // boundaries layer already draws every real plate edge.
                    // The selected plate shows by fill.
                    stroked: false,
                    filled: true,
                    getFillColor: (f) =>
                        selectedPlate && f.properties.Code === selectedPlate.Code
                            ? [52, 120, 219, 60]
                            : [255, 255, 255, 8],
                    pickable: true,
                    autoHighlight: true,
                    highlightColor: [52, 120, 219, 40],
                    wrapLongitude: true,
                    onClick: (info) => setSelectedPlate(info.object ? info.object.properties : null),
                    updateTriggers: {getFillColor: [selectedPlate]},
                })
            );
        }

        if (visibility.orogens) {
            out.push(
                new GeoJsonLayer({
                    id: 'orogens',
                    ...onGlobe,
                    data: data.orogens,
                    // Belts cut at lon ±180 would outline the cut, a seam on the globe.
                    stroked: !globe,
                    filled: true,
                    getFillColor: [150, 140, 120, 70],
                    getLineColor: [150, 140, 120, 130],
                    getLineWidth: 1,
                    lineWidthUnits: 'pixels',
                    wrapLongitude: true,
                    pickable: false,
                })
            );
        }

        if (visibility.velocity) {
            out.push(
                new LineLayer({
                    id: 'velocity',
                    ...onGlobe,
                    data: velocityArrows,
                    getSourcePosition: (d) => d.from,
                    getTargetPosition: (d) => d.to,
                    getColor: cssColorToRgba(ink, 200, [40, 40, 40, 200]),
                    getWidth: 1.2,
                    widthUnits: 'pixels',
                    wrapLongitude: !globe,
                    pickable: true,
                })
            );
        }

        out.push(
            new LineLayer({
                id: 'boundaries',
                ...onGlobe,
                data: boundarySegments,
                getSourcePosition: (d) => d.from,
                getTargetPosition: (d) => d.to,
                getColor: (d) => d.color,
                getWidth: BOUNDARY_WIDTH,
                widthUnits: 'pixels',
                widthMinPixels: BOUNDARY_MIN_WIDTH,
                wrapLongitude: !globe,
                pickable: true,
                pickingRadius: BOUNDARY_PICKING_RADIUS,
                autoHighlight: true,
                // Hover highlight: dark on the light map, light on the dark one.
                highlightColor: cssColorToRgba(ink, 200, [255, 255, 255, 200]),
            })
        );

        if (subductionTeeth.length > 0) {
            out.push(
                new LineLayer({
                    id: 'subduction-teeth',
                    ...onGlobe,
                    data: subductionTeeth,
                    getSourcePosition: (d) => d.from,
                    getTargetPosition: (d) => d.to,
                    getColor: (d) => d.color,
                    getWidth: TOOTH_WIDTH,
                    widthUnits: 'pixels',
                    wrapLongitude: !globe,
                    pickable: false,
                })
            );
        }

        return out;
    }, [data, visibility, boundarySegments, subductionTeeth, velocityArrows, selectedPlate, ink, globe, background]);

    // deck.gl applies this inline to its tooltip <div>, so var() works.
    const TOOLTIP_STYLE = {
        fontSize: '12px',
        backgroundColor: 'var(--color-surface)',
        color: 'var(--color-text)',
        border: '1px solid var(--color-border-strong)',
        borderRadius: 'var(--radius-sm)',
        boxShadow: 'var(--shadow-panel)',
    };

    // Hover tooltips stick after a tap (no pointer leave). Phones use a
    // click tooltip with an explicit dismiss instead.
    const getTooltip = (info) => {
        if (isMobile) return null;
        const model = tooltipModel(info, data?.plates);
        if (!model) return null;
        if (info.layer.id === 'plates') {
            return {
                html: `<div><b>${model.title}</b> (${model.lines[0]})</div>`,
                style: TOOLTIP_STYLE,
            };
        }
        return {
            html: `<div><b>${model.title}</b><br/>${model.lines.join('<br/>')}</div>`,
            style: TOOLTIP_STYLE,
        };
    };

    const onMapClick = (info) => {
        if (!isMobile) return;
        const model = tooltipModel(info, data?.plates);
        setTapTip((current) => {
            if (!model) return null;
            if (current && current.object === info.object && current.layerId === info.layer.id) return null;
            return {...model, object: info.object, layerId: info.layer.id, x: info.x, y: info.y};
        });
    };

    const onViewStateChange = ({viewState: vs, interactionState}) => {
        const interacting = Boolean(
            interactionState?.isDragging || interactionState?.isPanning
            || interactionState?.isZooming || interactionState?.isRotating
        );
        if (interacting) {
            userMovedRef.current = true;
            setTapTip(null);
        }
        setViewState(vs);
    };

    // Keeps the plate, the layer choices and the place in view.
    const switchMode = (next) => {
        // `measured` stops updating once the user has moved the view.
        const height = rootRef.current.clientHeight || measured.height;
        modeRef.current = next;
        setMode(next);
        setViewState((prev) => (
            next === 'globe' ? toGlobeViewState(prev) : toMapViewState(prev, height)
        ));
        setTapTip(null);
    };

    const onMapError = (event) => {
        const error = event?.error || event;
        if (mapboxTokenFailed(import.meta.env.VITE_MAPBOX_TOKEN, error)) setMapError(error);
    };

    const longitudeSpan = longitudeSpanDegrees(measured.width, viewState.zoom);

    return (
        <div
            ref={rootRef}
            className="tectonics-page mobile-dvh"
            data-view-mode={mode}
            data-view-zoom={viewState.zoom}
            data-longitude-span={longitudeSpan.toFixed(2)}
            style={{width: '100vw', height: '100vh'}}
        >
            <style>{TECTONICS_LAYOUT_CSS}</style>
            <HomeButton />
            <HelpPanel
                open={helpOpen}
                onOpen={() => setHelpOpen(true)}
                onClose={() => setHelpOpen(false)}
                fabPosition={isMobile ? { top: 12, right: 12 } : { top: 16, left: 112 }}
            />
            <MapGlobeSwitch mode={mode} onChange={switchMode} isMobile={isMobile} />
            {/* Remounted per mode: deck.gl mis-draws when the view type changes in place. */}
            <DeckGL
                key={mode}
                views={globe ? GLOBE_VIEW : MAP_VIEW}
                viewState={viewState}
                controller={globe ? GLOBE_CONTROLLER : MAP_CONTROLLER}
                onViewStateChange={onViewStateChange}
                onClick={onMapClick}
                layers={layers}
                getTooltip={getTooltip}
            >
                {!globe && (
                    <Map
                        reuseMaps
                        mapboxAccessToken={import.meta.env.VITE_MAPBOX_TOKEN}
                        mapStyle={MAP_STYLES[theme]}
                        projection="mercator"
                        attributionControl={false}
                        onLoad={isolateMapControls}
                        onError={onMapError}
                    >
                        {/* On phones the Controls button covers the bottom-right
                            corner, so the attribution moves beside the logo. */}
                        <AttributionControl
                            key={isMobile ? 'mobile' : 'desktop'}
                            position={isMobile ? 'bottom-left' : 'bottom-right'}
                            compact={isMobile ? false : undefined}
                        />
                    </Map>
                )}
            </DeckGL>

            {tokenFailed && !globe && (
                <div
                    role="status"
                    style={{
                        position: 'absolute',
                        top: 68,
                        left: '50%',
                        transform: 'translateX(-50%)',
                        maxWidth: 'calc(100% - 32px)',
                        backgroundColor: 'var(--color-surface)',
                        color: 'var(--color-text)',
                        border: '1px solid var(--color-border-strong)',
                        boxShadow: 'var(--shadow-panel)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '10px 14px',
                        fontSize: '14px',
                        lineHeight: 1.4,
                        textAlign: 'center',
                        zIndex: 10002,
                    }}
                >
                    {MAPBOX_TOKEN_MESSAGE}
                </div>
            )}

            {isMobile && tapTip && (
                <div
                    role="tooltip"
                    style={{
                        position: 'absolute',
                        left: tapTip.x ?? 0,
                        top: tapTip.y ?? 0,
                        transform: 'translate(-50%, calc(-100% - 12px))',
                        zIndex: 10002,
                        pointerEvents: 'auto',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                        ...TOOLTIP_STYLE,
                    }}
                >
                    <div>
                        <b>{tapTip.title}</b>
                        {tapTip.layerId === 'plates'
                            ? ` (${tapTip.lines[0]})`
                            : tapTip.lines.map((line) => <div key={line}>{line}</div>)}
                    </div>
                    <button
                        type="button"
                        aria-label="Dismiss tooltip"
                        onClick={() => setTapTip(null)}
                        style={{
                            border: 'none',
                            background: 'none',
                            color: 'inherit',
                            fontSize: 20,
                            lineHeight: 1,
                            cursor: 'pointer',
                            padding: '0 2px',
                        }}
                    >
                        ×
                    </button>
                </div>
            )}

            {(loading || loadError) && (
                <div
                    style={{
                        position: 'absolute',
                        top: '50%',
                        left: '50%',
                        transform: 'translate(-50%, -50%)',
                        backgroundColor: 'var(--color-surface)',
                        boxShadow: 'var(--shadow-panel)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '12px 20px',
                        fontSize: '14px',
                        color: loadError ? 'var(--color-danger)' : 'var(--color-text-muted)',
                        zIndex: 9999,
                    }}
                >
                    {loadError
                        ? `Could not load tectonic data: ${loadError}`
                        : 'Loading tectonic plate data…'}
                </div>
            )}

            {selectedPlate && (
                isMobile ? (
                    <div className="mobile-sheet" style={{right: PLATE_SHEET_RIGHT_INSET}}>
                        <div className="mobile-sheet-header">
                            <button
                                type="button"
                                className="mobile-sheet-close"
                                onClick={() => setSelectedPlate(null)}
                                aria-label="Close"
                            >
                                &times;
                            </button>
                        </div>
                        <InfoPanel embedded plate={selectedPlate} onClose={() => setSelectedPlate(null)} />
                    </div>
                ) : (
                    <InfoPanel plate={selectedPlate} onClose={() => setSelectedPlate(null)} />
                )
            )}

            {!isMobile && (
                <LegendPanel
                    open={legendOpen}
                    globe={globe}
                    categories={CATEGORIES}
                    velocityScale={VELOCITY_SCALE}
                    visibility={visibility}
                    onToggle={toggle}
                    togglePanel={() => setLegendOpen((prev) => !prev)}
                />
            )}

            {isMobile && (
                <ControlsFab onClick={() => setControlsDrawerOpen(true)} />
            )}
            {isMobile && (
                <MobileDrawer
                    open={controlsDrawerOpen}
                    onClose={() => setControlsDrawerOpen(false)}
                    title="Layers & legend"
                >
                    <LegendPanel
                        embedded
                        globe={globe}
                        categories={CATEGORIES}
                        velocityScale={VELOCITY_SCALE}
                        visibility={visibility}
                        onToggle={toggle}
                    />
                </MobileDrawer>
            )}
        </div>
    );
}

export default Tectonics;
