import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { lastDeckProps } from "../test/mocks/deckglReact";
import { server } from "../test/networkGuard";
import Population from "./Population";

// The globe's viewport maths is deck.gl's own.
vi.unmock("@deck.gl/core");

const cells = [[0, 0, 125.25], [1, 0, 0], [2, 0, null]];
const grids = () => lastDeckProps.current.layers.filter(({ id }) => id.startsWith("population-grid-"));
const layer = () => grids()[0].props;
const pick = index => ({ layer: grids()[0], index });
const readoutData = () => document.querySelector(".population-readout").dataset;

it("loads the world overview, inspects cells, and fetches bounded detail on zoom", async () => {
    const requested = [];
    server.use(http.get(/\/population\/.*/, ({ request }) => {
        const pathname = new URL(request.url).pathname;
        const world = pathname.match(/\/world-(?:50|100)km\.json\.gz$/);
        if (world) {
            requested.push(world[0].slice(1));
            return HttpResponse.json({ cells });
        }
        const match = pathname.match(/\/population\/(\d+)km\/([^/]+)$/);
        expect(match).not.toBeNull();
        requested.push(`${match[1]}km/${match[2]}`);
        return HttpResponse.json({ size: Number(match[1]), cells });
    }));
    const user = userEvent.setup();
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Population /></MemoryRouter>);

    await screen.findByText("Select a cell to inspect it.");
    expect(screen.getByText("Showing 50 km squares. Zoom in for smaller squares.")).toBeVisible();
    const readout = screen.getByRole("region", { name: /population.*map/ });
    expect(requested).toEqual(["world-100km.json.gz", "world-50km.json.gz"]);

    act(() => lastDeckProps.current.onHover(pick(0)));
    expect(within(readout).getByText("125.25")).toBeVisible();
    expect(within(readout).getByText("0.05")).toBeVisible();
    act(() => {
        lastDeckProps.current.onClick(pick(0));
        lastDeckProps.current.onHover({ layer: null, index: -1 });
    });
    await user.click(screen.getByRole("radio", { name: "3D" }));
    expect(await within(readout).findByText("50 km cell · 2020")).toBeVisible();
    expect(layer()).toMatchObject({ extruded: true, highlightedObjectIndex: 0 });
    expect(layer().elevationScale).toBe(0.35);

    fireEvent.change(screen.getByRole("slider", { name: "3D height scale" }), { target: { value: "125" } });
    expect(layer().elevationScale).toBeCloseTo(1.25 * 0.35);
    fireEvent.change(screen.getByRole("slider", { name: "Opacity" }), { target: { value: "77" } });
    expect(layer().opacity).toBe(0.77);

    act(() => lastDeckProps.current.onClick(pick(1)));
    expect(within(readout).getAllByText("0")).toHaveLength(2);
    act(() => lastDeckProps.current.onClick(pick(2)));
    expect(within(readout).getByText("Incomplete source coverage")).toBeVisible();
    expect(within(readout).queryByText("Estimated residents")).toBeNull();

    act(() => lastDeckProps.current.onViewStateChange({ viewState: {
        longitude: 0, latitude: 0, zoom: 11, minZoom: 1, maxZoom: 14,
        pitch: 0, bearing: 0, maxPitch: 0,
    } }));
    await waitFor(() => {
        expect(document.querySelector(".population-readout")).toHaveAttribute("data-displayed-size", "5");
        expect(Number(document.querySelector(".population-readout").dataset.cellCount)).toBeGreaterThan(0);
    });
    // Only the chunk with a published 100 km square; the other three in view are open sea.
    expect(requested).toEqual(["world-100km.json.gz", "world-50km.json.gz", "5km/0_0.bin.gz"]);

    // Moving within the same squares keeps them on screen and asks for nothing.
    const { data } = layer();
    act(() => lastDeckProps.current.onViewStateChange({ viewState: { ...lastDeckProps.current.viewState, longitude: 0.01 } }));
    expect(layer().data).toBe(data);
    await waitFor(() => expect(readoutData().loadedSequence).toBe(readoutData().loadSequence));
    expect(layer().data).toBe(data);
    expect(requested).toHaveLength(3);

    const size = screen.getByRole("slider", { name: "Grid size" });
    fireEvent.change(size, { target: { value: "1" } });
    expect(size).toHaveAttribute("aria-valuetext", "2 km");
    await waitFor(() => expect(document.querySelector(".population-readout")).toHaveAttribute("data-displayed-size", "2"));
    expect(requested.some(name => name.startsWith("2km/"))).toBe(true);
});

it("toggles requested grid at any zoom and restores minZoom gating", async () => {
    const requested = [];
    server.use(http.get(/\/population\/.*/, ({ request }) => {
        const pathname = new URL(request.url).pathname;
        const world = pathname.match(/\/world-(?:50|100)km\.json\.gz$/);
        if (world) {
            requested.push(world[0].slice(1));
            return HttpResponse.json({ cells });
        }
        const match = pathname.match(/\/population\/(\d+)km\/([^/]+)$/);
        expect(match).not.toBeNull();
        requested.push(`${match[1]}km/${match[2]}`);
        return HttpResponse.json({ size: Number(match[1]), cells });
    }));
    const user = userEvent.setup();
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Population /></MemoryRouter>);

    await screen.findByText("Select a cell to inspect it.");

    act(() => lastDeckProps.current.onViewStateChange({ viewState: {
        longitude: 0, latitude: 0, zoom: 6, minZoom: 1, maxZoom: 14,
        pitch: 0, bearing: 0, maxPitch: 0,
    } }));
    await waitFor(() => {
        expect(document.querySelector(".population-readout")).toHaveAttribute("data-displayed-size", "5");
    });

    const toggle = screen.getByRole("checkbox", { name: "Show this size sooner as you zoom in" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await waitFor(() => {
        expect(document.querySelector(".population-readout")).toHaveAttribute("data-displayed-size", "10");
    });
    expect(screen.getByText("Showing 10 km squares. Zoom in for smaller squares.")).toBeVisible();
});

it("keeps the selected cell on the globe and keeps columns below its camera", async () => {
    server.use(http.get(/\/population\/.*/, () => HttpResponse.json({ cells: [[0, 0, 1e10], [-170, 0, 100]] })));
    const user = userEvent.setup();
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Population /></MemoryRouter>);
    const move = viewState => act(() => lastDeckProps.current.onViewStateChange({
        viewState: { longitude: 0, latitude: 0, zoom: 1, pitch: 0, bearing: 0, ...viewState },
    }));
    await screen.findByText("Select a cell to inspect it.");
    move();
    await waitFor(() => expect(readoutData().displayedSize).toBe("100"));
    act(() => lastDeckProps.current.onClick(pick(0)));
    await user.click(screen.getByRole("button", { name: "Globe" }));

    const readout = screen.getByRole("region", { name: /population.*map/ });
    await within(readout).findByText("100 km cell · 2020");
    expect(screen.queryByTestId("mock-map")).toBeNull();
    expect(screen.getByText(/made with Natural Earth/)).toBeVisible();
    // The newly mounted globe reports its view without moving it.
    act(() => lastDeckProps.current.onViewStateChange({ viewState: lastDeckProps.current.viewState }));
    expect(within(readout).getByText("100 km cell · 2020")).toBeVisible();
    // Flat squares do not write depth; columns do. Both are cut at the horizon.
    expect(layer().parameters.depthWriteEnabled).toBe(false);
    expect(layer().extensions[0].opts.columns).toBe(false);
    await user.click(screen.getByRole("radio", { name: "3D" }));
    expect(screen.getByText(/The globe can’t tilt/)).toBeVisible();
    expect(layer().parameters?.depthWriteEnabled).toBeUndefined();
    expect(layer().extensions[0].opts.columns).toBe(true);
    // A pick of the ocean has no cell.
    act(() => lastDeckProps.current.onClick({ layer: lastDeckProps.current.layers[0], index: 0 }));
    expect(within(readout).getByText("Select a cell to inspect it.")).toBeVisible();

    // Close in, the tallest column stays below the camera.
    expect(layer().elevationScale).toBe(0.35);
    const far = lastDeckProps.current.viewState;
    move({ zoom: 11 });
    await waitFor(() => expect(readoutData().displayedSize).toBe("5"));
    const camera = 1.5 * 600 * 40.03e6 / (512 * 2 ** 11);
    expect(layer().elevationScale * 1e10 / 5 ** 2).toBeCloseTo(camera / 2, -3);
    expect(screen.getByText(/They are lowered this close in/)).toBeVisible();
    move(far);

    await user.click(screen.getByRole("button", { name: "Map" }));
    expect(lastDeckProps.current.viewState).toMatchObject({ zoom: 1, pitch: 38, maxPitch: 60, minZoom: 1, maxZoom: 14 });
});
