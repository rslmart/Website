import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COORDINATE_SYSTEM } from "@deck.gl/core";
import Hurricane, { PLOT_TYPES } from "./Hurricane";
import { GLOBE_VIEW } from "../components/globe";
import { lastDeckProps } from "../test/mocks/deckglReact.jsx";
import { server } from "../test/networkGuard";

vi.mock("@deck.gl/react", () => {
    const DeckGL = React.forwardRef(function MockDeckGL(props, ref) {
        lastDeckProps.current = props;
        return <div ref={ref}>{props.children}</div>;
    });
    return { default: DeckGL };
});

// A western Pacific storm: the track runs past 180° unwrapped, the wind rings
// are stored wrapped, and the first step is long.
const SID = "2000245N15170";
const STORM = {
    id: SID, name: "DATELINE", basin: "WP", number: 1, season: 2000, max_wind: 90,
    track_type: "main", status_list: ["HU"], record_type_list: [], polygon_key: SID,
    points: {
        date_time: ["2000-09-01 00:00:00", "2000-09-01 03:00:00", "2000-09-01 06:00:00"],
        status: ["HU", "HU", "HU"],
        record_type: ["", "", ""],
        latitude: [15, 16, 16.5],
        longitude: [174, 182, 183],
        wind: [90, 90, 90],
    },
};
const RING = [[179, 15], [-179, 16], [179, 17], [178, 16], [179, 15]];

const layers = () => [lastDeckProps.current?.layers].flat(Infinity).filter(Boolean);
const layer = (id) => layers().find((l) => l.id === id);
const points = () => layer("scatterplot-layer");
const toGlobe = () => fireEvent.click(screen.getByRole("button", { name: "Globe" }));
const toMap = () => fireEvent.click(screen.getByRole("button", { name: "Map" }));
const mode = () => document.querySelector("#plotType").value;

async function renderPage() {
    window.localStorage.setItem("hurricaneHelpSeen", "1");
    render(<MemoryRouter><Hurricane /></MemoryRouter>);
    await waitFor(() => expect(points()?.props.data.length).toBe(3));
}

beforeEach(() => {
    window.history.replaceState(null, "", "/");
    server.use(
        http.get("*/hurricane/latest.json.gz", () => new HttpResponse(null, { status: 404 })),
        http.get("*/hurricane/core.json.gz", () => HttpResponse.json({ storms: [STORM] })),
        http.get("*/hurricane/meta.json", () => HttpResponse.json({ minSeason: 2000, maxSeason: 2000, dataThrough: "2000-09-01" })),
        http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
        http.get("*/hurricane/polygons/:file", () => HttpResponse.json([{ max_wind_poly: RING, "34_ne_poly": RING }, null, null])),
    );
});

describe("hurricane globe", () => {
    it("keeps the storm, point, filters and place when switching there and back", async () => {
        await renderPage();
        fireEvent.change(document.querySelector("#minWind"), { target: { value: "35" } });
        act(() => points().props.onClick({ object: points().props.data[1] }));
        const before = lastDeckProps.current.viewState;

        toGlobe();
        expect(lastDeckProps.current.views).toBe(GLOBE_VIEW);
        expect(lastDeckProps.current.viewState.longitude).toBe(before.longitude);
        expect(screen.getByRole("heading", { name: /DATELINE/ })).toBeInTheDocument();
        expect(screen.getByText(/Date\/Time:/)).toHaveTextContent("03:00:00");
        expect(document.querySelector("#minWind").value).toBe("35");
        const data = () => layers().map((l) => l.id).filter((id) => !id.startsWith("gridsat-"));
        expect(data()).toEqual(["globe-ocean", "globe-land", "line-layer", "scatterplot-layer"]);

        toMap();
        expect(lastDeckProps.current.views).toBeUndefined();
        expect(lastDeckProps.current.viewState.zoom).toBeCloseTo(before.zoom, 8);
        expect(data()).toEqual(["line-layer", "scatterplot-layer"]);
        expect(screen.getByText(/Date\/Time:/)).toHaveTextContent("03:00:00");
    });

    it("disables the views the globe can't draw, and returns to the one that was open", async () => {
        await renderPage();
        fireEvent.change(document.querySelector("#plotType"), { target: { value: PLOT_TYPES.HEATMAP } });

        toGlobe();
        expect(mode()).toBe(PLOT_TYPES.STORM);
        for (const name of [PLOT_TYPES.HEATMAP, PLOT_TYPES.GRID, PLOT_TYPES.MAX_WIND_GRID]) {
            expect(screen.getByRole("option", { name })).toBeDisabled();
        }
        expect(screen.getByText("Heatmap and Grid views need the flat map.")).toBeInTheDocument();
        expect(layer("heatmapLayer")).toBeUndefined();

        toMap();
        expect(mode()).toBe(PLOT_TYPES.HEATMAP);
        expect(layer("heatmapLayer")).toBeDefined();
    });

    it("treats a pick of the globe itself as nothing", async () => {
        await renderPage();
        toGlobe();
        const point = points().props.data[0];
        act(() => points().props.onHover({ object: point, x: 1, y: 1 }));
        expect(screen.getByText("Name: DATELINE")).toBeInTheDocument();
        act(() => points().props.onHover({ x: 2, y: 2 }));
        expect(screen.queryByText("Name: DATELINE")).not.toBeInTheDocument();
        expect(lastDeckProps.current.getTooltip({ layer: layer("globe-ocean") })).toBeUndefined();
    });

    it.each([PLOT_TYPES.STORM, "Scatter Plot"])("hides far-side points whole in the %s view", async (plotType) => {
        await renderPage();
        fireEvent.change(document.querySelector("#plotType"), { target: { value: plotType } });
        expect(points().props.billboard).toBeFalsy();
        toGlobe();
        // Lying on the ground, a big marker's rim passes the horizon test when its centre does not.
        expect(points().props.billboard).toBe(true);
        expect(points().props.extensions.length).toBe(1);
    });

    it("splits long track segments, and a piece still opens its storm at the source point", async () => {
        await renderPage();
        const flat = layer("line-layer").props.data.length;
        toGlobe();
        const line = layer("line-layer");
        expect(line.props.data.length).toBeGreaterThan(flat);
        expect(line.props.wrapLongitude).toBe(false);
        // The last piece of the long first step.
        const piece = line.props.data.filter((d) => d.source.date_time.endsWith("00:00:00")).at(-1);
        act(() => line.props.onClick({ object: piece }));
        expect(screen.getByRole("heading", { name: /DATELINE/ })).toBeInTheDocument();
        expect(screen.getByText(/Date\/Time:/)).toHaveTextContent("00:00:00");
    });

    it("keeps a wind ring across 180° in one piece on the map and the globe", async () => {
        await renderPage();
        act(() => points().props.onClick({ object: points().props.data[0] }));
        fireEvent.click(document.querySelector('input[name="showMaxWindPoly"]'));
        await waitFor(() => expect(layer("max-wind-polygon-layer")?.props.data.length).toBe(1));
        const ring = () => {
            const wind = layer("max-wind-polygon-layer").props;
            return wind.getPolygon(wind.data[0]).map(([lon]) => lon);
        };
        expect(ring()).toEqual([179, 181, 179, 178, 179]);
        toGlobe();
        expect(ring()).toEqual([179, 181, 179, 178, 179]);
    });

    it("maps the Mercator-spaced satellite frame onto the globe", async () => {
        await renderPage();
        act(() => points().props.onClick({ object: points().props.data[0] }));
        const frame = () => layers().find((l) => l.id.startsWith("gridsat-"));
        expect(frame().props._imageCoordinateSystem).toBeUndefined();
        toGlobe();
        expect(frame().props._imageCoordinateSystem).toBe(COORDINATE_SYSTEM.CARTESIAN);
    });
});
