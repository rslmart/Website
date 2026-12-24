import React, {Component} from 'react';
import DeckGL from '@deck.gl/react';
import {GridLayer, HeatmapLayer} from '@deck.gl/aggregation-layers';
import {BitmapLayer, LineLayer, PolygonLayer, ScatterplotLayer} from '@deck.gl/layers';
import {COORDINATE_SYSTEM, WebMercatorViewport} from '@deck.gl/core';
import {AttributionControl, Map} from 'react-map-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import FilterPanel from "./filter-panel";
import SettingsPanel from "./settings-panel";
import StormInfo from "./storm-info";
import SourcesPanel from "./sources-panel";
import HelpPanel from "./help-panel";
import HomeButton from "../components/HomeButton";
import ControlsFab from "../components/ControlsFab";
import MobileDrawer from "../components/MobileDrawer";
import MapGlobeSwitch, {
    GLOBE_CONTROLLER,
    GLOBE_DATA_PROPS,
    GLOBE_MARKER_PROPS,
    GLOBE_VIEW,
    globeBackgroundLayers,
    subdivideSegments,
    toGlobeViewState,
    toMapViewState,
} from "../components/globe";
import { withViewport } from "../hooks/useViewport";
import { isolateMapControls } from "../hooks/mapControls";
import CategoryLegend, { DENSITY_COLORS } from "./category-legend";
import { colorForWind, formatKnots, formatMillibars, statusName } from "./trackSemantics";
import { SYSTEM_STATUSES, filteredStormData, patchFilterState } from "./filterState";
import { expandCore, fetchJsonGz, mergeLatest, polygonPoints } from "./stormData";

const HELP_SEEN_KEY = "hurricaneHelpSeen";

/*
/Settings
Layers
    Trackpoint
        /Scatterplot
        /Heatmap
        //GridLayer/HexagonLayer
            /Number of points (heatmap)
            /Max Wind
            /Min Pressure
    /Storms
        /Storm display
            /Graph of storm winds/pressure
            Link to storm
        /LineLayer
        /Wind Radii
Filters
    /Basin
    /Year
    /Month
    /Wind
    /Pressure - when enabled filter out all points wihtout pressure
    /6 hour points
    //Record Type (for storms make this a list)
        According to HURDAT only the landfall identifier is really useful, all others are only included after 1989
        and at the discretion of whoever did the analysis
    /Landfall
    Latitude
        For storms
            max/min
            start/end
    Longitude
    /Status (for storms make this a list of all statuses achieved by the storm)
    Search in polygon
    Search in distance from point
    Wind Radii
 */

// The basemap stays dark in both site themes (user ruling 2026-11-17): the
// category colours are tuned against it. Still dark-v9, not dark-v11; see
// the Hurricane README (Map style).
export const MAP_STYLE = "mapbox://styles/mapbox/dark-v9";

// The shared sheet is 72dvh (88dvh on a short screen) and covers the track.
// These caps leave the upper map clear; fit padding below uses the same shares.
export function mobileSheetMaxHeight(isShort) {
    return isShort ? "36dvh" : "40dvh";
}

// Bottom inset matches the open sheet so the fitted track sits in the map above it.
// A collapsed sheet is one row. The top inset clears the home and help buttons.
export function mobileStormPadding({ isShort, collapsed, height }) {
    const fallback = isShort ? 390 : 844;
    const share = isShort ? 0.36 : 0.40;
    const bottom = collapsed ? 88 : Math.round((height > 0 ? height : fallback) * share);
    return { top: 56, right: 16, bottom, left: 16 };
}

export const PLOT_TYPES = {
    STORM: "Storm",
    SCATTER_PLOT: "Scatter Plot",
    HEATMAP: "Heatmap",
    GRID: "Grid",
    MAX_WIND_GRID: "Max Wind Grid"
};

// These draw by screen or ground distance in ways deck.gl's globe can't.
const FLAT_ONLY_PLOT_TYPES = [PLOT_TYPES.HEATMAP, PLOT_TYPES.GRID, PLOT_TYPES.MAX_WIND_GRID];

// IBTrACS basin codes (global). storm.basin is set to the storm's first basin.
export const BASINS = {
    ALL: "All",
    NA: "North Atlantic",
    EP: "East Pacific",
    WP: "West Pacific",
    NI: "North Indian",
    SI: "South Indian",
    SP: "South Pacific",
    SA: "South Atlantic"
};

// The storm dataset is IBTrACS, converted to JSON by
// src/Hurricane/data/convertIbtracsToJson.py and served gzipped from public/.
// latest.json.gz (about 60-120 KB, the newest seasons, refreshed daily by the
// lambda/ function) loads first and draws the opening map. The core (about
// 5 MB, every season) follows; the latest file replaces it for its seasons. A storm's wind polygons load when it opens.
const LATEST_URL = process.env.PUBLIC_URL + "/hurricane/latest.json.gz";
const CORE_URL = process.env.PUBLIC_URL + "/hurricane/core.json.gz";
const POLYGON_URL = process.env.PUBLIC_URL + "/hurricane/polygons/";
const META_URL = process.env.PUBLIC_URL + "/hurricane/meta.json";
const GRIDSAT_URL = process.env.PUBLIC_URL + "/hurricane/gridsat/frames.json";

// Sandy, Matthew, Hugo, and Melissa keep their committed local frames.
// Every other storm computes the same 301 by 301 window as catalog_bounds
// in data/buildGridsatWindow.py and requests one JPEG. A missing object
// drops the layer. No catalog frame list is loaded.
const GRIDSAT_LOCAL_SIDS = new Set([
    "2012296N14283",
    "2016273N13300",
    "1989254N13340",
    "2025294N14290",
]);
const GRIDSAT_CATALOG = "https://makoa.link/hurricane-gridsat/";
const GRIDSAT_WINDOW = 301;
const GRIDSAT_CELL = 0.07;
const GRIDSAT_LAT0 = -70;
const GRIDSAT_LON0 = -180;
const GRIDSAT_NLAT = 2000;
const GRIDSAT_NLON = 5143;

function wrapLon(lon) {
    return ((lon + 180) % 360 + 360) % 360 - 180;
}

function mercY(latDeg) {
    const phi = latDeg * Math.PI / 180;
    return Math.log(Math.tan(Math.PI / 4 + phi / 2));
}

function invMercY(y) {
    return (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * (180 / Math.PI);
}

function nearestIndex(origin, value, step, size, wrap) {
    const raw = (value - origin) / step;
    const lower = Math.floor(raw);
    const at = (index) => origin + index * step;
    const index = Math.abs(value - at(lower)) <= Math.abs(value - at(lower + 1)) ? lower : lower + 1;
    if (wrap) return ((index % size) + size) % size;
    if (index < 0) return 0;
    if (index >= size) return size - 1;
    return index;
}

function catalogBounds(lat, lon) {
    if (Math.abs(lat) > 70) return null;
    const wrapped = wrapLon(lon);
    const i = nearestIndex(GRIDSAT_LAT0, lat, GRIDSAT_CELL, GRIDSAT_NLAT, false);
    const j = nearestIndex(GRIDSAT_LON0, wrapped, GRIDSAT_CELL, GRIDSAT_NLON, true);
    const latC = GRIDSAT_LAT0 + i * GRIDSAT_CELL;
    const lonC = GRIDSAT_LON0 + j * GRIDSAT_CELL;
    const dy = (GRIDSAT_CELL * Math.PI / 180) / Math.cos(latC * Math.PI / 180);
    const yC = mercY(latC);
    const halfY = (GRIDSAT_WINDOW / 2) * dy;
    const halfX = (GRIDSAT_WINDOW / 2) * GRIDSAT_CELL;
    return [lonC - halfX, invMercY(yC - halfY), lonC + halfX, invMercY(yC + halfY)];
}

function isGridsatHour(dateTime) {
    if (!dateTime || dateTime.length < 19) return false;
    const hour = Number(dateTime.slice(11, 13));
    return dateTime.slice(14, 19) === "00:00" && hour % 3 === 0;
}

function nearestGridsatStamp(dateTime) {
    const target = Date.parse(String(dateTime).replace(" ", "T") + "Z");
    if (Number.isNaN(target)) return null;
    const step = 3 * 60 * 60 * 1000;
    const lower = Math.floor(target / step);
    const lowerT = lower * step;
    const pick = (target - lowerT) <= (step / 2) ? lowerT : lowerT + step;
    const when = new Date(pick);
    const pad = (n) => String(n).padStart(2, "0");
    return (
        String(when.getUTCFullYear())
        + pad(when.getUTCMonth() + 1)
        + pad(when.getUTCDate())
        + pad(when.getUTCHours())
        + pad(when.getUTCMinutes())
    );
}

function exactFixForStamp(storm, stamp) {
    const points = storm && storm.track_points;
    if (!points) return null;
    for (let i = 0; i < points.length; i++) {
        const point = points[i];
        if (!isGridsatHour(point.date_time)) continue;
        if (nearestGridsatStamp(point.date_time) === stamp) return point;
    }
    return null;
}

// About 5 MB, so report the share received.
const loadStorms = async (onProgress) => expandCore(await fetchJsonGz(CORE_URL, onProgress));
const loadLatest = async () => {
    const latest = await fetchJsonGz(LATEST_URL);
    return { storms: expandCore(latest), fromSeason: latest.fromSeason };
};

// Season bounds and the data-through date. The page does not hard-code a year.
const loadMeta = async () => {
    const response = await fetch(META_URL);
    if (!response.ok) {
        throw new Error(`Failed to load storm metadata (${response.status})`);
    }
    return response.json();
};

// Sandy, Matthew, Hugo, and Melissa. A missing file leaves the map without an overlay.
const loadGridsatFrames = async () => {
    try {
        const response = await fetch(GRIDSAT_URL);
        if (!response.ok) return [];
        const body = await response.json();
        return Array.isArray(body.frames) ? body.frames : [];
    } catch (e) {
        return [];
    }
};

// "YYYY-MM-DD" of the latest fix in these storms. Each track is in time order.
export function lastFixDate(storms) {
    let last = "";
    for (const storm of Object.values(storms)) {
        const points = storm.track_points;
        const time = points.length ? points[points.length - 1].date_time : "";
        if (time > last) last = time;
    }
    return last.slice(0, 10);
}

// ?storm=SID&pt=n. pt indexes the full track; a missing or malformed pt is 0.
function readStormLink(search) {
    const params = new URLSearchParams(search);
    const sid = params.get("storm");
    if (!sid) return null;
    const pt = params.get("pt") || "";
    return { sid, pt: /^\d+$/.test(pt) ? Number(pt) : 0 };
}

// Play waits at least this long on a point, and for its image, but never longer than the cap.
const PLAY_STEP_MS = 600;
const PLAY_CAP_MS = 2500;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

// Replaces the current entry, so stepping never adds history and Back still
// leaves the page. Other parameters, the hash and the router's state stay.
function writeStormLink(storm, point) {
    const url = new URL(window.location.href);
    if (storm) {
        url.searchParams.set("storm", storm.id);
        url.searchParams.set("pt", String(point));
    } else {
        url.searchParams.delete("storm");
        url.searchParams.delete("pt");
    }
    if (url.href !== window.location.href) {
        window.history.replaceState(window.history.state, "", url.href);
    }
}

// Re-exported so storm-info can colour a point. Null wind is gray, not a category.
export const getColorFromWindSpeed = colorForWind;

// Deck.gl fill colours are four components. A 3-long white selected point is
// easy to mis-pack, and dimming by writing color[3] mutates the shared RGB array.
export function scatterFillColor(wind, role) {
    const [red, green, blue] = colorForWind(wind);
    if (role === "selected") return [255, 255, 255, 255];
    if (role === "dimmed") return [red, green, blue, 128];
    return [red, green, blue, 255];
}

export function scatterStrokeColor(wind, selected) {
    if (!selected) return [0, 0, 0, 0];
    const [red, green, blue] = colorForWind(wind);
    return [red, green, blue, 255];
}

const getLineDataFromStormTrackPoints = (storms) => {
    const line_list = []
    storms.forEach(storm => {
        const trackpoints = storm["track_points"]
        for (let i = 0; i < trackpoints.length - 1; i++) {
            const line = {
                color: [...getColorFromWindSpeed(trackpoints[i].wind), 200],
                id: trackpoints[i]["id"],
                from: [trackpoints[i]["longitude"], trackpoints[i]["latitude"]],
                to: [trackpoints[i + 1]["longitude"], trackpoints[i + 1]["latitude"]],
                // The segment is not a track point. Clicks select this source fix.
                source: trackpoints[i],
            }
            line_list.push(line);
        }
    });
    return line_list
};

const getStormLineLayer = (storms, settings, onChange, globe) => {
    const segments = getLineDataFromStormTrackPoints(Object.values(storms));
    return new LineLayer({
        id: 'line-layer',
        // A long straight segment would cut under the globe's surface.
        data: globe ? subdivideSegments(segments) : segments,
        getSourcePosition: d => d.from,
        getTargetPosition: d => d.to,
        getColor: d => d.color,
        wrapLongitude: !globe,
        ...(globe ? GLOBE_DATA_PROPS : {}),
        ...settings,
        pickable: true,
        onClick: info => onChange({ target: { name: "selectStorm", value: info.object.source }}),
    });
};

// Wind rings are stored wrapped to ±180. The flat map draws them as they are;
// on the globe a ring across 180° would stretch the other way round the world,
// so each vertex is brought within half a turn of the first.
const unwrapRing = (ring) => ring.map(([lon, lat]) => [lon - 360 * Math.round((lon - ring[0][0]) / 360), lat]);
const ringAccessor = (key, globe) => (globe ? point => unwrapRing(point[key]) : point => point[key]);

const getMaxWindAreaLayer = (track_points, globe) => new PolygonLayer({
    id: 'max-wind-polygon-layer',
    ...(globe ? GLOBE_DATA_PROPS : {}),
    data: track_points,
    lineWidthMinPixels: 1,
    getPolygon: ringAccessor('max_wind_poly', globe),
    getFillColor: d => {
        const color = [...getColorFromWindSpeed(d.wind)];
        color[3] = 60;
        return color;
        },
    getLineColor: [0, 0, 0, 0]
});

const wind_area_keys = ["34_ne_poly", "34_se_poly", "34_sw_poly", "34_nw_poly", "50_ne_poly", "50_se_poly", "50_sw_poly",
    "50_nw_poly", "64_ne_poly", "64_se_poly", "64_sw_poly", "64_nw_poly"];

const getWindAreaLayers = (track_points, selectedPoint, globe) => {
    return wind_area_keys.map(key => getWindAreaLayer(track_points.filter(point => point[key]), key, selectedPoint, globe));
}
const getWindAreaLayer = (track_points, key, selectedPoint, globe) => new PolygonLayer({
    id: `wind-area-polygon-layer-${key}`,
    ...(globe ? GLOBE_DATA_PROPS : {}),
    data: track_points,
    lineWidthMinPixels: 1,
    getPolygon: ringAccessor(key, globe),
    getFillColor: d => {
        let color = [0,0,0,0];
        // Same bins as the category legend. 64 kt is Cat 1, 50 kt is a
        // tropical storm, and the 34 kt ring uses the depression colour.
        if (key.startsWith("64")) {
            color = [...colorForWind(64), 40];
        } else if (key.startsWith("50")) {
            color = [...colorForWind(50), 30];
        } else {
            color = [...colorForWind(0), 20];
        }
        if (selectedPoint && d.date_time === selectedPoint.date_time) {
            color[3] = color[3]*4;
        }
        return color;
    },
    getLineColor: [0, 0, 0, 0]
});

const getScatterplotLayer = (track_points, setHoverInfo, onChange, selectedPoint, settings) => new ScatterplotLayer({
    id: 'scatterplot-layer',
    getPosition: d => [d.longitude, d.latitude],
    getFillColor: d => scatterFillColor(
        d.wind,
        !selectedPoint ? "plain" : d.date_time === selectedPoint.date_time ? "selected" : "dimmed"
    ),
    getLineColor: d => scatterStrokeColor(d.wind, !!(selectedPoint && d.date_time === selectedPoint.date_time)),
    radiusUnits: 'pixels',
    lineWidthUnits: 'pixels',
    data: track_points,
    pickable: true,
    onHover: info => setHoverInfo(info),
    onClick: info => onChange({ target: { name: "selectStorm", value: info.object }}),
    ...settings
});

const getHeatmapLayer = (track_points, settings) => new HeatmapLayer({
    id: 'heatmapLayer',
    data: track_points,
    getPosition: d => [d.longitude, d.latitude],
    getWeight: d => 1, // MAYBE ACE/WIND/PRESSURE in the future?
    aggregation: 'SUM',
    colorRange: DENSITY_COLORS,
    ...settings
});

const getGridLayer = (track_points, settings) => new GridLayer({
    id: 'new-grid-layer',
    data: track_points,
    pickable: true,
    extruded: true,
    colorRange: DENSITY_COLORS.map(color => [...color, 128]),
    getPosition: d => [d.longitude, d.latitude],
    ...settings
});


const getGridLayerMaxWind = (track_points, settings) => new GridLayer({
    id: 'max-wind-grid-layer',
    data: track_points,
    pickable: true,
    extruded: true,
    colorRange: DENSITY_COLORS.map(color => [...color, 128]),
    getPosition: d => [d.longitude, d.latitude],
    getElevationWeight: p => p.wind,
    getColorWeight: p => p.wind,
    colorAggregation: 'MAX',
    elevationAggregation: 'MAX',
    ...settings
});

// Local frame for the GridSat hour nearest the selected track point. bounds
// are the resampled geographic edges from frames.json, unmodified.
const nearestGridsatFrame = (frames, sid, dateTime) => {
    if (!frames || !sid || !dateTime) return null;
    const target = Date.parse(dateTime.replace(" ", "T") + "Z");
    if (Number.isNaN(target)) return null;
    let best = null;
    let bestDist = Infinity;
    let bestWhen = Infinity;
    for (let i = 0; i < frames.length; i++) {
        const frame = frames[i];
        if (frame.sid !== sid) continue;
        const when = Date.parse(String(frame.trackTime).replace(" ", "T") + "Z");
        if (Number.isNaN(when)) continue;
        const dist = Math.abs(when - target);
        if (dist < bestDist || (dist === bestDist && when < bestWhen)) {
            best = frame;
            bestDist = dist;
            bestWhen = when;
        }
    }
    return best;
};

const getGridsatLayer = (stormInfo, frames, selectedPoint, catalog, opacityPercent, globe) => {
    if (!stormInfo || !selectedPoint) return null;
    const percent = Number(opacityPercent);
    const opacity = Number.isFinite(percent) ? Math.min(1, Math.max(0, percent / 100)) : 0.6;
    // The frames are spaced like Web Mercator, which the globe is not.
    const onGlobe = globe ? {...GLOBE_DATA_PROPS, _imageCoordinateSystem: COORDINATE_SYSTEM.CARTESIAN} : {};
    if (GRIDSAT_LOCAL_SIDS.has(stormInfo.id)) {
        const frame = nearestGridsatFrame(frames, stormInfo.id, selectedPoint.date_time);
        if (!frame) return null;
        return new BitmapLayer({
            id: "gridsat-" + frame.image,
            image: process.env.PUBLIC_URL + "/hurricane/gridsat/" + frame.image,
            bounds: frame.bounds,
            opacity,
            pickable: false,
            ...onGlobe,
        });
    }
    const stamp = nearestGridsatStamp(selectedPoint.date_time);
    if (!stamp) return null;
    const fix = exactFixForStamp(stormInfo, stamp);
    if (!fix) return null;
    const bounds = catalogBounds(fix.latitude, fix.longitude);
    if (!bounds) return null;
    const url = GRIDSAT_CATALOG + stormInfo.id + "/" + stamp + ".jpg";
    if (catalog.miss[url]) return null;
    return new BitmapLayer({
        id: "gridsat-" + stormInfo.id + "-" + stamp,
        image: url,
        bounds,
        opacity,
        pickable: false,
        ...onGlobe,
        onError: () => {
            catalog.report(url);
            return true;
        },
    });
};

const getStormLayers = (storms, setHoverInfo, onChange, showMaxWindPoly, showWindPoly, stormInfo, selectedPoint, scatterplotSettings, lineSettings, gridsatFrames, catalog, gridsatOpacity, polygons, globe) => {
    const track_points = Object.values(storms).flatMap(storm => storm["track_points"]);
    const selectedPointActual = stormInfo ? stormInfo.track_points[selectedPoint] : null;
    const layers = [];
    const gridsat = getGridsatLayer(stormInfo, gridsatFrames, selectedPointActual, catalog, gridsatOpacity, globe);
    if (gridsat) layers.push(gridsat);
    // The line sits under the points. deck.gl picks the topmost pickable
    // layer, so a click on a fix still hits the point.
    layers.push(
        getStormLineLayer(storms, lineSettings, onChange, globe),
        getScatterplotLayer(track_points, setHoverInfo, onChange, selectedPointActual,
            {...scatterplotSettings, ...(globe ? GLOBE_MARKER_PROPS : {})})
    );
    // Polygons are drawn for the open storm only, while its track is shown.
    const shown = stormInfo && Object.values(storms).includes(stormInfo);
    const shapes = shown ? polygonPoints(stormInfo, polygons) : [];
    if (showMaxWindPoly) {
        layers.push(
            getMaxWindAreaLayer(shapes.filter(point => point.max_wind_poly), globe)
        )
    }
    if (showWindPoly) {
        layers.push(
            getWindAreaLayers(shapes, selectedPointActual, globe)
        )
    }
    return layers;
};

const getNewViewPort = (track_points) => {
    let minLat = 1000;
    let maxLat = -1000;
    let minLon = 1000;
    let maxLon = -1000;
    track_points.forEach(point => {
        if (point.latitude > maxLat) {
            maxLat = point.latitude;
        }
        if (point.latitude < minLat) {
            minLat = point.latitude;
        }
        if (point.longitude > maxLon) {
            maxLon = point.longitude;
        }
        if (point.longitude < minLon) {
            minLon = point.longitude;
        }
    })
    return {minLat, maxLat, minLon, maxLon}
}

// The storm panel covers the left and an open filter panel the right. At least
// 200px stays between them.
export function desktopStormPadding(width, filterPanelOpen) {
    const side = Math.min(380, (width - 200) / 2);
    return { top: 80, bottom: 80, left: side, right: filterPanelOpen ? side : 80 };
}

class Hurricane extends Component {
    gridsatMissed = {};
    // polygon_key -> pending or settled fetch, so reopening a storm is free.
    polygonFetches = {};
    // The ?storm= link, until it opens a storm or is found missing.
    link = readStormLink(window.location.search);
    stormTitle = React.createRef();

    state = {
        height: 0,
        width: 0,
        viewState: {
            longitude: -64,
            latitude: 26,
            zoom: 3,
            pitch: 0,
            bearing: 0
        },
        scatterplotSettings: {
            name: "scatterplotSettings",
            radiusScale: 3,
            lineWidthScale: 2,
            stroked: true,
            filled: true,
            radiusMinPixels: 4,
            radiusMaxPixels: Number.MAX_SAFE_INTEGER,
            lineWidthMinPixels: 2,
            lineWidthMaxPixels: Number.MAX_SAFE_INTEGER
        },
        lineSettings: {
            name: "lineSettings",
            widthScale: 1,
            widthMinPixels: 0,
            widthMaxPixels: Number.MAX_SAFE_INTEGER
        },
        gridsatSettings: {
            name: "gridsatSettings",
            opacity: 60,
        },
        gridSettings: {
            name: "gridSettings",
            cellSize: 100000,
            elevationScale: 300
        },
        heatmapSettings: {
            name: "heatmapSettings",
            radiusPixels: 50,
            intensity: 1,
            threshold: 0.1
        },
        // 'map' or 'globe'. viewState is in whichever one's units.
        mode: 'map',
        plotType: PLOT_TYPES.STORM,
        // The flat-only view to return to after visiting the globe.
        flatPlotType: null,
        basin: "ALL",
        storms: {},
        dataSource: {},
        data: {},
        // loading: nothing to draw yet. coreLoading: the older seasons are
        // still on their way (the latest ones may already be drawn).
        loading: true,
        coreLoading: true,
        loadError: null,
        coreError: null,
        loadPercent: null,
        name: "",
        // Filled from meta.json once it loads. Empty until then so the
        // season range is not a literal year in this file.
        minYear: "",
        maxYear: "",
        seasonMin: "",
        seasonMax: "",
        openingSeason: "",
        latestFrom: "",
        yearsChosen: false,
        dataThrough: "",
        minMonth: 1,
        maxMonth: 12,
        minWind: 0,
        maxWind: 190,
        filterByPressure: false,
        minPressure: 870, // Only out 22,558 points of 53,501 points have pressure
        maxPressure: 1024, // Only 1,186 storms out of 1,936 storms have at leasy one pressure reading
        systemStatus: SYSTEM_STATUSES.None,
        landfall: false,
        showSpurs: false,
        showMaxWindPoly: false,
        showWindPoly: false,
        only6Hour: false,
        hoverInfo: {},
        gridsatFrames: [],
        gridsatMiss: {},
        stormInfo: null,
        // { key, points } for the last polygon file that arrived. Drawn only
        // while that storm is the open one.
        polygons: null,
        // What happened to a ?storm= link that has not opened yet.
        linkNote: "",
        stormSheetCollapsed: false,
        selectedPoint: 0,
        playing: false,
        // No auto-advance for visitors who ask for reduced motion.
        reducedMotion: !!(window.matchMedia && window.matchMedia(REDUCED_MOTION).matches),
        filterPanelOpen: true,
        settingsOpen: false,
        sourcesOpen: false,
        controlsDrawerOpen: false,
        helpOpen: (() => {
            try {
                return !window.localStorage.getItem(HELP_SEEN_KEY);
            } catch (e) {
                return true;
            }
        })(),
        layers: []
    };

    closeHelp = () => {
        try {
            window.localStorage.setItem(HELP_SEEN_KEY, "1");
        } catch (e) {
            // ignore storage failures (private mode, etc.)
        }
        this.setState({ helpOpen: false });
    };

    exitStormInfo = () => {
        this.onChange({ target: { name: "exitStorm" } });
    };

    toggleStormSheet = () => {
        this.setState((prev) => {
            const stormSheetCollapsed = !prev.stormSheetCollapsed;
            if (!prev.stormInfo) {
                return { stormSheetCollapsed };
            }
            return {
                stormSheetCollapsed,
                viewState: this.viewStateForStorm(prev.stormInfo, stormSheetCollapsed),
            };
        });
    };

    // Frame the selected track in the map that remains above the phone sheet.
    viewStateForStorm(storm, collapsed, width, height) {
        const { minLat, maxLat, minLon, maxLon } = getNewViewPort(storm.track_points);
        const isMobile = this.props.viewport && this.props.viewport.isMobile;
        const w = width || this.state.width || (typeof window !== "undefined" ? window.innerWidth : 800);
        const h = height || this.state.height || (typeof window !== "undefined" ? window.innerHeight : 600);
        if (w < 10 || h < 10) {
            return this.state.viewState;
        }
        const viewport = new WebMercatorViewport({ ...this.state.viewState, width: w, height: h });
        let padding = isMobile
            ? mobileStormPadding({
                isShort: !!(this.props.viewport && this.props.viewport.isShort),
                collapsed,
                height: h,
            })
            : desktopStormPadding(w, this.state.filterPanelOpen);
        if (padding && typeof padding === "object" && (padding.top + padding.bottom >= h - 40)) {
            padding = 16;
        }
        const fitted = viewport.fitBounds([[minLon, minLat], [maxLon, maxLat]], { padding, maxZoom: 8 });
        return {
            longitude: fitted.longitude,
            latitude: fitted.latitude,
            zoom: fitted.zoom,
            pitch: fitted.pitch || 0,
            bearing: fitted.bearing || 0,
        };
    }

    // The control and the layer have to see the same point. setState does not
    // update this.state before the next line, so a step used to filter and
    // paint with the previous point.
    patchFromEvent(state, evt) {
        return patchFilterState(state, evt, (storm, collapsed) => this.viewStateForStorm(storm, collapsed));
    }

    layersFor(state) {
        const { only6Hour, dataSource, data, view } = filteredStormData(state);
        const globe = view.mode === 'globe';
        let layers;
        if (view.plotType === PLOT_TYPES.STORM) {
            layers = getStormLayers(data, hoverInfo => this.setState({hoverInfo}), this.onChange,
                view.showMaxWindPoly, view.showWindPoly, view.stormInfo, view.selectedPoint, view.scatterplotSettings, view.lineSettings, view.gridsatFrames, {
                    miss: view.gridsatMiss || {},
                    report: (url) => this.noteGridsatMiss(url),
                }, view.gridsatSettings && view.gridsatSettings.opacity, view.polygons, globe);
        } else if (view.plotType === PLOT_TYPES.HEATMAP) {
            layers = getHeatmapLayer(data, view.heatmapSettings);
        } else if (view.plotType === PLOT_TYPES.GRID) {
            layers = getGridLayer(data, view.gridSettings);
        } else if (view.plotType === PLOT_TYPES.MAX_WIND_GRID) {
            layers = getGridLayerMaxWind(data, view.gridSettings);
        } else {
            layers = getScatterplotLayer(data, hoverInfo => this.setState({hoverInfo}), stormInfo => {}, null,
                {...view.scatterplotSettings, ...(globe ? GLOBE_MARKER_PROPS : {})});
        }
        // The globe draws its own ocean and land, dark in both themes like the
        // basemap: the category colours are tuned against it.
        if (globe) layers = [globeBackgroundLayers('dark'), layers];
        return { only6Hour, dataSource, data, layers };
    }

    // Keeps the storm, point, filters, settings and place. A view the globe
    // can't draw gives way to Storm there, and returns with the flat map.
    switchMode = (mode) => {
        const height = this.state.height || window.innerHeight;
        this.setState(prev => {
            const partial = {
                mode,
                hoverInfo: {},
                viewState: mode === 'globe' ? toGlobeViewState(prev.viewState) : toMapViewState(prev.viewState, height),
            };
            if (mode === 'globe' && FLAT_ONLY_PLOT_TYPES.includes(prev.plotType)) {
                partial.plotType = PLOT_TYPES.STORM;
                partial.flatPlotType = prev.plotType;
            } else if (mode === 'map' && prev.flatPlotType) {
                partial.plotType = prev.flatPlotType;
                partial.flatPlotType = null;
            }
            return { ...partial, ...this.layersFor({ ...prev, ...partial }) };
        });
    };

    onChange = (evt) => {
        this.dropLinkFor(evt && evt.target);
        this.setState(prev => {
            const partial = this.patchFromEvent(prev, evt);
            const name = evt && evt.target && evt.target.name;
            // The filter patch opens the storm but leaves the selected index at
            // whatever it already was, so a click always landed on the first fix.
            if (name === "selectStorm" && evt.target.value) {
                const clicked = evt.target.value;
                const storm = prev.storms && prev.storms[clicked.id];
                const index = storm
                    ? storm.track_points.findIndex(point =>
                        point.date_time === clicked.date_time
                        && point.longitude === clicked.longitude
                        && point.latitude === clicked.latitude)
                    : -1;
                partial.selectedPoint = index >= 0 ? index : 0;
                partial.controlsDrawerOpen = false;
                partial.linkNote = "";
            }
            // A step, slider move, point click or close by the visitor stops play.
            if (!evt.play && ["selectedPoint", "backwardSelectedPoint", "forwardSelectedPoint", "selectStorm", "exitStorm"].includes(name)) {
                partial.playing = false;
            }
            const layers = this.layersFor({ ...prev, ...partial });
            // One storm left by the name search: bring it into view.
            if (name === "name" && partial.name && prev.plotType === PLOT_TYPES.STORM) {
                const found = Object.values(layers.data);
                if (found.length === 1) partial.viewState = this.viewStateForStorm(found[0], true);
            }
            // A view chosen on the globe is the one to keep.
            if (name === "plotType") partial.flatPlotType = null;
            // Hover is written by the layer and otherwise stays put.
            if (name === "exitStorm" || name === "plotType") {
                partial.hoverInfo = {};
            }
            return { ...partial, ...layers };
        });
    };

    // Play from the selected point, or from the first when at the last.
    togglePlay = () => {
        const { playing, stormInfo, selectedPoint, reducedMotion } = this.state;
        if (playing || !stormInfo || reducedMotion) {
            this.setState({ playing: false });
            return;
        }
        if (selectedPoint >= stormInfo.track_points.length - 1) {
            this.onChange({ target: { name: "selectedPoint", value: "0" }, play: true });
        }
        this.setState({ playing: true });
    };

    // Each point waits for PLAY_STEP_MS and for its image to load or be found
    // missing, but at most PLAY_CAP_MS. A collapsed phone sheet shows no image.
    schedulePlayStep() {
        this.clearPlayTimers();
        this.playTimer = setTimeout(() => {
            this.playIntervalDone = true;
            const hidden = this.state.stormSheetCollapsed && this.props.viewport && this.props.viewport.isMobile;
            if (hidden || this.imageSettledFor === this.state.selectedPoint) this.playStep();
        }, PLAY_STEP_MS);
        this.playCap = setTimeout(this.playStep, PLAY_CAP_MS);
    }

    onImageSettled = (point) => {
        this.imageSettledFor = point;
        if (this.state.playing && this.playIntervalDone && point === this.state.selectedPoint) this.playStep();
    };

    playStep = () => {
        this.clearPlayTimers();
        const { playing, stormInfo, selectedPoint } = this.state;
        if (!playing || !stormInfo) return;
        if (selectedPoint >= stormInfo.track_points.length - 1) {
            this.setState({ playing: false });
        } else {
            this.onChange({ target: { name: "forwardSelectedPoint" }, play: true });
        }
    };

    clearPlayTimers() {
        clearTimeout(this.playTimer);
        clearTimeout(this.playCap);
        this.playIntervalDone = false;
    }

    stopPlayWhenHidden = () => {
        if (document.hidden) this.setState(prev => (prev.playing ? { playing: false } : null));
    };

    noteReducedMotion = () => {
        const reducedMotion = !!this.motionQuery.matches;
        this.setState(prev => ({ reducedMotion, playing: !reducedMotion && prev.playing }));
    };

    // A search result opens through the same path as a click on its first
    // point, then focus moves to the storm panel's title.
    openFromSearch = (storm) => {
        this.focusStormTitle = true;
        this.onChange({ target: { name: "selectStorm", value: storm.track_points[0] } });
    };

    // A storm, search or mode the visitor picks replaces a link still waiting
    // for older seasons. The first filter pass repeats the current name.
    dropLinkFor(target) {
        if (!this.link || !target || !["selectStorm", "name", "minYear", "maxYear", "plotType"].includes(target.name)
            || (target.name === "name" && target.value === this.state.name)) return;
        this.link = null;
        this.setState({ linkNote: "" });
        writeStormLink(null);
    }

    // Opens the ?storm= link once its storm is here. A storm the latest file
    // lacks waits for the core; it is missing only when the core is in or failed.
    applyLink() {
        const link = this.link;
        if (!link || this.state.loadError) return;
        const storms = this.state.storms;
        const storm = Object.prototype.hasOwnProperty.call(storms, link.sid) ? storms[link.sid] : null;
        const sid = link.sid.slice(0, 40);
        if (storm) {
            this.link = null;
            const point = link.pt < storm.track_points.length ? link.pt : 0;
            this.setState({ helpOpen: false });
            this.onChange({ target: { name: "selectStorm", value: storm.track_points[point] } });
        } else if (this.state.coreLoading) {
            this.setState({ linkNote: `Opening storm ${sid} once older seasons load…` });
        } else {
            this.link = null;
            this.setState({ linkNote: this.state.coreError
                ? `Storm ${sid} is not in the seasons that loaded.`
                : `No storm ${sid} in the data.` });
        }
    }

    // A name, or one season the visitor chose: every match, newest first. Kept while
    // the filtered storms are the same object, so a map pan does not re-sort.
    searchResults() {
        const { name, minYear, maxYear, yearsChosen, plotType, stormInfo, loading, data } = this.state;
        if (plotType !== PLOT_TYPES.STORM || stormInfo || loading
            || !(name || (yearsChosen && Number(minYear) === Number(maxYear)))) return null;
        if (this.resultsFor !== data) {
            this.resultsFor = data;
            this.results = Object.values(data).sort((a, b) =>
                b.track_points[0].date_time.localeCompare(a.track_points[0].date_time));
        }
        return this.results;
    }

    matchCount() {
        const { name, plotType, stormInfo, loading, data } = this.state;
        return name && plotType === PLOT_TYPES.STORM && !stormInfo && !loading && !this.olderSeasons()
            ? Object.keys(data).length : null;
    }

    // "loading" or "failed" while the filters reach seasons the core has not
    // delivered, so the panel gives no count it cannot stand behind.
    olderSeasons() {
        const { loading, coreLoading, coreError, minYear, latestFrom } = this.state;
        if (loading || Number(minYear) >= Number(latestFrom)) return null;
        return coreLoading ? "loading" : coreError ? "failed" : null;
    }

    onSettingsChange = (evt, settings) => {
        this.setState(prev => {
            const nextSettings = {
                ...prev[settings.name],
                [evt.target.name]: parseFloat(evt.target.value)
            };
            return {
                [settings.name]: nextSettings,
                ...this.layersFor({ ...prev, [settings.name]: nextSettings })
            };
        });
    }

    updateDimensions = () => {
        if (this.divElement) {
            const height = this.divElement.clientHeight;
            const width = this.divElement.clientWidth;
            // DeckGL sizes itself from its container. A resize keeps the
            // current view. With a storm open on a phone, refit into the
            // area above the sheet. Keep viewState a plain object: storing a
            // WebMercatorViewport makes deck.gl throw on the next render.
            const keepStorm = this.state.stormInfo && this.props.viewport && this.props.viewport.isMobile;
            this.setState({
                height,
                width,
                ...(keepStorm ? {
                    viewState: this.viewStateForStorm(this.state.stormInfo, this.state.stormSheetCollapsed, width, height),
                } : {}),
            });
        }
    };

    clearHover = () => {
        this.setState(prev => (
            prev.hoverInfo && prev.hoverInfo.object ? { hoverInfo: {} } : null
        ));
    };

    handleResize = () => {
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(this.updateDimensions, 100);
    };

    // Arrow keys step the selected storm. WASD pans the map. Arrow keys do not
    // pan. Skip both while a form control is focused.
    handleKeyDown = (evt) => {
        if (evt.ctrlKey || evt.metaKey || evt.altKey || evt.shiftKey) {
            return;
        }
        const tag = evt.target && evt.target.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (evt.target && evt.target.isContentEditable)) {
            return;
        }
        const isMobile = this.props.viewport && this.props.viewport.isMobile;
        if (this.state.helpOpen
            || (!isMobile && (this.state.sourcesOpen || this.state.settingsOpen))
            || (isMobile && this.state.controlsDrawerOpen)) {
            return;
        }
        const pan = { w: [0, 1], a: [-1, 0], s: [0, -1], d: [1, 0] }[evt.key && evt.key.toLowerCase()];
        if (pan) {
            evt.preventDefault();
            evt.stopPropagation();
            this.panByKey(pan[0], pan[1]);
            return;
        }
        if (evt.key !== 'ArrowRight' && evt.key !== 'ArrowLeft' && evt.key !== 'ArrowUp' && evt.key !== 'ArrowDown') {
            return;
        }
        evt.preventDefault();
        evt.stopPropagation();
        if (!this.state.stormInfo) return;
        if (evt.key === 'ArrowRight' || evt.key === 'ArrowUp') {
            this.onChange({ target: { name: 'forwardSelectedPoint' } });
        } else {
            this.onChange({ target: { name: 'backwardSelectedPoint' } });
        }
    };

    // About 100 screen pixels per keypress, matching the map controller's old arrow step.
    panByKey(east, north) {
        const view = this.state.viewState || {};
        const zoom = Number(view.zoom);
        const latitude = Number(view.latitude) || 0;
        const longitude = Number(view.longitude) || 0;
        const safeZoom = Number.isFinite(zoom) ? zoom : 3;
        const degrees = 100 * 360 / (512 * 2 ** safeZoom);
        const nextLatitude = Math.max(-85, Math.min(85, latitude + degrees * north));
        const cos = Math.cos(nextLatitude * Math.PI / 180);
        const nextLongitude = longitude + degrees * east / Math.max(0.2, Math.abs(cos));
        this.setState({
            viewState: {
                ...view,
                latitude: nextLatitude,
                longitude: nextLongitude,
            },
        });
    }

    async componentDidMount() {
        window.addEventListener('resize', this.handleResize);
        window.addEventListener('keydown', this.handleKeyDown, true);
        document.addEventListener('visibilitychange', this.stopPlayWhenHidden);
        this.motionQuery = window.matchMedia && window.matchMedia(REDUCED_MOTION);
        if (this.motionQuery && this.motionQuery.addEventListener) {
            this.motionQuery.addEventListener('change', this.noteReducedMotion);
        }
        this.updateDimensions();
        // The core starts now; the latest file draws the map while it arrives.
        const corePromise = loadStorms(this.noteProgress);
        corePromise.catch(() => {});
        const latestPromise = loadLatest().catch(error => {
            console.warn("Latest seasons did not load; waiting for the core", error);
            return null;
        });
        let meta, gridsatFrames;
        try {
            [meta, gridsatFrames] = await Promise.all([loadMeta(), loadGridsatFrames()]);
        } catch (error) {
            console.error(error);
            this.setState({ loading: false, coreLoading: false, loadError: error.message });
            return;
        }
        const latest = await latestPromise;
        if (this._unmounted) return;
        if (latest) this.receiveStorms(latest.storms, meta, gridsatFrames, true, latest.fromSeason);
        try {
            const core = await corePromise;
            if (this._unmounted) return;
            const storms = latest ? mergeLatest(core, latest.storms, latest.fromSeason) : core;
            this.receiveStorms(storms, meta, gridsatFrames, false);
        } catch (error) {
            console.error(error);
            if (this._unmounted) return;
            this.setState(latest
                ? { coreLoading: false, coreError: error.message }
                : { loading: false, coreLoading: false, loadError: error.message }, () => this.applyLink());
        }
    }

    // The first arrival sets the seasons and runs the first filter. The
    // second (the core) only swaps the storms and filters again: the name,
    // years, filters, open storm, selected point and map stay as they are.
    // A search that had found nothing yet moves the map to its one match.
    // The open storm came from the latest file, which wins the merge, so it
    // is the same object afterwards.
    receiveStorms(storms, meta, gridsatFrames, coreLoading, latestFrom) {
        if (!this.state.loading) {
            this.setState(prev => {
                const layers = this.layersFor({ ...prev, storms });
                const found = Object.values(layers.data);
                // A name search that was waiting for this storm moves to it.
                const waited = prev.name && prev.plotType === PLOT_TYPES.STORM && !prev.stormInfo
                    && Object.keys(prev.data).length === 0 && found.length === 1;
                return {
                    storms,
                    coreLoading,
                    ...layers,
                    ...(waited ? { viewState: this.viewStateForStorm(found[0], true) } : {}),
                };
            }, () => this.applyLink());
            return;
        }
        // Open on the year the data runs through, plus the southern season
        // that has already started. The date is the last fix in the storms
        // that arrived: meta.json follows the daily latest file, and the
        // core alone can end earlier. Run the initial filter only after that
        // state is committed.
        const dataThrough = lastFixDate(storms) || meta.dataThrough;
        const openingSeason = Math.min(parseInt(dataThrough, 10) || meta.maxSeason, meta.maxSeason);
        this.setState(prev => ({
            storms,
            dataSource: storms,
            data: storms,
            openingSeason,
            // The first season the latest file holds. Older ones wait for the core.
            latestFrom: latestFrom || openingSeason,
            // Years typed during the download stay.
            minYear: prev.minYear || (prev.yearsChosen ? meta.minSeason : openingSeason),
            maxYear: prev.maxYear || meta.maxSeason,
            seasonMin: meta.minSeason,
            seasonMax: meta.maxSeason,
            dataThrough,
            gridsatFrames,
            loading: false,
            coreLoading,
        }), () => {
            // Both files can land before React commits; the later one runs this.
            if (this.state.storms !== storms) return;
            // Runs the first filter, and any name typed during the download.
            this.onChange({ target: { name: "name", value: this.state.name } });
            this.applyLink();
        });
    }

    componentDidUpdate(prevProps, prevState) {
        const storm = this.state.stormInfo;
        if (storm && storm !== prevState.stormInfo && storm.polygon_key) {
            this.loadPolygons(storm.polygon_key);
        }
        const { playing, selectedPoint } = this.state;
        // Closing or switching the storm any other way (a name search) stops play.
        if (storm !== prevState.stormInfo) this.imageSettledFor = null;
        if (playing && storm !== prevState.stormInfo) {
            this.setState({ playing: false });
        } else if (playing && (!prevState.playing || selectedPoint !== prevState.selectedPoint)) {
            this.schedulePlayStep();
        } else if (!playing && prevState.playing) {
            this.clearPlayTimers();
        }
        // Safari limits history calls, so play writes the point once, when it stops.
        if (!playing && (prevState.playing || storm !== prevState.stormInfo || selectedPoint !== prevState.selectedPoint)) {
            writeStormLink(storm, selectedPoint);
        }
        // After the phone drawer's own effect hands focus back to its opener.
        if (storm && this.focusStormTitle) {
            this.focusStormTitle = false;
            setTimeout(() => this.stormTitle.current && this.stormTitle.current.focus());
        }
    }

    // One file for the opened storm. A late answer for a storm that is no
    // longer open is kept for later and not drawn. A failure only leaves the
    // radii off; the storm panel does not depend on it.
    loadPolygons(key) {
        let pending = this.polygonFetches[key];
        if (!pending) {
            pending = fetchJsonGz(POLYGON_URL + key + ".json.gz");
            this.polygonFetches[key] = pending;
            pending.catch(() => { delete this.polygonFetches[key]; });
        }
        pending.then(points => {
            if (this._unmounted) return;
            this.setState(prev => {
                if (!prev.stormInfo || prev.stormInfo.polygon_key !== key) return null;
                if (prev.polygons && prev.polygons.key === key) return null;
                const polygons = { key, points };
                return { polygons, ...this.layersFor({ ...prev, polygons }) };
            });
        }, error => console.warn(`Wind radii for ${key} did not load`, error));
    }

    noteProgress = (loadPercent) => {
        if (this._unmounted) return;
        this.setState(prev => (prev.loadPercent === loadPercent ? null : { loadPercent }));
    };

    noteGridsatMiss = (url) => {
        if (this._unmounted || this.gridsatMissed[url]) return;
        this.gridsatMissed[url] = true;
        this.setState(prev => {
            const gridsatMiss = { ...prev.gridsatMiss, [url]: true };
            return { gridsatMiss, ...this.layersFor({ ...prev, gridsatMiss }) };
        });
    };

    componentWillUnmount() {
        this._unmounted = true;
        clearTimeout(this.resizeTimer);
        this.clearPlayTimers();
        window.removeEventListener('resize', this.handleResize);
        window.removeEventListener('keydown', this.handleKeyDown, true);
        document.removeEventListener('visibilitychange', this.stopPlayWhenHidden);
        if (this.motionQuery && this.motionQuery.removeEventListener) {
            this.motionQuery.removeEventListener('change', this.noteReducedMotion);
        }
    }

    getToolTip = (object) => {
        if (!object) { return; }
        if (this.state.plotType === "Max Wind Grid") {
            return `Max Wind: ${formatKnots(object.colorValue)}`
        }
        if (this.state.plotType === "Grid") {
            return `# of track points: ${object.colorValue}`
        }
    }

    render() {
        const isMobile = this.props.viewport && this.props.viewport.isMobile;
        const isShort = this.props.viewport && this.props.viewport.isShort;
        const globe = this.state.mode === 'globe';
        return (
            <div className="mobile-dvh hurricane-page" style={{width: "100vw", height: "100vh"}} ref={ (divElement) => { this.divElement = divElement } } onTouchStart={this.clearHover}>
                <style>{`
                    .hurricane-page .mobile-sheet button,
                    .hurricane-page .mobile-drawer-body button,
                    .hurricane-page .mobile-drawer-body input,
                    .hurricane-page .mobile-drawer-body select,
                    .hurricane-page .mobile-drawer-close {
                        min-height: 44px;
                        min-width: 44px;
                        font-size: 16px;
                    }
                    .hurricane-page .mobile-drawer-body input[type="checkbox"],
                    .hurricane-page .mobile-drawer-body input[type="radio"] {
                        width: 44px;
                        height: 44px;
                    }
                    .hurricane-page .mobile-drawer-body label,
                    .hurricane-page .mobile-sheet label {
                        font-size: 16px;
                        line-height: 1.35;
                    }
                `}</style>
                <HomeButton />
                <MapGlobeSwitch mode={this.state.mode} onChange={this.switchMode} isMobile={!!isMobile} />
                {/* Remounted per mode: deck.gl mis-draws when the view type changes in place. */}
                <DeckGL
                    key={this.state.mode}
                    {...(globe ? { views: GLOBE_VIEW } : {})}
                    viewState={this.state.viewState}
                    controller={globe ? { ...GLOBE_CONTROLLER, keyboard: false } : { keyboard: false }}
                    onViewStateChange={({ viewState }) => this.setState({ viewState })}
                    layers={this.state.layers}
                    getTooltip={({object}) => this.getToolTip(object)}
                >
                    {!globe && (
                        <Map
                            reuseMaps
                            mapboxAccessToken={import.meta.env.VITE_MAPBOX_TOKEN}
                            mapStyle={MAP_STYLE}
                            attributionControl={false}
                            keyboard={false}
                            onLoad={isolateMapControls}
                        >
                            {/* On phones the Controls button covers the
                                bottom-right corner, so the attribution moves
                                beside the logo. */}
                            <AttributionControl
                                key={isMobile ? 'mobile' : 'desktop'}
                                position={isMobile ? 'bottom-left' : 'bottom-right'}
                                compact={isMobile ? false : undefined}
                            />
                        </Map>
                    )}

                    {this.state.hoverInfo && this.state.hoverInfo.object && (
                        <div
                            style={{position: 'absolute',
                                left: this.state.hoverInfo.x,
                                top: this.state.hoverInfo.y,
                                backgroundColor: 'var(--color-surface)',
                                boxShadow: 'var(--shadow-panel)',
                                borderRadius: 'var(--radius-sm)',
                                padding: '6px 12px',
                                margin: '20px',
                                fontSize: '13px',
                                lineHeight: 2,
                                color: 'var(--color-text-muted)',
                                outline: 'none',
                                zIndex: 9999,
                                pointerEvents: 'none',}}
                        >
                            <div className="column">
                                <p>Name: {this.state.storms[this.state.hoverInfo.object["id"]]["name"]}</p>
                                <p>Date: {this.state.hoverInfo.object["date_time"].split(" ")[0]}</p>
                                <p>Longitude: {this.state.hoverInfo.object["longitude"]}</p>
                                <p>Wind: {formatKnots(this.state.hoverInfo.object["wind"])}</p>
                                {this.state.hoverInfo.object["max_wind_radius"] && <p>Max Wind Radius: {this.state.hoverInfo.object["max_wind_radius"]}</p>}
                            </div>
                            <div className="column" style={{paddingLeft: 10}}>
                                <p>Season: {this.state.storms[this.state.hoverInfo.object["id"]]["season"]}</p>
                                <p>Time: {this.state.hoverInfo.object["date_time"].split(" ")[1]}</p>
                                <p>Latitude: {this.state.hoverInfo.object["latitude"]}</p>
                                <p>Status: {statusName(this.state.hoverInfo.object["status"])}</p>
                                {this.state.hoverInfo.object["pressure"] && <p>Pressure: {formatMillibars(this.state.hoverInfo.object["pressure"])}</p>}
                            </div>
                        </div>
                    )}
                </DeckGL>
                {(this.state.loading || this.state.loadError) && (
                    <div style={{
                        position: 'absolute',
                        top: '50%',
                        left: '50%',
                        transform: 'translate(-50%, -50%)',
                        backgroundColor: 'var(--color-surface)',
                        boxShadow: 'var(--shadow-panel)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '12px 20px',
                        fontSize: '14px',
                        color: this.state.loadError ? 'var(--color-danger)' : 'var(--color-text-muted)',
                        zIndex: 9999,
                    }}>
                        {this.state.loadError
                            ? `Could not load storm data: ${this.state.loadError}`
                            : `Loading global storm data…${this.state.loadPercent == null ? '' : ` ${this.state.loadPercent}%`}`}
                    </div>
                )}
                {!this.state.loading && (this.state.linkNote || this.state.coreLoading || this.state.coreError) && !(isMobile && this.state.stormInfo) && (
                    <div role="status" style={{
                        position: 'absolute',
                        // Above the map credits on phones.
                        bottom: isMobile ? '56px' : '8px',
                        pointerEvents: 'none',
                        left: '50%',
                        transform: 'translateX(-50%)',
                        backgroundColor: 'var(--color-surface)',
                        boxShadow: 'var(--shadow-panel)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '4px 10px',
                        fontSize: '12px',
                        color: 'var(--color-text-muted)',
                        zIndex: 9999,
                    }}>
                        {this.state.linkNote && <div>{this.state.linkNote}</div>}
                        {this.state.coreError ? (
                            <div style={{ color: 'var(--color-danger)' }}>
                                {`Seasons before ${this.state.latestFrom} could not load. Showing ${this.state.latestFrom} on.`}
                            </div>
                        ) : this.state.coreLoading && (
                            <div>{`Loading seasons before ${this.state.latestFrom}…${this.state.loadPercent == null ? '' : ` ${this.state.loadPercent}%`}`}</div>
                        )}
                    </div>
                )}
                {this.state.stormInfo && (
                    isMobile ? (
                        <div
                            className="mobile-sheet"
                            style={{
                                maxHeight: this.state.stormSheetCollapsed
                                    ? "none"
                                    : mobileSheetMaxHeight(!!isShort),
                                paddingRight: 72,
                            }}
                        >
                            <StormInfo
                                embedded
                                collapsed={this.state.stormSheetCollapsed}
                                onToggleCollapsed={this.toggleStormSheet}
                                stormInfo={this.state.stormInfo}
                                selectedPoint={this.state.selectedPoint}
                                onChange={this.onChange}
                                playing={this.state.playing}
                                onTogglePlay={this.state.reducedMotion ? null : this.togglePlay}
                                onImageSettled={this.onImageSettled}
                                exitStormInfo={this.exitStormInfo}
                                titleRef={this.stormTitle}
                            />
                        </div>
                    ) : (
                        <StormInfo
                            stormInfo={this.state.stormInfo}
                            selectedPoint={this.state.selectedPoint}
                            onChange={this.onChange}
                            playing={this.state.playing}
                            onTogglePlay={this.state.reducedMotion ? null : this.togglePlay}
                            onImageSettled={this.onImageSettled}
                            exitStormInfo={this.exitStormInfo}
                            titleRef={this.stormTitle}
                        />
                    )
                )}
                {!isMobile && (
                    <FilterPanel
                        filterPanelOpen={this.state.filterPanelOpen}
                        plotType={this.state.plotType}
                        plotTypeOptions={PLOT_TYPES}
                        flatOnlyPlotTypes={globe ? FLAT_ONLY_PLOT_TYPES : undefined}
                        basin={this.state.basin}
                        basinOptions={BASINS}
                        name={this.state.name}
                        matchCount={this.matchCount()}
                        olderSeasons={this.olderSeasons()}
                        results={this.searchResults()}
                        onSelectStorm={this.openFromSearch}
                        latestFrom={this.state.latestFrom}
                        systemStatus={this.state.systemStatus}
                        systemStatusOptions={SYSTEM_STATUSES}
                        minYear={this.state.minYear}
                        maxYear={this.state.maxYear}
                        seasonMin={this.state.seasonMin}
                        seasonMax={this.state.seasonMax}
                        minMonth={this.state.minMonth}
                        maxMonth={this.state.maxMonth}
                        minWind={this.state.minWind}
                        maxWind={this.state.maxWind}
                        filterByPressure={this.state.filterByPressure}
                        minPressure={this.state.minPressure}
                        maxPressure={this.state.maxPressure}
                        landfall={this.state.landfall}
                        showSpurs={this.state.showSpurs}
                        showMaxWindPoly={this.state.showMaxWindPoly}
                        showWindPoly={this.state.showWindPoly}
                        stormOpen={!!this.state.stormInfo}
                        only6Hour={this.state.only6Hour}
                        onChange={evt => this.onChange(evt)}
                        toggleFilterPanel={evt => {this.setState(prevState => ({ filterPanelOpen: !prevState.filterPanelOpen}))}}
                    />
                )}
                {!isMobile && (
                    // Bottom-right control stack: Settings sits beside the
                    // sources button instead of underneath it, and the stack
                    // clears the Mapbox attribution along the bottom edge.
                    <div
                        style={{
                            position: "absolute",
                            right: 20,
                            bottom: 24,
                            zIndex: 9999,
                            display: "flex",
                            alignItems: "flex-end",
                            gap: 8,
                        }}
                    >
                        <SettingsPanel
                            settingsOpen={this.state.settingsOpen}
                            onSettingsChange={this.onSettingsChange}
                            toggleSettingsPanel={evt => {this.setState(prevState => ({ settingsOpen: !prevState.settingsOpen}))}}
                            scatterplotSettings={this.state.scatterplotSettings}
                            lineSettings={this.state.lineSettings}
                            gridsatSettings={this.state.gridsatSettings}
                            gridSettings={this.state.gridSettings}
                            heatmapSettings={this.state.heatmapSettings}
                            plotType={this.state.plotType}
                        />
                        <SourcesPanel
                            globe={globe}
                            open={this.state.sourcesOpen}
                            dataThrough={this.state.dataThrough}
                            toggle={() => this.setState(prevState => ({ sourcesOpen: !prevState.sourcesOpen }))}
                        />
                    </div>
                )}
                {isMobile && (
                    <ControlsFab onClick={() => this.setState({ controlsDrawerOpen: true })} />
                )}
                {isMobile && (
                    <MobileDrawer
                        open={this.state.controlsDrawerOpen}
                        onClose={() => this.setState({ controlsDrawerOpen: false })}
                        title="Controls"
                    >
                        <div className="mobile-drawer-section">Filters</div>
                        <FilterPanel
                            embedded
                            filterPanelOpen
                            plotType={this.state.plotType}
                            plotTypeOptions={PLOT_TYPES}
                            flatOnlyPlotTypes={globe ? FLAT_ONLY_PLOT_TYPES : undefined}
                            basin={this.state.basin}
                            basinOptions={BASINS}
                            name={this.state.name}
                        matchCount={this.matchCount()}
                        olderSeasons={this.olderSeasons()}
                        results={this.searchResults()}
                        onSelectStorm={this.openFromSearch}
                        latestFrom={this.state.latestFrom}
                            systemStatus={this.state.systemStatus}
                            systemStatusOptions={SYSTEM_STATUSES}
                            minYear={this.state.minYear}
                            maxYear={this.state.maxYear}
                            seasonMin={this.state.seasonMin}
                            seasonMax={this.state.seasonMax}
                            minMonth={this.state.minMonth}
                            maxMonth={this.state.maxMonth}
                            minWind={this.state.minWind}
                            maxWind={this.state.maxWind}
                            filterByPressure={this.state.filterByPressure}
                            minPressure={this.state.minPressure}
                            maxPressure={this.state.maxPressure}
                            landfall={this.state.landfall}
                            showSpurs={this.state.showSpurs}
                            showMaxWindPoly={this.state.showMaxWindPoly}
                            showWindPoly={this.state.showWindPoly}
                            stormOpen={!!this.state.stormInfo}
                            only6Hour={this.state.only6Hour}
                            onChange={evt => this.onChange(evt)}
                        />
                        <div className="mobile-drawer-section">Rendering</div>
                        <SettingsPanel
                            embedded
                            onSettingsChange={this.onSettingsChange}
                            scatterplotSettings={this.state.scatterplotSettings}
                            lineSettings={this.state.lineSettings}
                            gridsatSettings={this.state.gridsatSettings}
                            gridSettings={this.state.gridSettings}
                            heatmapSettings={this.state.heatmapSettings}
                            plotType={this.state.plotType}
                        />
                        <div className="mobile-drawer-section">Data &amp; imagery sources</div>
                        <SourcesPanel embedded globe={globe} dataThrough={this.state.dataThrough} />
                    </MobileDrawer>
                )}
                <CategoryLegend isMobile={!!isMobile} plotType={this.state.plotType} />
                <HelpPanel
                    isMobile={!!isMobile}
                    open={this.state.helpOpen}
                    onOpen={() => this.setState({ helpOpen: true })}
                    onClose={this.closeHelp}
                    fabPosition={isMobile ? { top: 12, right: 12 } : { top: 16, left: 112 }}
                />
            </div>
        );
    }
}

export default withViewport(Hurricane);