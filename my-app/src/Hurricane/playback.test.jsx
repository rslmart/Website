import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import Hurricane from "./Hurricane";
import { server } from "../test/networkGuard";

vi.mock("@deck.gl/react", () => ({
    default: React.forwardRef(function MockDeckGL(props, ref) {
        return <div ref={ref}>{props.children}</div>;
    }),
}));

function stormEntry(id, name, season) {
    return {
        id, name, basin: "NA", season, number: 1, max_wind: 90, track_type: "main",
        status_list: ["HU"], record_type_list: [],
        points: {
            date_time: [0, 6, 12].map(h => `${season}-09-01 ${String(h).padStart(2, "0")}:00:00`),
            status: ["HU", "HU", "HU"],
            record_type: ["", "", ""],
            latitude: [20, 21, 22],
            longitude: [-60, -61, -62],
            wind: [90, 90, 90],
        },
    };
}

// NEW has no imagery (no ATCF id). OLD has HURSAT frames, which jsdom never loads.
const NEW = stormEntry("2026245N20300", "NEWBIE", 2026);
const OLD = stormEntry("2005245N20300", "OLDIE", 2005);

async function openStorm(storm, { reducedMotion = false } = {}) {
    if (reducedMotion) {
        vi.spyOn(window, "matchMedia").mockImplementation(query => ({
            matches: query.includes("prefers-reduced-motion"),
            media: query,
            addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
            dispatchEvent: () => false,
        }));
    }
    server.use(
        http.get("*/hurricane/latest.json.gz", () => HttpResponse.json({ fromSeason: 2025, storms: [NEW] })),
        http.get("*/hurricane/core.json.gz", () => HttpResponse.json({ storms: [storm, NEW] })),
        http.get("*/hurricane/meta.json", () => HttpResponse.json({ minSeason: 1960, maxSeason: 2027, dataThrough: "2026-09-01" })),
        http.get("*/hurricane/gridsat/frames.json", () => HttpResponse.json({ frames: [] })),
    );
    window.history.replaceState(null, "", `/Hurricane?storm=${storm.id}&pt=0`);
    window.localStorage.setItem("hurricaneHelpSeen", "1");
    const view = render(<MemoryRouter><Hurricane /></MemoryRouter>);
    await screen.findByRole("heading", { name: new RegExp(storm.name) });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    return view;
}

const pointTime = () => screen.getByText(/Date\/Time:/).textContent;
const tick = (ms) => act(() => { vi.advanceTimersByTime(ms); });
const play = () => fireEvent.click(screen.getByRole("button", { name: /^(Play|Pause) storm track$/ }));

afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
});

describe("storm playback", () => {
    it("steps each interval, stops at the last point, writes the link once, and restarts from the first", async () => {
        await openStorm(NEW);
        const replace = vi.spyOn(window.history, "replaceState");
        play();
        expect(screen.getByRole("button", { name: "Pause storm track" })).toHaveTextContent("Pause");
        tick(599);
        expect(pointTime()).toContain("00:00:00");
        tick(1);
        expect(pointTime()).toContain("06:00:00");
        tick(600);
        expect(pointTime()).toContain("12:00:00");
        expect(replace).not.toHaveBeenCalled();
        tick(600);
        expect(screen.getByRole("button", { name: "Play storm track" })).toBeInTheDocument();
        expect(window.location.search).toBe(`?storm=${NEW.id}&pt=2`);
        expect(replace).toHaveBeenCalledTimes(1);

        play();
        expect(pointTime()).toContain("00:00:00");
        expect(screen.getByRole("button", { name: "Pause storm track" })).toBeInTheDocument();
    });

    it("waits for the image, holds the last one while the next loads, gives up at the cap, and drops it on pause", async () => {
        await openStorm(OLD);
        const loading = () => document.querySelector("img[aria-hidden]");
        play();
        tick(600);
        expect(pointTime()).toContain("00:00:00");
        fireEvent.load(loading());
        expect(pointTime()).toContain("06:00:00");

        // Point 1 is loading: point 0's image stays, with its own label.
        expect(screen.queryByText("Loading imagery…")).toBeNull();
        expect(screen.getByRole("img", { name: /near 2005-09-01 00:00/ })).toBeVisible();
        tick(2499);
        expect(pointTime()).toContain("06:00:00");
        tick(1);
        expect(pointTime()).toContain("12:00:00");

        play();
        expect(screen.queryByRole("img")).toBeNull();
        expect(screen.getByText("Loading imagery…")).toBeInTheDocument();
    });

    it("loads again for a neighbouring point that shares the same image file", async () => {
        // 06:00 and 06:30 both snap to the 06:00 frame.
        const TWIN = { ...OLD, points: { ...OLD.points, date_time: ["2005-09-01 06:00:00", "2005-09-01 06:30:00", "2005-09-01 12:00:00"] } };
        await openStorm(TWIN);
        const first = document.querySelector("img[aria-hidden]");
        fireEvent.load(first);
        fireEvent.click(screen.getByRole("button", { name: "Next track point" }));
        const second = document.querySelector("img[aria-hidden]");
        expect(second.src).toBe(first.src);
        expect(second).not.toBe(first);
        fireEvent.load(second);
        expect(screen.queryByText("Loading imagery…")).toBeNull();
    });

    it("fetches the next points' images ahead, only while playing", async () => {
        const urls = [];
        vi.stubGlobal("Image", class { set src(url) { urls.push(url); } });
        await openStorm(OLD);
        expect(urls).toEqual([]);
        play();
        expect(urls.map(url => url.slice(-16))).toEqual(["200509010600.jpg", "200509011200.jpg"]);
        vi.unstubAllGlobals();
    });

    it("stops on a manual step, when the page is hidden, and on unmount with no timer left", async () => {
        const view = await openStorm(NEW);
        play();
        act(() => { fireEvent.keyDown(window, { key: "ArrowRight" }); });
        expect(pointTime()).toContain("06:00:00");
        expect(screen.getByRole("button", { name: "Play storm track" })).toBeInTheDocument();
        tick(3000);
        expect(pointTime()).toContain("06:00:00");

        play();
        const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        act(() => { document.dispatchEvent(new Event("visibilitychange")); });
        expect(screen.getByRole("button", { name: "Play storm track" })).toBeInTheDocument();
        hidden.mockRestore();

        play();
        view.unmount();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("offers no Play with reduced motion and keeps manual stepping", async () => {
        await openStorm(NEW, { reducedMotion: true });
        expect(screen.queryByRole("button", { name: /storm track/ })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Next track point" }));
        expect(pointTime()).toContain("06:00:00");
    });
});
