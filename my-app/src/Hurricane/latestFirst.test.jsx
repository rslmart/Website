import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Hurricane from "./Hurricane";
import { lastDeckProps } from "../test/mocks/deckglReact.jsx";
import { server } from "../test/networkGuard";

vi.mock("@deck.gl/react", () => {
    const DeckGL = React.forwardRef(function MockDeckGL(props, ref) {
        lastDeckProps.current = props;
        return <div ref={ref} data-testid="mock-deckgl">{props.children}</div>;
    });
    return { default: DeckGL };
});

function stormEntry(id, name, season, lon) {
    return {
        id,
        name,
        basin: "NA",
        number: 1,
        season,
        max_wind: 90,
        track_type: "main",
        status_list: ["HU"],
        record_type_list: [],
        points: {
            date_time: [`${season}-09-01 00:00:00`, `${season}-09-01 06:00:00`],
            status: ["HU", "HU"],
            record_type: ["", ""],
            latitude: [20, 21],
            longitude: [lon, lon + 1],
            wind: [80, 90],
        },
    };
}

// The latest file holds the opening season; the core holds every season.
const OLD = stormEntry("1990245N20280", "OLDIE", 1990, -80);
const NEW = stormEntry("2026245N20300", "NEWBIE", 2026, -60);
const LATEST = { storms: [NEW] };
const CORE = { storms: [OLD, NEW] };
const movedView = { longitude: 140, latitude: -12, zoom: 5, pitch: 0, bearing: 0 };

function scatter() {
    return (lastDeckProps.current?.layers ?? []).flat(Infinity).filter(Boolean)
        .find(l => l.id === "scatterplot-layer");
}

let releaseCore;

function serve({ latest = () => HttpResponse.json(LATEST), core } = {}) {
    const held = new Promise(resolve => { releaseCore = resolve; });
    server.use(
        http.get("*/hurricane/latest.json.gz", latest),
        http.get("*/hurricane/core.json.gz", core || (async () => { await held; return HttpResponse.json(CORE); })),
        http.get("*/hurricane/meta.json", () => HttpResponse.json({ minSeason: 1990, maxSeason: 2027, dataThrough: "2026-11-17" })),
        http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
    );
}

async function renderOpeningMap() {
    window.localStorage.setItem("hurricaneHelpSeen", "1");
    render(<MemoryRouter><Hurricane /></MemoryRouter>);
    await waitFor(() => expect(scatter()?.props.data.map(p => p.id)).toEqual([NEW.id, NEW.id]));
}

const coreStatus = () => screen.queryByText(/^Loading seasons before/);

beforeEach(() => { releaseCore = null; });
// An opened storm writes ?storm= into the address, which the next render would open.
afterEach(() => { window.history.replaceState(null, "", "/"); });

describe("latest seasons first", () => {
    it("keeps the visitor's filters, open storm, point and map when the core arrives", async () => {
        serve();
        await renderOpeningMap();
        expect(coreStatus()).toBeInTheDocument();
        fireEvent.change(document.querySelector('input[name="minWind"]'), { target: { name: "minWind", value: "10" } });
        act(() => scatter().props.onClick({ object: scatter().props.data[1] }));
        expect(screen.getByRole("heading", { name: /NEWBIE 2026/ })).toBeInTheDocument();
        act(() => lastDeckProps.current.onViewStateChange({ viewState: movedView }));

        releaseCore();
        await waitFor(() => expect(coreStatus()).toBeNull());

        expect(screen.getByRole("heading", { name: /NEWBIE 2026/ })).toBeInTheDocument();
        expect(screen.getByText(/Date\/Time:/)).toHaveTextContent("2026-09-01 06:00:00");
        expect(document.querySelector('input[name="minWind"]')).toHaveValue("10");
        expect(lastDeckProps.current.viewState).toMatchObject(movedView);
    });

    it("says older seasons are loading for a name search, then finds the storm", async () => {
        serve();
        await renderOpeningMap();
        fireEvent.change(screen.getByRole("textbox", { name: "Name:" }), { target: { value: "OLD" } });
        expect(screen.getByText("Searching older seasons…")).toBeInTheDocument();
        expect(screen.getByText("Seasons before 2026 are still loading…")).toBeInTheDocument();
        expect(screen.queryByText("No storms match")).toBeNull();

        releaseCore();
        expect(await screen.findByText("1 storm")).toBeInTheDocument();
        expect(scatter().props.data.map(p => p.id)).toEqual([OLD.id, OLD.id]);
        expect(lastDeckProps.current.viewState.longitude).toBeCloseTo(-79.5, 1);
    });

    it("takes fromSeason on from the latest file alone, so a re-issued id is not drawn twice", async () => {
        // NOAA gave the finalized track a new id; the core still has the old one.
        const reissued = stormEntry("2026245N20299", "NEWBIE", 2026, -61);
        serve({
            latest: () => HttpResponse.json({ fromSeason: 2025, storms: [NEW] }),
            core: () => HttpResponse.json({ storms: [OLD, reissued] }),
        });
        await renderOpeningMap();
        await waitFor(() => expect(coreStatus()).toBeNull());
        expect(scatter().props.data.map(p => p.id)).toEqual([NEW.id, NEW.id]);
        // Older seasons still come from the core.
        fireEvent.change(screen.getByRole("textbox", { name: "Name:" }), { target: { value: "OLD" } });
        expect(await screen.findByText("1 storm")).toBeInTheDocument();
    });

    it("names the seasons still loading after the ones the latest file holds", async () => {
        const PREV = stormEntry("2025245N20290", "PREVIE", 2025, -70);
        serve({
            latest: () => HttpResponse.json({ fromSeason: 2025, storms: [PREV, NEW] }),
            core: () => new HttpResponse(null, { status: 500 }),
        });
        window.localStorage.setItem("hurricaneHelpSeen", "1");
        render(<MemoryRouter><Hurricane /></MemoryRouter>);
        expect(await screen.findByText("Seasons before 2025 could not load. Showing 2025 on.")).toBeInTheDocument();
        // 2025 is already here, so a 2025 search waits on nothing.
        fireEvent.change(document.querySelector('input[name="minYear"]'), { target: { name: "minYear", value: "2025" } });
        expect(screen.queryByText("Seasons before 2025 could not load.")).toBeNull();
    });

    it("dates the data by the core when the latest file fails", async () => {
        serve({ latest: () => new HttpResponse(null, { status: 500 }), core: () => HttpResponse.json(CORE) });
        await renderOpeningMap();
        fireEvent.click(screen.getByRole("button", { name: /sources/i }));
        expect(screen.getByText("2026-09-01")).toBeInTheDocument();
        expect(screen.queryByText("2026-11-17")).toBeNull();
    });

    it("keeps the latest season usable when the core fails", async () => {
        serve({ core: () => new HttpResponse(null, { status: 500 }) });
        await renderOpeningMap();
        expect(await screen.findByText("Seasons before 2026 could not load. Showing 2026 on.")).toBeInTheDocument();
        const name = screen.getByRole("textbox", { name: "Name:" });
        fireEvent.change(name, { target: { value: "OLD" } });
        expect(screen.getByText("Seasons before 2026 could not load.")).toBeInTheDocument();
        expect(screen.queryByText("No storms match")).toBeNull();
        fireEvent.change(name, { target: { value: "" } });
        expect(screen.queryByText("Seasons before 2026 could not load.")).toBeNull();
        act(() => scatter().props.onClick({ object: scatter().props.data[0] }));
        expect(screen.getByRole("heading", { name: /NEWBIE 2026/ })).toBeInTheDocument();
    });
});
