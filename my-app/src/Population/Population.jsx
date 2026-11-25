import React, { useEffect, useMemo, useRef, useState } from "react";
import DeckGL from "@deck.gl/react";
import { SolidPolygonLayer } from "@deck.gl/layers";
import { AttributionControl, Map } from "react-map-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import HomeButton from "../components/HomeButton";
import { isolateMapControls } from "../hooks/mapControls";
import { colorForCell, DENSITY_BANDS, GRID_SIZES, loadCells, NO_DATA_COLOR, YEAR } from "./grid";
import "./population.css";

const INITIAL_VIEW = {
    longitude: -122.55,
    latitude: 47.54,
    zoom: 7.65,
    minZoom: 5.5,
    maxZoom: 13,
    pitch: 0,
    bearing: 0,
    maxPitch: 0,
};
const MAP_STYLE = "mapbox://styles/mapbox/dark-v9";
const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN;
const EMPTY_CELLS = [];
const HEIGHT_PER_DENSITY = 0.35;
const formatNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function formatEstimate(value) {
    return value > 0 && value < 0.01 ? "<0.01" : formatNumber.format(value);
}

function CellDetails({ cell, size }) {
    if (!cell) return <p>Select a cell to inspect it.</p>;
    return (
        <>
            <p><strong>{size} km cell · {YEAR}</strong></p>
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
    const [extruded, setExtruded] = useState(false);
    const [opacity, setOpacity] = useState(48);
    const [height, setHeight] = useState(100);
    const [viewState, setViewState] = useState(INITIAL_VIEW);
    const [hovered, setHovered] = useState(null);
    const [selected, setSelected] = useState(null);
    const [result, setResult] = useState(null);
    const deck = useRef(null);
    const size = GRID_SIZES[sizeIndex];
    const current = result?.size === size ? result : null;
    const cells = current?.cells ?? EMPTY_CELLS;
    const inspected = cells[hovered ?? selected];

    useEffect(() => {
        const request = new AbortController();
        loadCells(size, request.signal).then(
            data => {
                if (!request.signal.aborted) setResult({ size, cells: data });
            },
            () => {
                if (!request.signal.aborted) setResult({ size, error: true });
            }
        );
        return () => request.abort();
    }, [size]);

    const layers = useMemo(() => [new SolidPolygonLayer({
        id: "population-grid",
        data: cells,
        getPolygon: cell => cell.polygon,
        getFillColor: colorForCell,
        getElevation: cell => (cell.density ?? 0) * HEIGHT_PER_DENSITY,
        elevationScale: height / 100,
        extruded,
        material: false,
        opacity: opacity / 100,
        pickable: true,
        highlightedObjectIndex: inspected?.id ?? -1,
        highlightColor: [255, 255, 255, 105],
    })], [cells, extruded, height, opacity, inspected?.id]);

    function changeSize(event) {
        setSizeIndex(Number(event.target.value));
        setHovered(null);
        setSelected(null);
        setResult(null);
    }

    function changeView(use3D) {
        setExtruded(use3D);
        setViewState(previous => ({ ...previous, pitch: use3D ? 38 : 0, maxPitch: use3D ? 60 : 0 }));
    }

    function pickTouchCell({ nativeEvent, target }) {
        const map = deck.current;
        if (nativeEvent.pointerType !== "touch" || target !== map?.deck?.getCanvas()) return;
        const { offsetX: x, offsetY: y } = nativeEvent;
        setSelected(map.pickObject({ x, y })?.object?.id ?? null);
    }

    return (
        <main className="population-page">
            <HomeButton />
            <section className="population-map" aria-label="Seattle and Puget Sound population map" onClick={pickTouchCell}>
                <DeckGL
                    ref={deck}
                    viewState={viewState}
                    onViewStateChange={event => setViewState(event.viewState)}
                    controller={{ dragRotate: extruded, touchRotate: extruded }}
                    layers={layers}
                    onHover={({ object }) => setHovered(object?.id ?? null)}
                    onClick={({ object }, event) => {
                        if (event?.pointerType !== "touch") setSelected(object?.id ?? null);
                    }}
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
                <div className="population-readout">
                    {current?.cells ? <CellDetails cell={inspected} size={size} /> : (
                        <p role="status">{current?.error ? "Population grid could not be loaded." : "Loading population grid…"}</p>
                    )}
                </div>
            </section>
            <aside className="population-controls" aria-label="Population map settings and legend">
                <header>
                    <h1>Density</h1>
                    <p>Population density · Seattle and Puget Sound · {YEAR}</p>
                </header>
                <div className="population-settings">
                    <label className="population-range">
                        <span>Equal-area grid width</span>
                        <output>{size} km</output>
                        <input
                            type="range" min="0" max={GRID_SIZES.length - 1} step="1"
                            value={sizeIndex} aria-label="Equal-area grid width"
                            aria-valuetext={`${size} km`} onChange={changeSize}
                        />
                    </label>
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
                    The equal-area source grid appears slanted on this web map. Density uses the full cell area, including coastal water.
                </p>
                <p className="population-credit">
                    <a href="https://data.jrc.ec.europa.eu/dataset/2ff68a52-5b5b-4a22-8f40-c41da8332cfe">GHS-POP R2023A</a> ·
                    {" "}European Commission, Joint Research Centre · © European Union, 1995–2026 ·
                    {" "}<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.
                    Regional crop, aggregation and reprojection for display.
                </p>
            </aside>
        </main>
    );
}
