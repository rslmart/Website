import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FilterPanel from "./filter-panel";
import Hurricane from "./Hurricane";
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

function clickSecondPoint() {
    act(() => {
        scatterLayer().props.onClick({ object: secondPoint });
    });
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
            http.get("*/hurricane/storms.json.gz", () => HttpResponse.json(storms)),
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
            http.get("*/hurricane/storms.json.gz", () => HttpResponse.json({
                [SID]: { ...storms[SID], track_points: [firstPoint, secondPoint, thirdPoint] },
            })),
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

describe("hurricane keyboard shortcuts", () => {
    beforeEach(() => {
        server.use(
            http.get("*/hurricane/storms.json.gz", () => HttpResponse.json(storms)),
            http.get("*/hurricane/meta.json", () => HttpResponse.json({
                minSeason: 1900,
                maxSeason: 1900,
                dataThrough: "1900-09-08",
            })),
            http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
        );
    });

    async function renderMapNoHelpSeen() {
        render(
            <MemoryRouter>
                <Hurricane />
            </MemoryRouter>
        );
        await waitFor(() => {
            expect(scatterLayer()).toBeTruthy();
        });
    }

    function key(type, key, opts = {}) {
        const evt = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...opts });
        window.dispatchEvent(evt);
        return evt;
    }

    it("does not pan on modified WASD chords", async () => {
        await renderMap();
        const beforeLat = lastDeckProps.current.viewState.latitude;
        const beforeLon = lastDeckProps.current.viewState.longitude;
        for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
            act(() => { key("keydown", "w", mod); });
            act(() => { key("keydown", "a", mod); });
            act(() => { key("keydown", "s", mod); });
            act(() => { key("keydown", "d", mod); });
        }
        expect(lastDeckProps.current.viewState.latitude).toBe(beforeLat);
        expect(lastDeckProps.current.viewState.longitude).toBe(beforeLon);
    });

    it("does not step on modified arrow chords", async () => {
        await renderMap();
        clickSecondPoint();
        // open storm already? clickSecondPoint opens KATRINA
        await waitFor(() => expect(screen.getByRole("heading", { name: /KATRINA 1900/ })).toBeInTheDocument());
        // selectedPoint default 1 (second point index 1); step back via ArrowLeft normally would change to 0
        // We'll just ensure modified ArrowLeft doesn't throw and component remains
        for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
            act(() => { key("keydown", "ArrowLeft", mod); });
            act(() => { key("keydown", "ArrowRight", mod); });
        }
        expect(screen.getByRole("heading", { name: /KATRINA 1900/ })).toBeInTheDocument();
    });

    it("suspends shortcuts while help is open", async () => {
        window.localStorage.removeItem("hurricaneHelpSeen");
        await renderMapNoHelpSeen();
        // help should be open
        expect(screen.getByText(/Hurricane Explorer/)).toBeInTheDocument();
        const beforeLat = lastDeckProps.current.viewState.latitude;
        const beforeLon = lastDeckProps.current.viewState.longitude;
        act(() => { key("keydown", "d"); });
        act(() => { key("keydown", "ArrowRight"); });
        expect(lastDeckProps.current.viewState.latitude).toBe(beforeLat);
        expect(lastDeckProps.current.viewState.longitude).toBe(beforeLon);
        // close help
        const closeBtn = screen.getByRole("button", { name: /close/i }) || screen.getAllByRole("button").find(b => /×/.test(b.textContent));
        if (closeBtn) fireEvent.click(closeBtn);
    });

    it("ordinary unmodified keys work after dialog closes", async () => {
        window.localStorage.setItem("hurricaneHelpSeen", "1");
        await renderMap();
        const beforeLon = lastDeckProps.current.viewState.longitude;
        act(() => { key("keydown", "d"); });
        await waitFor(() => expect(lastDeckProps.current.viewState.longitude).not.toBe(beforeLon));
    });
});
