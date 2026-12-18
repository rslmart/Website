import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import FilterPanel from "./filter-panel";

function renderFilters(props) {
    render(<FilterPanel embedded filterPanelOpen {...props} />);
}

const base = {
    plotType: "Storm",
    plotTypeOptions: { STORM: "Storm", SCATTER_PLOT: "Scatter Plot" },
    basin: "ALL",
    basinOptions: { ALL: "All" },
    name: "",
    systemStatus: "None",
    systemStatusOptions: { None: "" },
    minYear: 1900,
    maxYear: 1900,
    seasonMin: 1900,
    seasonMax: 1900,
    minMonth: 1,
    maxMonth: 12,
    minWind: 0,
    maxWind: 190,
    filterByPressure: true,
    minPressure: 870,
    maxPressure: 1024,
    landfall: false,
    showSpurs: false,
    showMaxWindPoly: false,
    showWindPoly: false,
    only6Hour: false,
    onChange: () => {},
};

const commonControls = [
    ["combobox", "Mode:"],
    ["combobox", "Basin:"],
    ["spinbutton", "Min Year:"],
    ["spinbutton", "Max Year:"],
    ["slider", "Min Month: 1"],
    ["slider", "Max Month: 12"],
    ["checkbox", "Filter by Pressure:"],
    ["slider", "Min Pressure: 870 mb"],
    ["slider", "Max Pressure: 1024 mb"],
    ["slider", "Min Wind: 0 kt"],
    ["slider", "Max Wind: 190 kt"],
    ["combobox", "System Status:"],
];

const configurations = [
    {
        plotType: "Storm",
        controls: [
            commonControls[0],
            commonControls[1],
            ["textbox", "Name:"],
            ...commonControls.slice(2),
            ["checkbox", "Show spur tracks:"],
            ["checkbox", "Show Max Wind Radii:"],
            ["checkbox", "Show 34/50/64 Wind Radii:"],
        ],
    },
    {
        plotType: "Scatter Plot",
        controls: [...commonControls, ["checkbox", "Only 6 Hour Points:"]],
    },
];

describe("filter panel accessibility", () => {
    it.each(configurations)("$plotType configuration: every visible control has an accessible label and unique id", ({ plotType, controls: expectedControls }) => {
        renderFilters({ ...base, plotType });

        const locatedControls = expectedControls.map(([role, name]) => screen.getByRole(role, { name }));
        const renderedControls = Array.from(document.querySelectorAll("input, select, textarea"));
        expect(expectedControls).toHaveLength(plotType === "Storm" ? 16 : 13);
        expect(renderedControls).toHaveLength(expectedControls.length);
        expect(new Set(locatedControls)).toEqual(new Set(renderedControls));

        const ids = renderedControls.map(control => control.id);
        expect(ids.every(Boolean)).toBe(true);
        expect(new Set(ids).size).toBe(ids.length);

        const labels = Array.from(document.querySelectorAll("label"));
        expect(labels).toHaveLength(expectedControls.length);
        labels.forEach(label => {
            expect(label.htmlFor).not.toBe("");
            expect(renderedControls).toContain(document.getElementById(label.htmlFor));
        });
    });
});
