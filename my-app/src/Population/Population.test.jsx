import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { lastDeckProps } from "../test/mocks/deckglReact";
import { server } from "../test/networkGuard";
import Population from "./Population";
import { colorForCell } from "./grid";

// The globe's viewport maths is deck.gl's own.
vi.unmock("@deck.gl/core");

const cells = [[0, 0, 125.25], [1, 0, 0], [2, 0, null]];
const layer = () => lastDeckProps.current.layers[0].props;

it("loads the world overview, inspects cells, and fetches bounded detail on zoom", async () => {
    const requested = [];
    server.use(http.get(/\/population\/.*/, ({ request }) => {
        const pathname = new URL(request.url).pathname;
        if (pathname.endsWith("overview-200km.json.gz")) {
            requested.push("overview-200km.json.gz");
            return HttpResponse.json({ size: 200, cells });
        }
        const match = pathname.match(/\/population\/(\d+)km\/([^/]+)$/);
        expect(match).not.toBeNull();
        requested.push(`${match[1]}km/${match[2]}`);
        return HttpResponse.json({ size: Number(match[1]), cells });
    }));
    const user = userEvent.setup();
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Population /></MemoryRouter>);

    await screen.findByText("Select a cell to inspect it.");
    expect(screen.getByText("Showing 200 km squares. Zoom in for smaller squares.")).toBeVisible();
    const readout = screen.getByRole("region", { name: /population.*map/ });
    const populated = layer().data[0].cell;
    expect(populated.density).toBe(125.25 / 200 ** 2);
    expect(requested).toEqual(["overview-200km.json.gz"]);

    act(() => lastDeckProps.current.onHover({ object: layer().data[0] }));
    expect(within(readout).getByText("125.25")).toBeVisible();
    expect(within(readout).getByText("<0.01")).toBeVisible();
    act(() => {
        lastDeckProps.current.onClick({ object: layer().data[0] });
        lastDeckProps.current.onHover({ object: null });
    });
    await user.click(screen.getByRole("radio", { name: "3D" }));
    expect(await within(readout).findByText("200 km cell · 2020")).toBeVisible();
    expect(layer()).toMatchObject({ extruded: true, highlightedObjectIndex: 0 });
    expect(layer().getFillColor(layer().data[0])).toEqual(colorForCell(populated));
    expect(layer().getElevation(layer().data[0])).toBeCloseTo(populated.density * 0.35);

    fireEvent.change(screen.getByRole("slider", { name: "3D height scale" }), { target: { value: "125" } });
    expect(layer().elevationScale).toBe(1.25);
    fireEvent.change(screen.getByRole("slider", { name: "Opacity" }), { target: { value: "77" } });
    expect(layer().opacity).toBe(0.77);

    act(() => lastDeckProps.current.onClick({ object: layer().data[1] }));
    expect(within(readout).getAllByText("0")).toHaveLength(2);
    act(() => lastDeckProps.current.onClick({ object: layer().data[2] }));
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
    expect(Number(document.querySelector(".population-readout").dataset.requestCount)).toBeLessThanOrEqual(8);
    expect(requested).toEqual(expect.arrayContaining([expect.stringMatching(/^5/)]));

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
        if (pathname.endsWith("overview-200km.json.gz")) {
            requested.push("overview-200km.json.gz");
            return HttpResponse.json({ size: 200, cells });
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

it("keeps the selected cell on the globe and drops columns past its edge", async () => {
    // One cell at 0,0 and one 18,000 km west of it, behind a globe centred near 0.
    server.use(http.get(/\/population\/.*/, () => HttpResponse.json({ size: 200, cells: [[0, 0, 1e10], [-89, 0, 100]] })));
    const user = userEvent.setup();
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Population /></MemoryRouter>);
    const grid = () => lastDeckProps.current.layers.find(found => found.id === "population-grid").props;
    const move = viewState => act(() => lastDeckProps.current.onViewStateChange({
        viewState: { longitude: 0, latitude: 0, zoom: 2, pitch: 0, bearing: 0, ...viewState },
    }));
    await screen.findByText("Select a cell to inspect it.");
    move();
    await screen.findByText("Select a cell to inspect it.");
    act(() => lastDeckProps.current.onClick({ object: grid().data[0] }));
    await user.click(screen.getByRole("button", { name: "Globe" }));

    const readout = screen.getByRole("region", { name: /population.*map/ });
    await within(readout).findByText("200 km cell · 2020");
    expect(screen.queryByTestId("mock-map")).toBeNull();
    expect(screen.getByText(/made with Natural Earth/)).toBeVisible();
    // The newly mounted globe reports its view without moving it.
    act(() => lastDeckProps.current.onViewStateChange({ viewState: lastDeckProps.current.viewState }));
    expect(within(readout).getByText("200 km cell · 2020")).toBeVisible();
    // Flat squares are cut at the horizon by the shader, without writing depth.
    expect(grid().parameters.depthWriteEnabled).toBe(false);
    expect(grid().extensions).toHaveLength(1);
    expect(grid().data).toHaveLength(2);

    await user.click(screen.getByRole("radio", { name: "3D" }));
    expect(screen.getByText(/The globe can’t tilt/)).toBeVisible();
    await within(readout).findByText("200 km cell · 2020");
    expect(grid().parameters).toBeUndefined();
    expect(grid().data.map(part => part.cell.id)).toEqual(["200km_0_0"]);
    // A pick of the ocean has no object.
    act(() => lastDeckProps.current.onClick({ layer: lastDeckProps.current.layers[0] }));
    expect(within(readout).getByText("Select a cell to inspect it.")).toBeVisible();

    // Close in, the tallest column stays below the camera.
    expect(grid().elevationScale).toBe(1);
    const far = lastDeckProps.current.viewState;
    move({ zoom: 11 });
    await waitFor(() => expect(grid().data.length).toBeGreaterThan(0));
    const { data, elevationScale, getElevation } = grid();
    const camera = 1.5 * 600 * 40.03e6 / (512 * 2 ** 11);
    expect(elevationScale * getElevation(data[0])).toBeCloseTo(camera / 2, -3);
    expect(screen.getByText(/They are lowered this close in/)).toBeVisible();
    move(far);

    await user.click(screen.getByRole("button", { name: "Map" }));
    expect(lastDeckProps.current.viewState).toMatchObject({ zoom: 2, pitch: 38, maxPitch: 60, minZoom: 1, maxZoom: 14 });
});
