/* The globe half of a page's Map / Globe switch: the deck.gl view, ocean and
   land drawn under the data, and the switch itself.

   Pages keep one view state. On the globe its `zoom` is the globe's own zoom,
   which keeps the same size wherever you turn it, so pages can size things in
   pixels from it exactly as they do on the flat map.

   A page using this:
   - renders <DeckGL key={mode}> with GLOBE_VIEW and GLOBE_CONTROLLER;
   - puts globeBackgroundLayers(theme) first, so the far side is hidden and
     cannot be picked (a pick of these layers has no `object`);
   - spreads GLOBE_DATA_PROPS into its flat data layers, and
     GLOBE_MARKER_PROPS into its scatterplots;
   - keeps straight segments short (subdivideSegments), or they cut under
     the surface. */

import * as React from 'react';
import {
    _GlobeController as GlobeController,
    _GlobeView as GlobeView,
    _GlobeViewport as GlobeViewport,
    LayerExtension,
} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';

const GLOBE_MIN_ZOOM = 0;
// deck.gl's globe turns into a flat projection above zoom 12.
const GLOBE_MAX_ZOOM = 11;
export const GLOBE_CONTROLLER = {minZoom: GLOBE_MIN_ZOOM, maxZoom: GLOBE_MAX_ZOOM};
// Degrees per tile when flat shapes are bent onto the sphere.
const GLOBE_RESOLUTION = 2;

// Straight down a column to the ground.
const COLUMN_BASE = 'normalize(geometry.position.xyz) * GLOBE_RADIUS';

/* The ocean and land sit a little below the data, so at the globe's edge a thin
   strip from just past the horizon would still show and answer the pointer.
   This drops every point the camera could not see on a bare sphere. */
class HorizonExtension extends LayerExtension {
    static extensionName = 'HorizonExtension';

    constructor({columns = false} = {}) {
        super({columns});
    }

    getShaders({opts}) {
        return {
            inject: {
                'vs:#decl': 'out float globeFront;',
                'vs:DECKGL_FILTER_GL_POSITION': `
                    vec3 fromCentre = ${opts.columns ? COLUMN_BASE : 'geometry.position.xyz'};
                    globeFront = dot(fromCentre, project.cameraPosition) - dot(fromCentre, fromCentre);`,
                'fs:#decl': 'in float globeFront;',
                'fs:#main-start': 'if (globeFront < 0.0) discard;',
            },
        };
    }
}

// Flat data must not hide other flat data; only the ocean and land below it
// (and any 3D shapes) write depth.
export const GLOBE_DATA_PROPS = {
    parameters: {depthWriteEnabled: false},
    extensions: [new HorizonExtension()],
};

// For extruded shapes: cut where their base passes the horizon, so none pokes
// up from behind the globe. They write depth, to hide each other.
export const GLOBE_COLUMN_PROPS = {
    extensions: [new HorizonExtension({columns: true})],
};

// For ScatterplotLayer. A marker turned to the viewer is hidden or shown whole,
// by its centre; one lying on the ground can poke past the globe's edge from
// the far side. Its lower half would dip into the sphere, so depth is ignored.
export const GLOBE_MARKER_PROPS = {
    billboard: true,
    parameters: {depthWriteEnabled: false, depthCompare: 'always'},
    extensions: GLOBE_DATA_PROPS.extensions,
};

const RAD = Math.PI / 180;
const MAX_LATITUDE = 85.051129;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// deck.gl enlarges its globe by 1/cos(latitude), to match Web Mercator. This
// is the zoom that undoes it.
const latitudeZoom = (latitude) => Math.log2(Math.cos(clamp(latitude, -MAX_LATITUDE, MAX_LATITUDE) * RAD));

class SteadyGlobeViewport extends GlobeViewport {
    constructor(options) {
        super({...options, zoom: (options.zoom ?? 0) + latitudeZoom(options.latitude ?? 0)});
    }
}

// Below this cosine a sideways drag would spin the globe too fast to follow.
const MIN_DRAG_COS = 0.4;

/* deck.gl 9.2's globe drag keeps the grabbed longitude and latitude under the
   pointer. Over a pole that flips the view half way round and then sticks, so
   this turns the globe by how far the pointer has moved, and zooms about the
   centre. */
const steadyState = (GlobeState) => class extends GlobeState {
    constructor(options) {
        super(options);
        this.getState().drag = options.drag;
    }

    panStart({pos}) {
        const {longitude, latitude} = this.getViewportProps();
        return this._getUpdatedState({drag: {pos, longitude, latitude}});
    }

    pan({pos, startPos}) {
        // Keyboard panning passes startPos without a panStart.
        const drag = this.getState().drag ?? {...this.getViewportProps(), pos: startPos};
        if (!drag.pos) return this;
        const degreesPerPixel = 360 / (512 * 2 ** this.getViewportProps().zoom);
        const cos = Math.max(Math.cos(drag.latitude * RAD), MIN_DRAG_COS);
        return this._getUpdatedState({
            longitude: drag.longitude - ((pos[0] - drag.pos[0]) * degreesPerPixel) / cos,
            latitude: drag.latitude + (pos[1] - drag.pos[1]) * degreesPerPixel,
        });
    }

    panEnd() {
        return this._getUpdatedState({drag: null});
    }

    zoom({scale}) {
        const from = this.getState().startZoom ?? this.getViewportProps().zoom;
        return this._getUpdatedState({zoom: from + Math.log2(scale)});
    }
};

class SteadyGlobeController extends GlobeController {
    constructor(options) {
        super(options);
        this.ControllerState = steadyState(this.ControllerState);
    }

    // Animate zooms about the centre too. Holding the pointer's place, as deck.gl
    // does, can swing the globe half way round near its edge.
    _getTransitionProps() {
        return super._getTransitionProps();
    }
}

class SteadyGlobeView extends GlobeView {
    get ControllerType() {
        return SteadyGlobeController;
    }

    getViewportType() {
        return SteadyGlobeViewport;
    }
}

export const GLOBE_VIEW = new SteadyGlobeView({resolution: GLOBE_RESOLUTION});

// Switching keeps the centre. The globe is drawn a little closer than the flat
// map, so the default views fill the screen instead of floating small in it.
export const GLOBE_ZOOM_BOOST = 0.5;
const place = ({longitude, latitude}, zoom) => ({longitude, latitude, zoom, pitch: 0, bearing: 0});

export function toGlobeViewState(mapViewState) {
    return place(mapViewState, clamp(mapViewState.zoom + GLOBE_ZOOM_BOOST, GLOBE_MIN_ZOOM, GLOBE_MAX_ZOOM));
}

// The flat map cannot show past its top and bottom edges, so to centre a far
// northern or southern place it must be zoomed in. Switching zooms in for that,
// but only this far; beyond it the centre moves as near as the map allows.
const MAX_RAISED_ZOOM = 3;

export function toMapViewState(globeViewState, height) {
    const {latitude, zoom: globeZoom} = globeViewState;
    // Share of the world map's height between the centre and its nearer edge.
    const edge = 0.5 - Math.asinh(Math.tan(Math.abs(latitude) * RAD)) / (2 * Math.PI);
    const needed = Math.log2(height / (1024 * Math.max(edge, 1e-6)));
    const zoom = Math.max(globeZoom - GLOBE_ZOOM_BOOST, Math.min(needed, MAX_RAISED_ZOOM));
    const furthest = Math.max(0, 0.5 - height / (1024 * 2 ** zoom));
    const limit = Math.atan(Math.sinh(2 * Math.PI * furthest)) / RAD;
    return place({...globeViewState, latitude: clamp(latitude, -limit, limit)}, zoom);
}

/* ---- Geometry ---- */

/** The point `degrees` of arc from [lng, lat] along `azimuth` (radians, clockwise from north). */
export function destinationPoint([lng, lat], azimuth, degrees) {
    const phi = lat * RAD;
    const arc = degrees * RAD;
    const sinPhi = Math.sin(phi) * Math.cos(arc) + Math.cos(phi) * Math.sin(arc) * Math.cos(azimuth);
    const dLng = Math.atan2(
        Math.sin(azimuth) * Math.sin(arc) * Math.cos(phi),
        Math.cos(arc) - Math.sin(phi) * sinPhi,
    );
    return [lng + dLng / RAD, Math.asin(clamp(sinPhi, -1, 1)) / RAD];
}

const toVector = ([lng, lat]) => [
    Math.cos(lat * RAD) * Math.cos(lng * RAD),
    Math.cos(lat * RAD) * Math.sin(lng * RAD),
    Math.sin(lat * RAD),
];

/** The azimuth (radians, clockwise from north) at which the great circle from `a` to `b` leaves `a`. */
export function azimuthTo(a, b) {
    const dLng = (b[0] - a[0]) * RAD;
    const phiA = a[1] * RAD;
    const phiB = b[1] * RAD;
    return Math.atan2(
        Math.sin(dLng) * Math.cos(phiB),
        Math.cos(phiA) * Math.sin(phiB) - Math.sin(phiA) * Math.cos(phiB) * Math.cos(dLng),
    );
}

// deck.gl's globe radius, in metres.
const EARTH_RADIUS = 6370972;

/** Metres from the ground to the globe's camera, which sits 1.5 screen heights up. */
export const cameraAltitude = (zoom, height) => (1.5 * height * 2 * Math.PI * EARTH_RADIUS) / (512 * 2 ** zoom);

/** The tallest a raised shape can be (metres) and stay well clear of the camera's near plane. */
export const maxGlobeHeight = (zoom, height) => cameraAltitude(zoom, height) / 2;

/** Degrees of arc from the centre of the view to the globe's edge. */
export const horizonDegrees = (zoom, height) => Math.acos(1 / (1 + cameraAltitude(zoom, height) / EARTH_RADIUS)) / RAD;

/** Whether the ground at [lng, lat] is turned towards the globe's viewer. */
export function isNearSide({longitude, latitude, zoom}, height, point) {
    const centre = toVector([longitude, latitude]);
    const cos = toVector(point).reduce((sum, value, axis) => sum + value * centre[axis], 0);
    return cos > Math.cos(horizonDegrees(zoom, height) * RAD);
}

/** Splits {from, to, ...} segments along the great circle into pieces of at most `maxDegrees`. */
export function subdivideSegments(segments, maxDegrees = GLOBE_RESOLUTION) {
    const out = [];
    for (const segment of segments) {
        const a = toVector(segment.from);
        const b = toVector(segment.to);
        const arc = Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
        const count = Math.ceil(arc / RAD / maxDegrees);
        if (!(count > 1)) {
            out.push(segment);
            continue;
        }
        let from = segment.from;
        for (let i = 1; i <= count; i++) {
            let to = segment.to;
            if (i < count) {
                const wa = Math.sin((1 - i / count) * arc);
                const wb = Math.sin((i / count) * arc);
                const [x, y, z] = [0, 1, 2].map((k) => (wa * a[k] + wb * b[k]) / Math.sin(arc));
                to = [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
            }
            out.push({...segment, from, to});
            from = to;
        }
    }
    return out;
}

/* ---- Ocean and land ---- */

// Natural Earth land with the large lakes cut out (built by
// globeLand.build.mjs): 310 KB, fetched only once a globe is drawn.
const LAND_URL = () => process.env.PUBLIC_URL + '/globe/land.json.gz';

const GLOBE_COLORS = {
    light: {ocean: [204, 210, 211], land: [236, 235, 227]},
    dark: {ocean: [21, 29, 39], land: [46, 50, 47]},
};

// Metres below the surface, so data drawn at zero stays on top even where its
// flat triangles and segments dip between vertices.
const OCEAN_ALTITUDE = -8000;
export const LAND_ALTITUDE = -5000;

const WORLD_RING = [[-180, 90], [0, 90], [180, 90], [180, -90], [0, -90], [-180, -90]];
// The same object every time, so the sphere is only built once.
const ONE_SHAPE = {length: 1};

async function fetchLand(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Failed to load ${url} (${response.status})`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // Some servers inflate the file on the way, others send it as it is.
    const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
    const body = gzipped ? new Response(bytes).body.pipeThrough(new DecompressionStream('gzip')) : bytes;
    const polygons = await new Response(body).json();
    return polygons.map((rings) => rings.map((ring) => ring.map(([lng, lat]) => [lng, lat, LAND_ALTITUDE])));
}

// Kept for the next globe. A failed load is tried again.
let land = null;
const loadLand = (url) => {
    land ??= fetchLand(url).catch((error) => {
        land = null;
        throw error;
    });
    return land;
};

// [ocean, land]. A page whose data dips below the surface lowers the ocean
// under it and, with landOnTop, draws the land after its data to clip it.
export function globeBackgroundLayers(theme, {oceanAltitude = OCEAN_ALTITUDE, landOnTop = false} = {}) {
    const colors = GLOBE_COLORS[theme] ?? GLOBE_COLORS.light;
    const ocean = WORLD_RING.map(([lng, lat]) => [lng, lat, oceanAltitude]);
    return [
        // A solid sphere in the ocean colour. It is there before the land
        // loads, and it is the layer that blocks picks through the globe.
        // Its data is a bare length, so a pick of it carries no object.
        new SolidPolygonLayer({
            id: 'globe-ocean',
            data: ONE_SHAPE,
            getPolygon: () => ocean,
            getFillColor: colors.ocean,
            updateTriggers: {getPolygon: [oceanAltitude], getFillColor: [theme]},
            pickable: true,
        }),
        new SolidPolygonLayer({
            id: 'globe-land',
            data: LAND_URL(),
            fetch: loadLand,
            getPolygon: (rings) => rings,
            getFillColor: colors.land,
            updateTriggers: {getFillColor: [theme]},
            // Over the data it cannot rely on depth to hide the far side.
            ...(landOnTop ? {...GLOBE_DATA_PROPS, parameters: {depthWriteEnabled: false, depthCompare: 'always'}} : {}),
        }),
    ];
}

/** Credit for the coastlines; show it while the globe is up. */
export function GlobeCredit() {
    return <div>Globe coastlines and lakes: made with Natural Earth.</div>;
}

/* ---- Switch ---- */

const MODES = [['map', 'Map'], ['globe', 'Globe']];

// Top-right on wide screens. On phones it sits left of a top-right help button.
export default function MapGlobeSwitch({mode, onChange, isMobile}) {
    return (
        <div
            role="group"
            aria-label="Map view"
            style={{
                position: 'absolute',
                top: isMobile ? 'calc(12px + env(safe-area-inset-top, 0px))' : 16,
                right: isMobile ? 'calc(64px + env(safe-area-inset-right, 0px))' : 16,
                zIndex: 9999,
                display: 'flex',
                gap: 2,
                padding: 2,
                backgroundColor: 'var(--color-surface)',
                border: '1px solid var(--color-border-strong)',
                borderRadius: 999,
                boxShadow: 'var(--shadow-panel)',
            }}
        >
            {MODES.map(([value, label]) => (
                <button
                    key={value}
                    type="button"
                    aria-pressed={mode === value}
                    onClick={() => {
                        if (mode !== value) onChange(value);
                    }}
                    style={{
                        border: 'none',
                        borderRadius: 999,
                        minHeight: isMobile ? 38 : 34,
                        padding: '0 14px',
                        font: 'inherit',
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: 'pointer',
                        backgroundColor: mode === value ? 'var(--color-primary)' : 'transparent',
                        color: mode === value ? 'var(--color-on-primary)' : 'var(--color-text)',
                    }}
                >
                    {label}
                </button>
            ))}
        </div>
    );
}
