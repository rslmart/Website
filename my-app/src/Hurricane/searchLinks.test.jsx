import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

function stormEntry(id, name, season, { basin = "NA", wind = 90, track = "main", month = "09" } = {}) {
    return {
        id, name, basin, season, number: 1, max_wind: wind, track_type: track,
        status_list: ["HU"], record_type_list: [],
        points: {
            date_time: [0, 6, 12].map(h => `${season}-${month}-01 ${String(h).padStart(2, "0")}:00:00`),
            status: ["HU", "HU", "HU"],
            record_type: ["", "", ""],
            latitude: [20, 21, 22],
            longitude: [-60, -61, -62],
            wind: [wind, wind, wind],
        },
    };
}

// Two KATRINAs differ only by basin and dates. The spur is hidden by default.
const KAT_NA = stormEntry("2005236N23285", "KATRINA", 2005, { month: "08" });
const KAT_EP = stormEntry("1967245N15250", "KATRINA", 1967, { basin: "EP", wind: 40 });
const SPUR = stormEntry("1990245N20280", "SPURRY", 1990, { track: "PROVISIONAL_spur" });
const NEW = stormEntry("2026245N20300", "NEWBIE", 2026);
const CORE = { storms: [KAT_EP, SPUR, KAT_NA, NEW] };

let releaseCore;

function serve({ core } = {}) {
    const held = new Promise(resolve => { releaseCore = resolve; });
    server.use(
        http.get("*/hurricane/latest.json.gz", () => HttpResponse.json({ fromSeason: 2025, storms: [NEW] })),
        http.get("*/hurricane/core.json.gz", core || (async () => { await held; return HttpResponse.json(CORE); })),
        http.get("*/hurricane/meta.json", () => HttpResponse.json({ minSeason: 1960, maxSeason: 2027, dataThrough: "2026-09-01" })),
        http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
    );
}

function drawnIds() {
    const scatter = (lastDeckProps.current?.layers ?? []).flat(Infinity).filter(Boolean)
        .find(l => l.id === "scatterplot-layer");
    return [...new Set((scatter?.props.data ?? []).map(p => p.id))].sort();
}

function renderAt(url, { helpSeen = true } = {}) {
    window.history.replaceState({ idx: 4, key: "router" }, "", url);
    if (helpSeen) window.localStorage.setItem("hurricaneHelpSeen", "1");
    render(<MemoryRouter><Hurricane /></MemoryRouter>);
}

const heading = (name) => screen.findByRole("heading", { name });
const pointTime = () => screen.getByText(/Date\/Time:/).textContent;

beforeEach(() => {
    releaseCore = null;
    window.localStorage.clear();
});
afterEach(() => {
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
});

describe("storm search", () => {
    it("opens a result with Tab and Enter and moves focus to the storm panel", async () => {
        serve();
        renderAt("/Hurricane");
        const user = userEvent.setup();
        releaseCore();
        await user.type(await screen.findByRole("textbox", { name: "Name:" }), "kat");
        const results = await screen.findByRole("list", { name: "Matching storms" });
        const buttons = within(results).getAllByRole("button");
        expect(buttons.map(b => b.textContent)).toEqual([
            "KATRINA 2005North Atlantic · Aug 1 – Aug 1 · Cat 2",
            "KATRINA 1967East Pacific · Sep 1 – Sep 1 · TS",
        ]);
        await user.tab();
        expect(buttons[0]).toHaveFocus();
        await user.keyboard("{Enter}");
        const title = await heading(/KATRINA 2005/);
        await waitFor(() => expect(title).toHaveFocus());
        expect(screen.queryByRole("list", { name: "Matching storms" })).toBeNull();
    });

    it("lists one chosen season's storms", async () => {
        serve();
        renderAt("/Hurricane");
        releaseCore();
        await waitFor(() => expect(drawnIds()).toEqual([NEW.id]));
        expect(screen.queryByRole("list", { name: "Matching storms" })).toBeNull();
        fireEvent.change(screen.getByRole("spinbutton", { name: "Min Year:" }), { target: { name: "minYear", value: "2005" } });
        fireEvent.change(screen.getByRole("spinbutton", { name: "Max Year:" }), { target: { name: "maxYear", value: "2005" } });
        const results = screen.getByRole("list", { name: "Matching storms" });
        expect(within(results).getByRole("button")).toHaveTextContent("KATRINA 2005");
    });

    it("tells unnamed storms with the same basin, dates and category apart", async () => {
        const twins = ["1980199N31284", "1980200N25270"].map(id => stormEntry(id, "UNNAMED", 1980));
        serve({ core: () => HttpResponse.json({ storms: [...twins, NEW] }) });
        renderAt("/Hurricane");
        await userEvent.setup().type(await screen.findByRole("textbox", { name: "Name:" }), "unnamed");
        const results = await screen.findByRole("list", { name: "Matching storms" });
        expect(new Set(within(results).getAllByRole("button").map(b => b.textContent)).size).toBe(2);
    });

    it("closes the phone Controls drawer when a result is chosen", async () => {
        vi.spyOn(window, "matchMedia").mockImplementation(query => ({
            matches: query.includes("max-width: 768px"),
            media: query,
            addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
            dispatchEvent: () => false,
        }));
        serve();
        renderAt("/Hurricane");
        const user = userEvent.setup();
        releaseCore();
        await waitFor(() => expect(drawnIds()).toEqual([NEW.id]));
        // The drawer hands focus back to this button when it closes.
        await user.click(screen.getByRole("button", { name: "Controls" }));
        await user.type(screen.getByRole("textbox", { name: "Name:" }), "NEW");
        await user.click(await screen.findByRole("button", { name: /NEWBIE 2026/ }));
        expect(screen.queryByRole("dialog", { name: "Controls" })).toBeNull();
        const title = await heading(/NEWBIE 2026/);
        await waitFor(() => expect(title).toHaveFocus());
    });
});

describe("storm links", () => {
    it("opens ?storm=SID&pt=n after the data loads and dismisses first-visit help", async () => {
        serve();
        renderAt(`/Hurricane?storm=${NEW.id}&pt=2`, { helpSeen: false });
        expect(await heading(/NEWBIE 2026/)).toBeInTheDocument();
        expect(pointTime()).toContain("2026-09-01 12:00:00");
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it.each(["abc", "99", "-1", ""])("falls back to the first point for pt=%s", async (pt) => {
        serve();
        renderAt(`/Hurricane?storm=${NEW.id}&pt=${pt}`);
        expect(await heading(/NEWBIE 2026/)).toBeInTheDocument();
        expect(pointTime()).toContain("2026-09-01 00:00:00");
    });

    it("waits for the core before opening an older storm, then reports an unknown one only after it", async () => {
        serve();
        renderAt(`/Hurricane?storm=${KAT_NA.id}&pt=1`);
        expect(await screen.findByText(`Opening storm ${KAT_NA.id} once older seasons load…`)).toBeInTheDocument();
        releaseCore();
        expect(await heading(/KATRINA 2005/)).toBeInTheDocument();
        expect(pointTime()).toContain("2005-08-01 06:00:00");
        expect(screen.queryByText(/Opening storm/)).toBeNull();
    });

    it.each([KAT_NA, NEW])("opens when both data files beat meta.json ($id)", async (storm) => {
        // An earlier test's click left in window.event makes React commit early.
        vi.spyOn(window, "event", "get").mockReturnValue(undefined);
        serve({ core: () => HttpResponse.json(CORE) });
        let releaseMeta;
        const held = new Promise(resolve => { releaseMeta = resolve; });
        server.use(http.get("*/hurricane/meta.json", async () => {
            await held;
            return HttpResponse.json({ minSeason: 1960, maxSeason: 2027, dataThrough: "2026-09-01" });
        }));
        renderAt(`/Hurricane?storm=${storm.id}&pt=1`);
        await act(() => new Promise(resolve => setTimeout(resolve, 100)));
        releaseMeta();
        expect(await heading(new RegExp(`${storm.name} ${storm.season}`))).toBeInTheDocument();
        await act(() => new Promise(resolve => setTimeout(resolve, 50)));
        expect(screen.getByRole("button", { name: "Close storm details" })).toBeInTheDocument();
        expect(window.location.search).toBe(`?storm=${storm.id}&pt=1`);
    });

    it("gives way to a storm the visitor opens while it waits", async () => {
        serve();
        renderAt(`/Hurricane?storm=${KAT_NA.id}`);
        const user = userEvent.setup();
        await screen.findByText(/^Opening storm/);
        await user.type(screen.getByRole("textbox", { name: "Name:" }), "NEW");
        expect(screen.queryByText(/^Opening storm/)).toBeNull();
        expect(window.location.search).toBe("");
        await user.click(await screen.findByRole("button", { name: /NEWBIE 2026/ }));
        fireEvent.click(await screen.findByRole("button", { name: "Close storm details" }));
        releaseCore();
        await waitFor(() => expect(screen.queryByText(/Loading seasons before/)).toBeNull());
        expect(screen.queryByRole("button", { name: "Close storm details" })).toBeNull();
        expect(window.location.search).toBe("");
    });

    it("gives way to a Mode the visitor picks while it waits", async () => {
        serve();
        renderAt(`/Hurricane?storm=${KAT_NA.id}`);
        await screen.findByText(/^Opening storm/);
        fireEvent.change(screen.getByRole("combobox", { name: "Mode:" }), { target: { name: "plotType", value: "Heatmap" } });
        expect(screen.queryByText(/^Opening storm/)).toBeNull();
        releaseCore();
        await waitFor(() => expect(screen.queryByText(/Loading seasons before/)).toBeNull());
        expect(screen.queryByRole("button", { name: "Close storm details" })).toBeNull();
        expect(window.location.search).toBe("");
    });

    it("ignores an id that names an object property", async () => {
        serve();
        renderAt("/Hurricane?storm=constructor");
        releaseCore();
        expect(await screen.findByText("No storm constructor in the data.")).toBeInTheDocument();
    });

    it("says an unknown storm is missing once all data is in", async () => {
        serve();
        renderAt("/Hurricane?storm=NOPE");
        expect(await screen.findByText("Opening storm NOPE once older seasons load…")).toBeInTheDocument();
        releaseCore();
        expect(await screen.findByText("No storm NOPE in the data.")).toBeInTheDocument();
    });

    it("says an older storm is not in the loaded seasons when the core fails", async () => {
        serve({ core: () => new HttpResponse(null, { status: 500 }) });
        renderAt(`/Hurricane?storm=${KAT_NA.id}`);
        expect(await screen.findByText(`Storm ${KAT_NA.id} is not in the seasons that loaded.`)).toBeInTheDocument();
    });

    it("draws a filter-hidden storm without touching the filters, and closing brings them back", async () => {
        serve();
        renderAt(`/Hurricane?storm=${SPUR.id}`);
        releaseCore();
        expect(await heading(/SPURRY 1990/)).toBeInTheDocument();
        expect(drawnIds()).toEqual([SPUR.id]);
        expect(screen.getByRole("checkbox", { name: "Show spur tracks:" })).not.toBeChecked();
        expect(screen.getByRole("spinbutton", { name: "Min Year:" })).toHaveValue(2026);

        fireEvent.click(screen.getByRole("button", { name: "Close storm details" }));
        expect(drawnIds()).toEqual([NEW.id]);
    });

    it("replaces the history entry on step and close, keeping other parameters, the hash and the state", async () => {
        serve();
        renderAt(`/Hurricane?from=mail&storm=${NEW.id}#map`);
        const length = window.history.length;
        expect(await heading(/NEWBIE 2026/)).toBeInTheDocument();
        expect(window.location.search).toBe(`?from=mail&storm=${NEW.id}&pt=0`);

        fireEvent.click(screen.getByRole("button", { name: "Next track point" }));
        act(() => { fireEvent.keyDown(window, { key: "ArrowRight" }); });
        expect(window.location.search).toBe(`?from=mail&storm=${NEW.id}&pt=2`);

        fireEvent.click(screen.getByRole("button", { name: "Close storm details" }));
        expect(window.location.search).toBe("?from=mail");
        expect(window.location.hash).toBe("#map");
        expect(window.history.state).toEqual({ idx: 4, key: "router" });
        expect(window.history.length).toBe(length);
    });
});
