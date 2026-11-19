import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PLOT_TYPES } from "./Hurricane";
import SettingsPanel from "./settings-panel";
import StormInfo from "./storm-info";

const scatterplotSettings = {
    name: "scatterplotSettings",
    radiusScale: 3,
    radiusMinPixels: 4,
    radiusMaxPixels: 100,
    lineWidthScale: 2,
    lineWidthMinPixels: 2,
    lineWidthMaxPixels: 100,
};
const lineSettings = { name: "lineSettings", widthScale: 1, widthMinPixels: 0, widthMaxPixels: 100 };
const gridSettings = { name: "gridSettings", cellSize: 100000, elevationScale: 300 };
const heatmapSettings = { name: "heatmapSettings", radiusPixels: 50, intensity: 1, threshold: 0.1 };

function settings(props) {
    return (
        <SettingsPanel
            plotType={PLOT_TYPES.STORM}
            onSettingsChange={() => {}}
            toggleSettingsPanel={() => {}}
            scatterplotSettings={scatterplotSettings}
            lineSettings={lineSettings}
            gridSettings={gridSettings}
            heatmapSettings={heatmapSettings}
            {...props}
        />
    );
}

const galveston = {
    id: "1900252N27230",
    name: "GALVESTON",
    season: 1900,
    provisional: true,
    track_points: [
        { date_time: "1900-09-08 00:00:00", wind: null, pressure: null },
        { date_time: "1900-09-08 06:00:00", wind: 40, pressure: 980 },
    ],
};

describe("settings focus handoff", () => {
    it("moves focus between the open and collapse buttons", () => {
        const { rerender } = render(settings({ settingsOpen: false }));
        rerender(settings({ settingsOpen: true }));
        expect(screen.getByRole("button", { name: "Collapse settings" })).toHaveFocus();
        expect(screen.getByRole("region", { name: "Rendering settings" })).toBeInTheDocument();
        expect(screen.getByRole("spinbutton", { name: /Point size/ })).toHaveValue(3);

        rerender(settings({ settingsOpen: false }));
        expect(screen.getByRole("button", { name: "Open rendering settings" })).toHaveFocus();
    });

    it("leaves focus alone while the panel is embedded in the phone drawer", () => {
        const outside = document.createElement("button");
        document.body.appendChild(outside);
        outside.focus();
        const { rerender } = render(settings({ embedded: true, settingsOpen: false }));
        rerender(settings({ embedded: true, settingsOpen: true }));
        expect(outside).toHaveFocus();
        expect(screen.queryByRole("button", { name: "Open rendering settings" })).toBeNull();
        outside.remove();
    });
});

describe("storm info fields", () => {
    it("shows the storm, the selected point, and the step controls", async () => {
        const seen = [];
        const onChange = (evt) => seen.push({ name: evt.target.name, value: evt.target.value });
        const exitStormInfo = vi.fn();
        render(
            <StormInfo
                stormInfo={galveston}
                selectedPoint={0}
                onChange={onChange}
                exitStormInfo={exitStormInfo}
            />
        );
        expect(screen.getByRole("heading", { name: /GALVESTON 1900/ })).toHaveTextContent("Provisional");
        expect(screen.getByText("Date/Time: 1900-09-08 00:00:00")).toBeInTheDocument();
        expect(screen.getByText("Wind: — Pressure: —")).toBeInTheDocument();
        const slider = screen.getByRole("slider");
        expect(slider).toHaveAttribute("min", "0");
        expect(slider).toHaveAttribute("max", "1");

        fireEvent.change(slider, { target: { value: "1" } });
        expect(seen[0]).toEqual({ name: "selectedPoint", value: "1" });

        await userEvent.click(screen.getByRole("button", { name: "Next track point" }));
        expect(seen[1].name).toBe("forwardSelectedPoint");
        await userEvent.click(screen.getByRole("button", { name: "Close storm details" }));
        expect(exitStormInfo).toHaveBeenCalledTimes(1);
    });

    it("reads the selected point's wind and pressure", () => {
        render(
            <StormInfo
                stormInfo={galveston}
                selectedPoint={1}
                onChange={() => {}}
                exitStormInfo={() => {}}
            />
        );
        expect(screen.getByText("Date/Time: 1900-09-08 06:00:00")).toBeInTheDocument();
        expect(screen.getByText("Wind: 40 kt Pressure: 980 mb")).toBeInTheDocument();
    });
});
