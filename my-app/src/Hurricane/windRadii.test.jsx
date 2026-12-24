import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Hurricane from "./Hurricane";
import { expandCore, polygonPoints } from "./stormData";
import { lastDeckProps } from "../test/mocks/deckglReact.jsx";
import { server } from "../test/networkGuard";

vi.mock("@deck.gl/react", () => {
    const DeckGL = React.forwardRef(function MockDeckGL(props, ref) {
        lastDeckProps.current = props;
        return <div ref={ref} data-testid="mock-deckgl">{props.children}</div>;
    });
    return { default: DeckGL };
});

function stormEntry(id, name, lon) {
    return {
        id,
        name,
        basin: "NA",
        number: 1,
        season: 2000,
        max_wind: 90,
        track_type: "main",
        status_list: ["HU"],
        record_type_list: [],
        polygon_key: id,
        points: {
            date_time: ["2000-09-01 00:00:00", "2000-09-01 03:00:00"],
            status: ["HU", "HU"],
            record_type: ["", "L"],
            latitude: [20, 21],
            longitude: [lon, lon + 1],
            wind: [90, null],
            wind_source: ["usa", null],
            pressure: [960, null],
            max_wind_radius: [15, null],
        },
    };
}

const A = stormEntry("2000245N20280", "ALPHA", -80);
const B = stormEntry("2000245N20300", "BRAVO", -60);
const CORE = { storms: [A, B] };

function polygonFile(lon) {
    const ring = [[lon, 20], [lon, 21], [lon + 1, 21], [lon + 1, 20], [lon, 20]];
    return [{ max_wind_poly: ring, "34_ne_poly": ring }, null];
}

function layer(id) {
    return (lastDeckProps.current?.layers ?? []).flat(Infinity).filter(Boolean).find(l => l.id === id);
}

function scatter() {
    return layer("scatterplot-layer");
}

async function renderPage() {
    window.localStorage.setItem("hurricaneHelpSeen", "1");
    render(<MemoryRouter><Hurricane /></MemoryRouter>);
    await waitFor(() => expect(scatter()?.props.data.length).toBe(4));
}

function open(entry) {
    const point = scatter().props.data.find(p => p.id === entry.id);
    act(() => scatter().props.onClick({ object: point }));
}

function check(name) {
    fireEvent.click(document.querySelector(`input[name="${name}"]`));
}

let polygonRequests;

beforeEach(() => {
    // An opened storm writes ?storm= into the shared address bar.
    window.history.replaceState(null, "", "/");
    polygonRequests = [];
    server.use(
        http.get("*/hurricane/latest.json.gz", () => new HttpResponse(null, { status: 404 })),
        http.get("*/hurricane/core.json.gz", () => HttpResponse.json(CORE)),
        http.get("*/hurricane/meta.json", () => HttpResponse.json({ minSeason: 2000, maxSeason: 2000, dataThrough: "2000-09-01" })),
        http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
    );
});

function servePolygons(handler) {
    server.use(http.get("*/hurricane/polygons/:file", async ({ params }) => {
        polygonRequests.push(params.file);
        return handler(params.file);
    }));
}

describe("core file", () => {
    it("expands columns into the track points the page uses", () => {
        const storms = expandCore(CORE);
        expect(Object.keys(storms)).toEqual([A.id, B.id]);
        const [first, second] = storms[A.id].track_points;
        expect(first).toEqual({
            id: A.id, year: 2000, month: 9, hours: 0, minutes: 0, date_time: "2000-09-01 00:00:00",
            status: "HU", record_type: "", latitude: 20, longitude: -80, wind: 90,
            wind_source: "usa", pressure: 960, max_wind_radius: 15,
        });
        expect(second.wind).toBeNull();
        expect(second.hours).toBe(3);
        expect("pressure" in second || "wind_source" in second || "max_wind_radius" in second).toBe(false);
        expect(storms[A.id].polygon_key).toBe(A.id);
        expect("points" in storms[A.id]).toBe(false);
    });

    it("pairs polygons only with the storm they belong to", () => {
        const storms = expandCore(CORE);
        const polygons = { key: A.id, points: polygonFile(-80) };
        expect(polygonPoints(storms[A.id], polygons)).toEqual([
            { ...polygonFile(-80)[0], wind: 90, date_time: "2000-09-01 00:00:00", longitude: storms[A.id].track_points[0].longitude },
        ]);
        expect(polygonPoints(storms[B.id], polygons)).toEqual([]);
    });
});

describe("wind radii for the open storm", () => {
    it("asks for an open storm and fetches nothing while none is open", async () => {
        servePolygons(() => HttpResponse.json(polygonFile(-80)));
        await renderPage();
        check("showWindPoly");
        expect(screen.getByText("Open a storm to see its wind radii.")).toBeInTheDocument();
        expect(layer("wind-area-polygon-layer-34_ne_poly").props.data).toEqual([]);
        expect(polygonRequests).toEqual([]);
    });

    it("fetches the opened storm's one file and draws its polygons", async () => {
        servePolygons(file => HttpResponse.json(polygonFile(file.startsWith(A.id) ? -80 : -60)));
        await renderPage();
        check("showWindPoly");
        check("showMaxWindPoly");
        open(A);
        await waitFor(() => expect(layer("wind-area-polygon-layer-34_ne_poly").props.data).toHaveLength(1));
        expect(layer("max-wind-polygon-layer").props.data[0].max_wind_poly).toEqual(polygonFile(-80)[0].max_wind_poly);
        expect(layer("wind-area-polygon-layer-64_ne_poly").props.data).toEqual([]);
        expect(polygonRequests).toEqual([`${A.id}.json.gz`]);
        expect(screen.queryByText("Open a storm to see its wind radii.")).not.toBeInTheDocument();
    });

    it("never draws the previous storm's polygons after a quick change", async () => {
        const release = {};
        const held = {
            [A.id]: new Promise(resolve => { release[A.id] = resolve; }),
            [B.id]: new Promise(resolve => { release[B.id] = resolve; }),
        };
        servePolygons(async file => {
            const id = file.replace(".json.gz", "");
            await held[id];
            return HttpResponse.json(polygonFile(id === A.id ? -80 : -60));
        });
        await renderPage();
        check("showWindPoly");
        open(A);
        fireEvent.click(screen.getByRole("button", { name: "Close storm details" }));
        await waitFor(() => expect(scatter().props.data.length).toBe(4));
        open(B);
        await waitFor(() => expect(polygonRequests).toHaveLength(2));
        await act(async () => { release[A.id](); await held[A.id]; });
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(layer("wind-area-polygon-layer-34_ne_poly").props.data).toEqual([]);
        await act(async () => { release[B.id](); await held[B.id]; });
        await waitFor(() => expect(layer("wind-area-polygon-layer-34_ne_poly").props.data).toHaveLength(1));
        expect(layer("wind-area-polygon-layer-34_ne_poly").props.data[0]["34_ne_poly"][0]).toEqual([-60, 20]);
    });

    it("keeps the storm panel when the polygon file fails", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        servePolygons(() => new HttpResponse(null, { status: 500 }));
        await renderPage();
        check("showWindPoly");
        open(A);
        await waitFor(() => expect(warn).toHaveBeenCalled());
        expect(screen.getByRole("heading", { name: /ALPHA 2000/ })).toBeInTheDocument();
        expect(layer("wind-area-polygon-layer-34_ne_poly").props.data).toEqual([]);
        act(() => scatter().props.onClick({ object: scatter().props.data[1] }));
        expect(screen.getByText(/Date\/Time:/)).toHaveTextContent("2000-09-01 03:00:00");
        warn.mockRestore();
    });
});
