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

describe("filter panel accessibility", () => {
    it("Storm configuration: controls locatable by accessible label, unique ids, valid htmlFor", () => {
        renderFilters({ ...base, plotType: "Storm" });
        const controls = Array.from(document.querySelectorAll("input, select, textarea"));
        const ids = controls.map(c => c.id).filter(Boolean);
        expect(new Set(ids).size).toBe(ids.length);
        // labels reference existing controls
        document.querySelectorAll("label[for]").forEach(l => {
            expect(document.getElementById(l.getAttribute("for"))).not.toBeNull();
        });
        // spot checks
        expect(screen.getByLabelText(/Mode/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Basin/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Min Month/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Max Pressure/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Show spur tracks/i)).toBeInTheDocument();
    });

    it("Scatter configuration: controls locatable by accessible label, unique ids, valid htmlFor", () => {
        renderFilters({ ...base, plotType: "Scatter Plot" });
        const controls = Array.from(document.querySelectorAll("input, select, textarea"));
        const ids = controls.map(c => c.id).filter(Boolean);
        expect(new Set(ids).size).toBe(ids.length);
        document.querySelectorAll("label[for]").forEach(l => {
            expect(document.getElementById(l.getAttribute("for"))).not.toBeNull();
        });
        expect(screen.getByLabelText(/Only 6 Hour Points/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/Min Wind/i)).toBeInTheDocument();
    });
});
