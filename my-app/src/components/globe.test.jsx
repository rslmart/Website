import { render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MapView } from "@deck.gl/core";
import { server } from "../test/networkGuard";
import MapGlobeSwitch, {
    GLOBE_VIEW,
    azimuthTo,
    cameraAltitude,
    destinationPoint,
    isNearSide,
    globeBackgroundLayers,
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
        const back = toMapViewState(toGlobeViewState(map), size.height);
        expect(back).toEqual({ ...map, zoom: expect.closeTo(3, 8) });
    });

    it.each([
        // [globe latitude, globe zoom, map latitude, highest map zoom]
        [61.8582, 2.1, 61.8582, 2],
        [83.416, 11, 83.416, 10.5], // close in: the map can centre it as it is
        [85, 2.1, 80.15, 3], // far out: stops short of the pole instead of zooming right in
    ])("switches from %d°, zoom %d to a map centre deck.gl keeps", (latitude, zoom, expected, maxZoom) => {
        const view = toMapViewState({ longitude: -40, latitude, zoom }, size.height);
        const makeViewport = (viewState) => new MapView().makeViewport({ ...size, viewState });
        const Controller = new MapView().ControllerType;
        const controller = new Controller({ makeViewport, onViewStateChange() {}, onStateChange() {} });
        const shown = new controller.ControllerState({ makeViewport, ...size, ...view }).getViewportProps();
        expect(shown.latitude).toBeCloseTo(view.latitude, 6);
        expect(shown.latitude).toBeCloseTo(expected, 1);
        expect(shown.zoom).toBeLessThanOrEqual(maxZoom);
    });

    it("finds the way back along a great circle that passes near the pole", () => {
        const from = [44.897, 86.529];
        const tip = destinationPoint(from, 1.2, 8);
        const home = destinationPoint(tip, azimuthTo(tip, from), 8);
        expect(home[0]).toBeCloseTo(from[0], 6);
        expect(home[1]).toBeCloseTo(from[1], 6);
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

    it("keeps the centre while a double-click near the globe's edge zooms in", () => {
        // Holding the pointer's place, as deck.gl does, ends on the far side here.
        const from = { longitude: 150, latitude: 20, zoom: 2.1 };
        const Controller = GLOBE_VIEW.ControllerType;
        const controller = new Controller({ makeViewport: viewport, onViewStateChange() {}, onStateChange() {} });
        controller.props = { ...size, ...from };
        const { transitionInterpolator } = controller._getTransitionProps({ around: [720, 168] });
        const { start, end } = transitionInterpolator.initializeProps(from, { ...from, zoom: 3.1 });
        for (const t of [0.5, 1]) {
            const shown = transitionInterpolator.interpolateProps(start, end, t);
            expect(shown.longitude).toBeCloseTo(150, 6);
            expect(shown.latitude).toBeCloseTo(20, 6);
        }
    });

    it("knows how high deck.gl's camera is and where the globe's edge falls", () => {
        const view = { longitude: 90, latitude: 24, zoom: 2 };
        const { cameraPosition, distanceScales } = viewport(view);
        const radius = Math.hypot(...viewport(view).projectPosition([0, 0, 0]));
        const above = (Math.hypot(...cameraPosition) - radius) * distanceScales.metersPerUnit[2];
        expect(cameraAltitude(view.zoom, size.height) / above).toBeCloseTo(1, 6);
        const edge = (Math.acos(radius / Math.hypot(...cameraPosition)) * 180) / Math.PI;
        const at = (degrees) => destinationPoint([90, 24], 2, degrees);
        expect(isNearSide(view, size.height, at(edge - 0.01))).toBe(true);
        expect(isNearSide(view, size.height, at(edge + 0.01))).toBe(false);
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

describe("globe land", () => {
    it("is loaded below the surface, and tried again after a failure", async () => {
        const land = globeBackgroundLayers("light").find((layer) => layer.id === "globe-land");
        const url = new URL(land.props.data, window.location.href).href;
        server.use(http.get(url, () => new HttpResponse(null, { status: 503 }), { once: true }));
        await expect(land.props.fetch(url)).rejects.toThrow("503");
        server.use(http.get(url, () => HttpResponse.json([[[[1, 2], [3, 2], [3, 4], [1, 2]]]])));
        const [[ring]] = await land.props.fetch(url);
        expect(ring[0]).toEqual([1, 2, -5000]);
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
