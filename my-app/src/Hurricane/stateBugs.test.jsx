import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FilterPanel from "./filter-panel";
import Hurricane, { desktopStormPadding } from "./Hurricane";
import StormInfo from "./storm-info";
import { lastDeckProps } from "../test/mocks/deckglReact.jsx";
import { server } from "../test/networkGuard";

// Scatter, heatmap, and grid each pass one layer. deck.gl accepts that;
// the shared mock only flattens arrays, which would throw and drop the tooltip.
vi.mock("@deck.gl/react", () => {
    const DeckGL = React.forwardRef(function MockDeckGL(props, ref) {
        lastDeckProps.current = props;
        const layers = (Array.isArray(props.layers) ? props.layers : [props.layers])
            .flat(Infinity)
            .filter(Boolean);
        const children = typeof props.children === "function" ? null : props.children;
        return (
            <div ref={ref} data-testid="mock-deckgl" data-layer-ids={layers.map((layer) => layer.id).join(",")}>
                {children}
            </div>
        );
    });
    return { default: DeckGL };
});

// An opened storm writes ?storm= into the shared address bar.
beforeEach(() => window.history.replaceState(null, "", "/"));

const SID = "1900251N27189";

const firstPoint = {
    id: SID,
    date_time: "1900-09-08 00:00:00",
    longitude: -89.2,
    latitude: 26.0,
    wind: 70,
    pressure: null,
    year: 1900,
    month: 9,
    hours: 0,
    minutes: 0,
    status: "HU",
    record_type: "",
};

const secondPoint = {
    id: SID,
    date_time: "1900-09-08 06:00:00",
    longitude: -89.6,
    latitude: 27.2,
    wind: 90,
    pressure: 965,
    year: 1900,
    month: 9,
    hours: 6,
    minutes: 0,
    status: "HU",
    record_type: "",
};

const storms = {
    [SID]: {
        id: SID,
        name: "KATRINA",
        basin: "NA",
        season: 1900,
        max_wind: 90,
        min_pressure: 965,
        status_list: ["HU"],
        record_type_list: [],
        track_type: "main",
        track_points: [firstPoint, secondPoint],
    },
};

// The page fetches core.json.gz: each storm's points as parallel columns.
function core(byId) {
    const columns = ["date_time", "status", "record_type", "latitude", "longitude", "wind", "pressure"];
    return {
        storms: Object.values(byId).map(({ track_points: points, ...storm }) => ({
            ...storm,
            points: Object.fromEntries(columns.map(name => [name, points.map(point => point[name] ?? null)])),
        })),
    };
}

const movedView = { longitude: 140, latitude: -12, zoom: 5, pitch: 0, bearing: 0 };

function renderFilters(props) {
    render(
        <FilterPanel
            embedded
            filterPanelOpen
            plotType="Storm"
            plotTypeOptions={{ STORM: "Storm", SCATTER_PLOT: "Scatter Plot" }}
            basin="ALL"
            basinOptions={{ ALL: "All" }}
            name=""
            systemStatus="None"
            systemStatusOptions={{ None: "" }}
            minYear={1900}
            maxYear={1900}
            seasonMin={1900}
            seasonMax={1900}
            minMonth={1}
            maxMonth={12}
            minWind={0}
            maxWind={190}
            filterByPressure={false}
            minPressure={870}
            maxPressure={1024}
            landfall={false}
            showSpurs={false}
            showMaxWindPoly={false}
            showWindPoly={false}
            only6Hour={false}
            onChange={() => {}}
            {...props}
        />
    );
}

function checkbox(name) {
    const input = document.querySelector(`input[name="${name}"]`);
    expect(input).not.toBeNull();
    return input;
}

function deckLayers() {
    return (lastDeckProps.current?.layers ?? []).flat(Infinity).filter(Boolean);
}

function scatterLayer() {
    return deckLayers().find((layer) => layer.id === "scatterplot-layer");
}

async function renderMap() {
    window.localStorage.setItem("hurricaneHelpSeen", "1");
    render(
        <MemoryRouter>
            <Hurricane />
        </MemoryRouter>
    );
    await waitFor(() => {
        expect(scatterLayer()).toBeTruthy();
    });
}

function hoverFirstPoint() {
    act(() => {
        scatterLayer().props.onHover({ object: firstPoint, x: 24, y: 32 });
    });
}

function clickPoint(point) {
    act(() => {
        scatterLayer().props.onClick({ object: point });
    });
}

function clickFirstPoint() {
    clickPoint(firstPoint);
}

function clickSecondPoint() {
    clickPoint(secondPoint);
}

function chartSeries(container) {
    const rootKey = Object.keys(container).find((key) => key.startsWith("__reactContainer$"));
    const root = container[rootKey];
    const stack = [root && (root.current || root)];
    const seen = new Set();
    while (stack.length) {
        const fiber = stack.pop();
        if (!fiber || seen.has(fiber)) continue;
        seen.add(fiber);
        const data = fiber.memoizedProps && fiber.memoizedProps.data;
        if (Array.isArray(data) && data.length && Object.prototype.hasOwnProperty.call(data[0], "pressure")) {
            return data;
        }
        if (fiber.child) stack.push(fiber.child);
        if (fiber.sibling) stack.push(fiber.sibling);
    }
    return null;
}

describe("filter checkbox binding", () => {
    it("checks Show spur tracks when showSpurs is on", () => {
        renderFilters({ showSpurs: true });
        expect(checkbox("showSpurs")).toBeChecked();
    });

    it("website-prop-hurricane-state-bugs: Show Max Wind Radii is checked when showMaxWindPoly is on", () => {
        renderFilters({ plotType: "Storm", showMaxWindPoly: true });
        expect(checkbox("showMaxWindPoly")).toBeChecked();
    });

    it("website-prop-hurricane-state-bugs: Show 34/50/64 Wind Radii is checked when showWindPoly is on", () => {
        renderFilters({ plotType: "Storm", showWindPoly: true });
        expect(checkbox("showWindPoly")).toBeChecked();
    });

    it("renders Only 6 Hour Points for the scatter plot", () => {
        renderFilters({ plotType: "Scatter Plot", only6Hour: true });
        expect(checkbox("only6Hour")).toBeInstanceOf(HTMLInputElement);
    });

    it("website-prop-hurricane-state-bugs: Only 6 Hour Points is checked when only6Hour is on", () => {
        renderFilters({ plotType: "Scatter Plot", only6Hour: true });
        expect(checkbox("only6Hour")).toBeChecked();
    });
});

describe("hurricane resize, hover, and track pick", () => {
    beforeEach(() => {
        server.use(
            http.get("*/hurricane/latest.json.gz", () => new HttpResponse(null, { status: 404 })),
            http.get("*/hurricane/core.json.gz", () => HttpResponse.json(core(storms))),
            http.get("*/hurricane/meta.json", () => HttpResponse.json({
                minSeason: 1900,
                maxSeason: 1900,
                dataThrough: "1900-09-08",
            })),
            http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
        );
    });

    it("shows a tooltip for the hovered track point", async () => {
        await renderMap();
        hoverFirstPoint();
        expect(screen.getByText("Name: KATRINA")).toBeInTheDocument();
    });

    it("opens the clicked storm", async () => {
        await renderMap();
        clickSecondPoint();
        expect(screen.getByRole("heading", { name: /KATRINA 1900/ })).toBeInTheDocument();
    });

    it("draws the storm track line", async () => {
        await renderMap();
        expect(deckLayers().some((layer) => layer.id === "line-layer")).toBe(true);
    });

    it("applies a map view change", async () => {
        await renderMap();
        act(() => {
            lastDeckProps.current.onViewStateChange({ viewState: movedView });
        });
        await waitFor(() => expect(lastDeckProps.current.viewState.longitude).toBe(movedView.longitude));
    });

    it("website-prop-hurricane-state-bugs: a resize keeps the current view", async () => {
        await renderMap();
        act(() => {
            lastDeckProps.current.onViewStateChange({ viewState: movedView });
        });
        await waitFor(() => expect(lastDeckProps.current.viewState.longitude).toBe(movedView.longitude));
        vi.useFakeTimers();
        try {
            window.dispatchEvent(new Event("resize"));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(100);
            });
        } finally {
            vi.useRealTimers();
        }
        expect(lastDeckProps.current.viewState).toMatchObject(movedView);
    });

    it("website-prop-hurricane-state-bugs: closing a storm clears the hover tooltip", async () => {
        await renderMap();
        hoverFirstPoint();
        clickSecondPoint();
        fireEvent.click(screen.getByRole("button", { name: "Close storm details" }));
        expect(screen.queryByText("Name: KATRINA")).not.toBeInTheDocument();
    });

    it("website-prop-hurricane-state-bugs: changing the plot mode clears the hover tooltip", async () => {
        await renderMap();
        hoverFirstPoint();
        fireEvent.change(document.querySelector('select[name="plotType"]'), {
            target: { value: "Scatter Plot" },
        });
        expect(screen.queryByText("Name: KATRINA")).not.toBeInTheDocument();
    });

    it("website-prop-hurricane-state-bugs: a touch clears the hover tooltip", async () => {
        await renderMap();
        hoverFirstPoint();
        fireEvent.touchStart(document.querySelector(".hurricane-page"));
        expect(screen.queryByText("Name: KATRINA")).not.toBeInTheDocument();
    });

    it("website-prop-hurricane-state-bugs: clicking a track point selects that point", async () => {
        await renderMap();
        const layers = deckLayers();
        const lineIndex = layers.findIndex((layer) => layer.id === "line-layer");
        const pointIndex = layers.findIndex((layer) => layer.id === "scatterplot-layer");
        expect(pointIndex).toBeGreaterThan(lineIndex);
        clickSecondPoint();
        expect(screen.getByText(/Date\/Time:/)).toHaveTextContent(secondPoint.date_time);
    });

    it("website-prop-hurricane-state-bugs: clicking the track line selects the source fix", async () => {
        const thirdPoint = {
            ...secondPoint,
            date_time: "1900-09-08 12:00:00",
            longitude: -90.1,
            latitude: 28.4,
            wind: 100,
            pressure: 950,
            hours: 12,
        };
        server.use(
            http.get("*/hurricane/latest.json.gz", () => new HttpResponse(null, { status: 404 })),
            http.get("*/hurricane/core.json.gz", () => HttpResponse.json(core({
                [SID]: { ...storms[SID], track_points: [firstPoint, secondPoint, thirdPoint] },
            }))),
        );
        await renderMap();
        const line = deckLayers().find((layer) => layer.id === "line-layer");
        const segment = line.props.data[1];
        expect(segment.source).toMatchObject({
            id: secondPoint.id,
            date_time: secondPoint.date_time,
            longitude: secondPoint.longitude,
            latitude: secondPoint.latitude,
        });
        act(() => {
            line.props.onClick({ object: segment });
        });
        expect(screen.getByText(/Date\/Time:/)).toHaveTextContent(secondPoint.date_time);
    });

    it("website-prop-hurricane-state-bugs: the storm track line is pickable", async () => {
        await renderMap();
        const line = deckLayers().find((layer) => layer.id === "line-layer");
        expect(line.props.pickable).toBe(true);
        expect(typeof line.props.onClick).toBe("function");
    });
});

describe("storm pressure series", () => {
    function renderSeries() {
        const view = render(
            <StormInfo
                stormInfo={storms[SID]}
                selectedPoint={0}
                onChange={() => {}}
                exitStormInfo={() => {}}
            />
        );
        return chartSeries(view.container);
    }

    it("keeps a recorded pressure on the chart series", () => {
        const series = renderSeries();
        expect(series).toHaveLength(2);
        expect(series[1].pressure).toBe(965);
    });

    it("website-prop-hurricane-state-bugs: a missing pressure is absent from the chart series", () => {
        const series = renderSeries();
        expect(series[0].pressure ?? null).toBeNull();
    });
});

describe("hurricane first load", () => {
    it("applies a name typed before the storms arrive, across every season", async () => {
        let release;
        const held = new Promise(resolve => { release = resolve; });
        server.use(
            http.get("*/hurricane/latest.json.gz", () => new HttpResponse(null, { status: 404 })),
            http.get("*/hurricane/core.json.gz", async () => { await held; return HttpResponse.json(core(storms)); }),
            http.get("*/hurricane/meta.json", () => HttpResponse.json({ minSeason: 1900, maxSeason: 2027, dataThrough: "2026-11-17" })),
            http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
        );
        window.localStorage.setItem("hurricaneHelpSeen", "1");
        render(<MemoryRouter><Hurricane /></MemoryRouter>);
        fireEvent.change(screen.getByRole("textbox", { name: "Name:" }), { target: { value: "KAT" } });
        release();
        expect(await screen.findByText("1 storm")).toBeInTheDocument();
        expect(screen.getByRole("spinbutton", { name: "Min Year:" })).toHaveValue(1900);
        expect(lastDeckProps.current.viewState.zoom).toBe(8);
    });

    it.each([800, 1024, 1440])("keeps a storm clear of both panels at %ipx", (width) => {
        const { left, right } = desktopStormPadding(width, true);
        expect(width - left - right).toBeGreaterThanOrEqual(200);
        if (width >= 1024) expect(Math.min(left, right)).toBeGreaterThanOrEqual(360);
    });
});

describe("hurricane keyboard shortcuts", () => {
    beforeEach(() => {
        server.use(
            http.get("*/hurricane/latest.json.gz", () => new HttpResponse(null, { status: 404 })),
            http.get("*/hurricane/core.json.gz", () => HttpResponse.json(core(storms))),
            http.get("*/hurricane/meta.json", () => HttpResponse.json({
                minSeason: 1900,
                maxSeason: 1900,
                dataThrough: "1900-09-08",
            })),
            http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
        );
    });

    function key(type, key, opts = {}, target = window) {
        const evt = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...opts });
        target.dispatchEvent(evt);
        return evt;
    }

    function expectSelectedPoint(point) {
        expect(screen.getByText(`Date/Time: ${point.date_time}`)).toBeInTheDocument();
    }

    it.each([
        { modifier: "Ctrl", options: { ctrlKey: true } },
        { modifier: "Meta", options: { metaKey: true } },
        { modifier: "Alt", options: { altKey: true } },
        { modifier: "Shift", options: { shiftKey: true } },
    ])("does not pan or step on $modifier modified chords", async ({ options }) => {
        await renderMap();
        clickSecondPoint();
        expectSelectedPoint(secondPoint);
        const { latitude, longitude } = lastDeckProps.current.viewState;

        act(() => { key("keydown", "ArrowLeft", options); });
        expectSelectedPoint(secondPoint);
        act(() => { key("keydown", "w", options); });

        expectSelectedPoint(secondPoint);
        expect(lastDeckProps.current.viewState).toMatchObject({ latitude, longitude });
    });

    it("suspends stepping and panning while Help is open with a storm selected", async () => {
        await renderMap();
        clickSecondPoint();
        fireEvent.click(screen.getByRole("button", { name: "Open help" }));
        expect(screen.getByRole("dialog", { name: /Hurricane Explorer/ })).toBeInTheDocument();
        const { latitude, longitude } = lastDeckProps.current.viewState;

        act(() => { key("keydown", "ArrowLeft"); });
        act(() => { key("keydown", "d"); });

        expectSelectedPoint(secondPoint);
        expect(lastDeckProps.current.viewState).toMatchObject({ latitude, longitude });
    });

    it("steps with an ordinary ArrowRight after Help actually opens and closes", async () => {
        await renderMap();
        clickFirstPoint();
        fireEvent.click(screen.getByRole("button", { name: "Open help" }));
        expect(screen.getByRole("dialog", { name: /Hurricane Explorer/ })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Close help" }));
        expect(screen.queryByRole("dialog", { name: /Hurricane Explorer/ })).not.toBeInTheDocument();

        act(() => { key("keydown", "ArrowRight"); });

        expectSelectedPoint(secondPoint);
    });

    it("restores stepping and panning when an open phone drawer becomes desktop controls", async () => {
        const originalWidth = window.innerWidth;
        const listeners = new Set();
        let mobile = true;
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
        vi.spyOn(window, "matchMedia").mockImplementation(query => ({
            matches: query.includes("max-width: 768px") ? mobile : false,
            media: query,
            addEventListener(type, listener) { if (type === "change") listeners.add(listener); },
            removeEventListener(type, listener) { listeners.delete(listener); },
            addListener(listener) { listeners.add(listener); },
            removeListener(listener) { listeners.delete(listener); },
            dispatchEvent: () => false,
        }));
        try {
            await renderMap();
            clickFirstPoint();
            fireEvent.click(screen.getByRole("button", { name: "Controls" }));
            expect(screen.getByRole("dialog", { name: "Controls" })).toBeInTheDocument();

            mobile = false;
            Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
            act(() => listeners.forEach(listener => listener()));
            expect(screen.queryByRole("dialog", { name: "Controls" })).not.toBeInTheDocument();
            act(() => { key("keydown", "ArrowRight"); });
            expectSelectedPoint(secondPoint);

            const { longitude } = lastDeckProps.current.viewState;
            act(() => { key("keydown", "d"); });
            expect(lastDeckProps.current.viewState.longitude).toBeGreaterThan(longitude);
        } finally {
            Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
        }
    });

    it("suspends shortcuts in the phone Controls drawer without intercepting dialog keys", async () => {
        const originalWidth = window.innerWidth;
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
        vi.spyOn(window, "matchMedia").mockImplementation(query => ({
            matches: query.includes("max-width: 768px"),
            media: query,
            addEventListener() {},
            removeEventListener() {},
            addListener() {},
            removeListener() {},
            dispatchEvent: () => false,
        }));
        try {
            await renderMap();
            clickFirstPoint();
            fireEvent.click(screen.getByRole("button", { name: "Controls" }));
            const dialog = screen.getByRole("dialog", { name: "Controls" });
            const { latitude, longitude } = lastDeckProps.current.viewState;

            act(() => { key("keydown", "ArrowRight", {}, dialog); });
            act(() => { key("keydown", "d", {}, dialog); });
            expectSelectedPoint(firstPoint);
            expect(lastDeckProps.current.viewState).toMatchObject({ latitude, longitude });

            const minYear = screen.getByRole("spinbutton", { name: "Min Year:" });
            minYear.focus();
            const tab = key("keydown", "Tab", {}, minYear);
            const shiftTab = key("keydown", "Tab", { shiftKey: true }, minYear);
            expect(tab.defaultPrevented).toBe(false);
            expect(shiftTab.defaultPrevented).toBe(false);

            act(() => { key("keydown", "Escape", {}, dialog); });
            expect(screen.queryByRole("dialog", { name: "Controls" })).not.toBeInTheDocument();
        } finally {
            Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
        }
    });
});
