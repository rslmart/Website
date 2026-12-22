import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { MapView } from "@deck.gl/core";
import { SolidPolygonLayer } from "@deck.gl/layers";
import { AttributionControl, Map as MapboxMap } from "react-map-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import HomeButton from "../components/HomeButton";
import { isolateMapControls } from "../hooks/mapControls";
import {
    colorForCell, DENSITY_BANDS, GRID_SIZES, loadGrid, NO_DATA_COLOR, YEAR,
} from "./grid";
import "./population.css";

const INITIAL_VIEW = {
    longitude: -122.332,
    latitude: 47.606,
    zoom: 1.25,
    minZoom: 1,
    maxZoom: 14,
    pitch: 0,
    bearing: 0,
    maxPitch: 0,
};
const MAP_STYLE = "mapbox://styles/mapbox/dark-v9";
const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN;
const MAP_VIEW = new MapView({ repeat: true });
const EMPTY_PARTS = [];
const HEIGHT_PER_DENSITY = 0.35;
const LOAD_DELAY_MS = 30;
const formatNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function formatEstimate(value) {
    return value > 0 && value < 0.01 ? "<0.01" : formatNumber.format(value);
}

function CellDetails({ cell }) {
    if (!cell) return <p>Select a cell to inspect it.</p>;
    return (
        <>
            <p><strong>{cell.size} km cell · {YEAR}</strong></p>
            {cell.count === null ? <p>Incomplete source coverage</p> : (
                <dl>
                    <div><dt>Estimated residents</dt><dd>{formatEstimate(cell.count)}</dd></div>
                    <div><dt>People per km²</dt><dd>{formatEstimate(cell.density)}</dd></div>
                </dl>
            )}
        </>
    );
}

function DensityLegend() {
    return (
        <div className="population-legend">
            <h2>People per km²</h2>
            <ul>
                {[...DENSITY_BANDS, { color: NO_DATA_COLOR, label: "Incomplete coverage" }].map(({ color, label }) => (
                    <li key={label}>
                        <span aria-hidden="true" style={{ backgroundColor: `rgb(${color.join(",")})` }} />
                        {label}
                    </li>
                ))}
            </ul>
        </div>
    );
}

export default function Population() {
    const [sizeIndex, setSizeIndex] = useState(GRID_SIZES.indexOf(5));
    const [anyZoom, setAnyZoom] = useState(true);
    const [extruded, setExtruded] = useState(false);
    const [opacity, setOpacity] = useState(48);
    const [height, setHeight] = useState(100);
    const [viewState, setViewState] = useState(INITIAL_VIEW);
    const [dimensions, setDimensions] = useState(null);
    const [hovered, setHovered] = useState(null);
    const [selected, setSelected] = useState(null);
    const [result, setResult] = useState(null);
    const deck = useRef(null);
    const mapElement = useRef(null);
    const cache = useRef(new Map());
    const loadSequence = useRef(0);
    const requestedSize = GRID_SIZES[sizeIndex];
    const current = result?.requestedSize === requestedSize ? result : null;
    const parts = current?.renderData ?? EMPTY_PARTS;
    const cellsById = useMemo(() => new Map(current?.cells?.map(cell => [cell.id, cell])), [current]);
    const inspected = cellsById.get(hovered ?? selected);

    useLayoutEffect(() => {
        const element = mapElement.current;
        const measure = () => {
            const rectangle = element.getBoundingClientRect();
            setDimensions({
                width: Math.round(rectangle.width) || 800,
                height: Math.round(rectangle.height) || 600,
            });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (!dimensions) return undefined;
        const request = new AbortController();
        const sequence = ++loadSequence.current;
        setResult(null);
        setHovered(null);
        const timer = window.setTimeout(() => {
            loadGrid(requestedSize, viewState, dimensions.width, dimensions.height, cache.current, request.signal, { anyZoom })
                .then(data => {
                    if (!request.signal.aborted) setResult({ ...data, requestedSize, sequence });
                }, () => {
                    if (!request.signal.aborted) setResult({ requestedSize, sequence, error: true });
                });
        }, LOAD_DELAY_MS);
        return () => {
            window.clearTimeout(timer);
            request.abort();
        };
    }, [requestedSize, viewState, dimensions, anyZoom]);

    const highlightedObjectIndex = inspected
        ? parts.findIndex(part => part.cell.id === inspected.id) : -1;
    const layers = useMemo(() => [new SolidPolygonLayer({
        id: "population-grid",
        data: parts,
        getPolygon: part => part.polygon,
        getFillColor: part => colorForCell(part.cell),
        getElevation: part => (part.cell.density ?? 0) * HEIGHT_PER_DENSITY,
        elevationScale: height / 100,
        extruded,
        material: false,
        opacity: opacity / 100,
        pickable: true,
        highlightedObjectIndex,
        highlightColor: [255, 255, 255, 105],
    })], [parts, extruded, height, opacity, highlightedObjectIndex]);

    function changeView(use3D) {
        setExtruded(use3D);
        setViewState(previous => ({ ...previous, pitch: use3D ? 38 : 0, maxPitch: use3D ? 60 : 0 }));
    }

    function pickTouchCell({ nativeEvent, target }) {
        const map = deck.current;
        if (nativeEvent.pointerType !== "touch" || target !== map?.deck?.getCanvas()) return;
        const { offsetX: x, offsetY: y } = nativeEvent;
        setSelected(map.pickObject({ x, y })?.object?.cell.id ?? null);
    }

    return (
        <main className="population-page">
            <HomeButton />
            <section ref={mapElement} className="population-map" aria-label="Global population density map" onClick={pickTouchCell}>
                <DeckGL
                    ref={deck}
                    views={MAP_VIEW}
                    viewState={viewState}
                    onViewStateChange={event => {
                        setViewState(event.viewState);
                        setSelected(null);
                    }}
                    controller={{ dragRotate: extruded, touchRotate: extruded, inertia: false, doubleClickZoom: false }}
                    layers={layers}
                    onHover={({ object }) => setHovered(object?.cell.id ?? null)}
                    onClick={({ object }, event) => {
                        if (event?.pointerType !== "touch") setSelected(object?.cell.id ?? null);
                    }}
                >
                    {MAPBOX_TOKEN && (
                        <MapboxMap
                            reuseMaps
                            mapboxAccessToken={MAPBOX_TOKEN}
                            mapStyle={MAP_STYLE}
                            attributionControl={false}
                            keyboard={false}
                            onLoad={isolateMapControls}
                        >
                            <AttributionControl position="bottom-right" />
                        </MapboxMap>
                    )}
                </DeckGL>
                <div
                    className="population-readout"
                    data-selected-id={selected ?? ""}
                    data-load-sequence={loadSequence.current}
                    data-loaded-sequence={current?.sequence ?? ""}
                    data-displayed-size={current?.size ?? ""}
                    data-request-count={current?.keys?.length ?? ""}
                    data-request-keys={current?.keys?.join(",") ?? ""}
                    data-cell-count={current?.cells?.length ?? ""}
                >
                    {current?.cells ? <CellDetails cell={inspected} /> : (
                        <p role="status">{current?.error ? "Population grid could not be loaded." : "Loading population grid…"}</p>
                    )}
                </div>
            </section>
            <aside className="population-controls" aria-label="Population map settings and legend">
                <header>
                    <h1>Density</h1>
                    <p>Modeled global population · {YEAR}</p>
                </header>
                <div className="population-settings">
                    <label className="population-range">
                        <span>Requested equal-area grid width</span>
                        <output>{requestedSize} km</output>
                        <input
                            type="range" min="0" max={GRID_SIZES.length - 1} step="1"
                            value={sizeIndex} aria-label="Equal-area grid width"
                            aria-valuetext={`${requestedSize} km requested`} onChange={event => {
                                setSizeIndex(Number(event.target.value));
                                setSelected(null);
                            }}
                        />
                    </label>
                    <label className="population-toggle">
                        <input
                            type="checkbox"
                            checked={anyZoom}
                            aria-label="Requested grid at any zoom"
                            onChange={event => {
                                setAnyZoom(event.target.checked);
                                setSelected(null);
                            }}
                        />
                        <span>Requested grid at any zoom</span>
                    </label>
                    {current?.size && requestedSize !== current.size && (
                        <p className="population-resolution" role="status">
                            Requested {requestedSize} km · displaying {current.size} km at this zoom.
                        </p>
                    )}
                    <fieldset className="population-views">
                        <legend>View</legend>
                        <label><input type="radio" name="population-view" checked={!extruded} onChange={() => changeView(false)} /> Flat</label>
                        <label><input type="radio" name="population-view" checked={extruded} onChange={() => changeView(true)} /> 3D</label>
                    </fieldset>
                    <label className="population-range">
                        <span>Opacity</span>
                        <output>{opacity}%</output>
                        <input
                            type="range" min="25" max="100" step="1" value={opacity}
                            aria-label="Opacity" aria-valuetext={`${opacity}%`}
                            onChange={event => setOpacity(Number(event.target.value))}
                        />
                    </label>
                    {extruded && (
                        <label className="population-range">
                            <span>3D height scale</span>
                            <output>{height}%</output>
                            <input
                                type="range" min="25" max="300" step="25" value={height}
                                aria-label="3D height scale" aria-valuetext={`${height}%`}
                                onChange={event => setHeight(Number(event.target.value))}
                            />
                        </label>
                    )}
                </div>
                <DensityLegend />
                <p className="population-method">
                    A 200 km world overview gives way to bounded viewport chunks on zoom. Density uses full native equal-area cell area, including coastal water. Projected shapes and edge lengths vary on this web map.
                </p>
                <p className="population-credit">
                    <a href="https://data.jrc.ec.europa.eu/dataset/2ff68a52-5b5b-4a22-8f40-c41da8332cfe">GHS-POP R2023A</a> ·
                    {" "}European Commission, Joint Research Centre · © European Union, 1995–2026 ·
                    {" "}<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.
                    Global aggregation and reprojection for display.
                </p>
            </aside>
        </main>
    );
}
