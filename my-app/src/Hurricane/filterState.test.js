import { describe, expect, it, vi } from "vitest";
import { PLOT_TYPES } from "./Hurricane";
import { filteredStormData, patchFilterState } from "./filterState";

function point(overrides) {
    return {
        id: "MAIN",
        year: 2005,
        month: 8,
        wind: 80,
        pressure: 960,
        status: "HU",
        record_type: "L",
        hours: 6,
        minutes: 0,
        ...overrides,
    };
}

function storm(overrides = {}) {
    const track = overrides.track_points || [
        point({ month: 8, pressure: null }),
        point({ month: 8, wind: null, hours: 0 }),
        point({ month: 8 }),
        point({ month: 9, hours: 12 }),
    ];
    return {
        id: "MAIN",
        name: "KATRINA",
        basin: "NA",
        season: 2005,
        max_wind: 150,
        min_pressure: 902,
        status_list: ["TS", "HU"],
        record_type_list: ["L"],
        track_type: "main",
        track_points: track,
        ...overrides,
    };
}

function view(overrides = {}) {
    const main = storm();
    const spur = storm({
        id: "SPUR",
        name: "KATRINA",
        track_type: "spur",
        max_wind: 40,
        track_points: [point({ id: "SPUR", wind: 40, hours: 3, minutes: 0, record_type: "" })],
    });
    const andrew = storm({
        id: "ANDREW",
        name: "ANDREW",
        basin: "EP",
        season: 1992,
        max_wind: 50,
        min_pressure: 990,
        status_list: ["TS"],
        record_type_list: [],
        track_points: [point({ id: "ANDREW", year: 1992, month: 6, wind: 50, pressure: 990, status: "TS", record_type: "" })],
    });
    const storms = { MAIN: main, SPUR: spur, ANDREW: andrew };
    return {
        plotType: PLOT_TYPES.STORM,
        basin: "ALL",
        name: "",
        minYear: 1900,
        maxYear: 2026,
        minMonth: 1,
        maxMonth: 12,
        minWind: 0,
        maxWind: 190,
        filterByPressure: false,
        minPressure: 870,
        maxPressure: 1024,
        systemStatus: "",
        landfall: false,
        showSpurs: false,
        only6Hour: false,
        stormInfo: null,
        storms,
        ...overrides,
    };
}

describe("hurricane control state", () => {
    it("copies each filter control into the next patch", () => {
        const state = view();
        expect(patchFilterState(state, { target: { name: "name", value: "kat" } })).toMatchObject({ name: "kat" });
        expect(patchFilterState(state, { target: { name: "minYear", value: "2000" } })).toEqual({ minYear: "2000", yearsChosen: true });
        expect(patchFilterState(state, { target: { name: "maxYear", value: "2005" } })).toEqual({ maxYear: "2005", yearsChosen: true });
        expect(patchFilterState(state, { target: { name: "minMonth", value: "6" } })).toEqual({ minMonth: "6" });
        expect(patchFilterState(state, { target: { name: "maxMonth", value: "11" } })).toEqual({ maxMonth: "11" });
        expect(patchFilterState(state, { target: { name: "minWind", value: "64" } })).toEqual({ minWind: "64" });
        expect(patchFilterState(state, { target: { name: "maxWind", value: "100" } })).toEqual({ maxWind: "100" });
        expect(patchFilterState(state, { target: { name: "filterByPressure", checked: true } })).toEqual({ filterByPressure: true });
        expect(patchFilterState(state, { target: { name: "minPressure", value: "900" } })).toEqual({ minPressure: "900" });
        expect(patchFilterState(state, { target: { name: "maxPressure", value: "980" } })).toEqual({ maxPressure: "980" });
        expect(patchFilterState(state, { target: { name: "systemStatus", value: "Hurricane" } })).toEqual({ systemStatus: "Hurricane" });
        expect(patchFilterState(state, { target: { name: "landfall", checked: true } })).toEqual({ landfall: true });
        expect(patchFilterState(state, { target: { name: "showSpurs", checked: true } })).toEqual({ showSpurs: true });
        expect(patchFilterState(state, { target: { name: "showMaxWindPoly", checked: true } })).toEqual({ showMaxWindPoly: true });
        expect(patchFilterState(state, { target: { name: "showWindPoly", checked: true } })).toEqual({ showWindPoly: true });
        expect(patchFilterState(state, { target: { name: "only6Hour", checked: true } })).toEqual({ only6Hour: true });
        expect(patchFilterState(state, { target: { name: "plotType", value: PLOT_TYPES.HEATMAP } })).toEqual({ plotType: PLOT_TYPES.HEATMAP });
        expect(patchFilterState(state, { target: { name: "basin", value: "NA" } })).toEqual({ basin: "NA" });
        expect(patchFilterState(state, { target: { name: "nope" } })).toEqual({});
    });

    it("opens, steps, and closes a storm without walking off the track", () => {
        const state = view({ selectedPoint: 0, stormInfo: null });
        const frame = vi.fn(() => ({ zoom: 5 }));
        const opened = patchFilterState(state, { target: { name: "selectStorm", value: { id: "MAIN" } } }, frame);
        expect(opened.stormInfo).toBe(state.storms.MAIN);
        expect(opened.stormSheetCollapsed).toBe(false);
        expect(opened.viewState).toEqual({ zoom: 5 });
        expect(frame).toHaveBeenCalledWith(state.storms.MAIN, false);

        const stepped = patchFilterState(
            { ...state, stormInfo: state.storms.MAIN, selectedPoint: 0 },
            { target: { name: "forwardSelectedPoint" } },
        );
        expect(stepped).toEqual({ selectedPoint: 1 });
        const last = state.storms.MAIN.track_points.length - 1;
        expect(patchFilterState(
            { ...state, stormInfo: state.storms.MAIN, selectedPoint: last },
            { target: { name: "forwardSelectedPoint" } },
        )).toEqual({});
        expect(patchFilterState(
            { ...state, stormInfo: state.storms.MAIN, selectedPoint: 1 },
            { target: { name: "backwardSelectedPoint" } },
        )).toEqual({ selectedPoint: 0 });
        expect(patchFilterState(state, { target: { name: "backwardSelectedPoint" } })).toEqual({});
        expect(patchFilterState(state, { target: { name: "selectedPoint", value: "1" } })).toEqual({ selectedPoint: 1 });
        expect(patchFilterState(
            { ...state, stormInfo: state.storms.MAIN, selectedPoint: 1 },
            { target: { name: "exitStorm" } },
        )).toEqual({ stormInfo: null, selectedPoint: 0, stormSheetCollapsed: false });
    });
});

describe("hurricane storm and point filters", () => {
    it("keeps storms that match basin, name, season, months, wind, pressure, status, and landfall", () => {
        const open = filteredStormData(view());
        expect(Object.keys(open.data).sort()).toEqual(["ANDREW", "MAIN"]);

        const named = filteredStormData(view({ name: "kat", basin: "NA", minYear: "2000", maxYear: "2010", minMonth: "7", maxMonth: "10" }));
        expect(Object.keys(named.data)).toEqual(["MAIN"]);

        const pressured = filteredStormData(view({
            filterByPressure: true,
            minPressure: 870,
            maxPressure: 950,
            systemStatus: "Hurricane",
            landfall: true,
            minWind: "64",
            maxWind: "190",
        }));
        expect(Object.keys(pressured.data)).toEqual(["MAIN"]);

        const withSpur = filteredStormData(view({ showSpurs: true, name: "kat" }));
        expect(Object.keys(withSpur.data).sort()).toEqual(["MAIN", "SPUR"]);
    });

    it("limits the storm list to the open storm", () => {
        const state = view();
        const open = filteredStormData({ ...state, stormInfo: state.storms.MAIN });
        expect(Object.keys(open.data)).toEqual(["MAIN"]);
    });

    it("drops spurs and missing wind from scatter points, and keeps off-hour points unless asked", () => {
        const scattered = filteredStormData(view({ plotType: PLOT_TYPES.SCATTER_PLOT }));
        expect(scattered.data.every(point => point.id !== "SPUR")).toBe(true);
        expect(scattered.data.some(point => point.wind == null)).toBe(false);
        expect(scattered.only6Hour).toBe(false);
        expect(scattered.data.some(point => point.hours === 12)).toBe(true);

        const synoptic = filteredStormData(view({ plotType: PLOT_TYPES.SCATTER_PLOT, only6Hour: true }));
        expect(synoptic.data.every(point => point.minutes === 0 && point.hours % 6 === 0)).toBe(true);

        const basin = filteredStormData(view({ plotType: PLOT_TYPES.SCATTER_PLOT, basin: "EP" }));
        expect(basin.data.length).toBeGreaterThan(0);
        expect(basin.data.every(point => point.id === "ANDREW")).toBe(true);
    });

    it("forces a 6-hour sample for heatmap and grid, unless landfall is on", () => {
        const heatmap = filteredStormData(view({ plotType: PLOT_TYPES.HEATMAP }));
        expect(heatmap.only6Hour).toBe(true);
        expect(heatmap.data.every(point => point.hours % 6 === 0 && point.minutes === 0)).toBe(true);

        const grid = filteredStormData(view({ plotType: PLOT_TYPES.GRID, landfall: true }));
        expect(grid.only6Hour).toBe(false);
        expect(grid.data.every(point => point.record_type === "L")).toBe(true);
        expect(grid.data.some(point => point.hours === 12)).toBe(true);

        const maxWind = filteredStormData(view({ plotType: PLOT_TYPES.MAX_WIND_GRID }));
        expect(maxWind.only6Hour).toBe(false);
        expect(maxWind.data.some(point => point.hours === 12)).toBe(true);
    });

    it("drops points outside the pressure window only when that filter is on", () => {
        const loose = filteredStormData(view({ plotType: PLOT_TYPES.SCATTER_PLOT, filterByPressure: false }));
        expect(loose.data.some(point => point.pressure == null)).toBe(true);
        const tight = filteredStormData(view({
            plotType: PLOT_TYPES.SCATTER_PLOT,
            filterByPressure: true,
            minPressure: 980,
            maxPressure: 1000,
        }));
        expect(tight.data.length).toBeGreaterThan(0);
        expect(tight.data.every(point => point.pressure >= 980 && point.pressure <= 1000)).toBe(true);
        const status = filteredStormData(view({ plotType: PLOT_TYPES.SCATTER_PLOT, systemStatus: "Tropical Storm" }));
        expect(status.data.length).toBeGreaterThan(0);
        expect(status.data.every(point => point.status === "TS")).toBe(true);
    });
});

describe("BOLAVEN cross-year month filter", () => {
    function bolavenStorm() {
        const start = Date.UTC(2017, 11, 29, 18);
        const trackPoints = Array.from({ length: 45 }, (_, index) => {
            const timestamp = new Date(start + index * 3 * 60 * 60 * 1000);
            return point({
                id: "2017364N07138",
                year: timestamp.getUTCFullYear(),
                month: timestamp.getUTCMonth() + 1,
                day: timestamp.getUTCDate(),
                hours: timestamp.getUTCHours(),
                minutes: timestamp.getUTCMinutes(),
                date_time: timestamp.toISOString().slice(0, 19).replace("T", " "),
                latitude: 7,
                longitude: 138,
            });
        });
        return storm({
            id: "2017364N07138",
            name: "BOLAVEN",
            season: 2018,
            track_points: trackPoints,
        });
    }
    function base(overrides = {}) {
        return view({
            storms: { "2017364N07138": bolavenStorm() },
            name: "",
            minYear: 2017,
            maxYear: 2018,
            ...overrides,
        });
    }

    it("uses the committed three-hourly fixes from December 2017 through January 2018", () => {
        const track = bolavenStorm().track_points;
        expect(track).toHaveLength(45);
        expect(track[0]).toMatchObject({
            date_time: "2017-12-29 18:00:00",
            year: 2017,
            month: 12,
            day: 29,
            hours: 18,
            minutes: 0,
        });
        expect(track[track.length - 1]).toMatchObject({
            date_time: "2018-01-04 06:00:00",
            year: 2018,
            month: 1,
            day: 4,
            hours: 6,
            minutes: 0,
        });
        expect(track.filter(p => p.month === 12)).toHaveLength(18);
        expect(track.filter(p => p.month === 1)).toHaveLength(27);
    });

    it("storm mode: June-only excludes the storm", () => {
        const out = filteredStormData(base({ plotType: PLOT_TYPES.STORM, minMonth: 6, maxMonth: 6 }));
        expect(Object.keys(out.data)).toEqual([]);
    });
    it("storm mode: December-only excludes the storm", () => {
        const out = filteredStormData(base({ plotType: PLOT_TYPES.STORM, minMonth: 12, maxMonth: 12 }));
        expect(Object.keys(out.data)).toEqual([]);
    });
    it("storm mode: January-only excludes the storm", () => {
        const out = filteredStormData(base({ plotType: PLOT_TYPES.STORM, minMonth: 1, maxMonth: 1 }));
        expect(Object.keys(out.data)).toEqual([]);
    });
    it("storm mode: 1-12 includes the storm", () => {
        const out = filteredStormData(base({ plotType: PLOT_TYPES.STORM, minMonth: 1, maxMonth: 12 }));
        expect(Object.keys(out.data)).toEqual(["2017364N07138"]);
    });

    it("point mode: June-only shows no points", () => {
        const out = filteredStormData(base({ plotType: PLOT_TYPES.SCATTER_PLOT, minMonth: 6, maxMonth: 6 }));
        expect(out.data.length).toBe(0);
    });
    it("point mode: December-only shows only December points", () => {
        const out = filteredStormData(base({ plotType: PLOT_TYPES.SCATTER_PLOT, minMonth: 12, maxMonth: 12 }));
        expect(out.data.length).toBe(18);
        expect(out.data.every(p => p.month === 12)).toBe(true);
    });
    it("point mode: January-only shows only January points", () => {
        const out = filteredStormData(base({ plotType: PLOT_TYPES.SCATTER_PLOT, minMonth: 1, maxMonth: 1 }));
        expect(out.data.length).toBe(27);
        expect(out.data.every(p => p.month === 1)).toBe(true);
    });
    it("point mode: 1-12 shows all points", () => {
        const out = filteredStormData(base({ plotType: PLOT_TYPES.SCATTER_PLOT, minMonth: 1, maxMonth: 12 }));
        expect(out.data.length).toBe(45);
    });
});

describe("name search and years", () => {
    const state = { seasonMin: 1842, seasonMax: 2027, openingSeason: 2026, minYear: 2026, maxYear: 2027, yearsChosen: false, stormInfo: { id: "x" } };
    const change = (from, name, value) => ({ ...from, ...patchFilterState(from, { target: { name, value } }) });

    it("searches every season, closes the open storm, and returns to the opening season", () => {
        const searched = change(state, "name", "KAT");
        expect(searched).toMatchObject({ name: "KAT", minYear: 1842, stormInfo: null });
        expect(change(searched, "name", "").minYear).toBe(2026);
    });

    it("keeps years the user chose", () => {
        expect(change(change(state, "minYear", "2000"), "name", "KAT").minYear).toBe("2000");
        expect(change(state, "allYears")).toMatchObject({ minYear: 1842, maxYear: 2027, yearsChosen: true });
    });
});
