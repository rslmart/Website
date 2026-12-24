import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import MapGlobeSwitch, {
    GLOBE_VIEW,
    subdivideSegments,
    toGlobeViewState,
    toMapViewState,
} from "./globe";

// The view and controller maths are deck.gl's own; no WebGL is needed for them.
vi.unmock("@deck.gl/core");

const size = { width: 1440, height: 900 };
const viewport = (viewState) => GLOBE_VIEW.makeViewport({ ...size, viewState });

// The controller state deck.gl would build for this view.
function stateAt(viewState) {
    const makeViewport = viewport;
    const Controller = GLOBE_VIEW.ControllerType;
    const controller = new Controller({ makeViewport, onViewStateChange() {}, onStateChange() {} });
    return new controller.ControllerState({ makeViewport, ...size, ...viewState });
}

describe("globe view", () => {
    it("draws the globe the same size at any latitude", () => {
        const equator = viewport({ longitude: 0, latitude: 0, zoom: 2 });
        const north = viewport({ longitude: 0, latitude: 80, zoom: 2 });
        expect(north.scale).toBeCloseTo(equator.scale, 8);
    });

    it("keeps the place when switching there and back", () => {
        const map = { longitude: 150, latitude: 55, zoom: 3, pitch: 0, bearing: 0 };
        const back = toMapViewState(toGlobeViewState(map));
        expect(back).toEqual({ ...map, zoom: expect.closeTo(3, 8) });
    });

    it("drags off the pole without flipping to the other side", () => {
        // deck.gl's own globe drag turns longitude 180 degrees here and sticks.
        const moved = stateAt({ longitude: 30, latitude: 85, zoom: 2 })
            .panStart({ pos: [720, 450] })
            .pan({ pos: [720, 200] })
            .getViewportProps();
        expect(moved.longitude).toBeCloseTo(30, 6);
        expect(moved.latitude).toBeLessThan(60);
    });

    it("splits a long segment into short pieces along the great circle", () => {
        const pieces = subdivideSegments([{ from: [0, 80.5], to: [180, 80.5], id: "over-the-pole" }]);
        expect(pieces.length).toBe(10);
        expect(pieces[0].from).toEqual([0, 80.5]);
        expect(pieces.at(-1).to).toEqual([180, 80.5]);
        expect(pieces.every((piece) => piece.id === "over-the-pole")).toBe(true);
        // The short way from 0E to 180E at 80.5N is over the pole, not along the parallel.
        expect(pieces[4].to[1]).toBeCloseTo(90, 5);
    });
});

describe("MapGlobeSwitch", () => {
    it("marks the current view and is worked from the keyboard", async () => {
        const onChange = vi.fn();
        render(<MapGlobeSwitch mode="map" onChange={onChange} />);
        expect(screen.getByRole("button", { name: "Map" })).toHaveAttribute("aria-pressed", "true");
        const globe = screen.getByRole("button", { name: "Globe" });
        expect(globe).toHaveAttribute("aria-pressed", "false");

        const user = userEvent.setup();
        await user.tab();
        await user.tab();
        expect(globe).toHaveFocus();
        await user.keyboard("{Enter}");
        expect(onChange).toHaveBeenCalledExactlyOnceWith("globe");
    });
});
