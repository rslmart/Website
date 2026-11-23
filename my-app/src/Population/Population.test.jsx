import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import { lastDeckProps } from "../test/mocks/deckglReact";
import { server } from "../test/networkGuard";
import Population from "./Population";
import { colorForCell } from "./grid";

const fixture = {
    rows: [[-123, -122, 48], [-122.9, -121.9, 47]],
    columns: 3,
    counts: [125.25, 0, null],
};
const layer = () => lastDeckProps.current.layers[0].props;

it("inspects the same modeled cells in flat and 3D, and reloads for a new width", async () => {
    const requested = [];
    server.use(http.get("*/population/:file", ({ params }) => {
        requested.push(params.file);
        return HttpResponse.json(fixture);
    }));
    const user = userEvent.setup();
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Population /></MemoryRouter>);

    await screen.findByText("Select a cell to inspect it.");
    const readout = screen.getByRole("region", { name: /population map/ });
    const initialCells = layer().data;
    const populated = initialCells[0];
    expect(populated.density).toBe(5.01);
    expect(populated.polygon[2]).toBe(initialCells[1].polygon[1]);
    expect(requested).toEqual(["5km.json.gz"]);

    act(() => lastDeckProps.current.onHover({ object: populated }));
    expect(within(readout).getByText("125.25")).toBeVisible();
    expect(within(readout).getByText("5.01")).toBeVisible();
    act(() => {
        lastDeckProps.current.onClick({ object: populated });
        lastDeckProps.current.onHover({ object: null });
    });
    await user.click(screen.getByRole("radio", { name: "3D" }));
    expect(within(readout).getByText("5 km cell · 2020")).toBeVisible();
    expect(layer()).toMatchObject({ data: initialCells, extruded: true, highlightedObjectIndex: 0 });
    expect(layer().getFillColor(populated)).toEqual(colorForCell(populated));
    expect(layer().getElevation(populated)).toBeCloseTo(5.01 * 0.35);

    fireEvent.change(screen.getByRole("slider", { name: "3D height scale" }), { target: { value: "125" } });
    expect(layer().elevationScale).toBe(1.25);
    fireEvent.change(screen.getByRole("slider", { name: "Opacity" }), { target: { value: "77" } });
    expect(layer().opacity).toBe(0.77);

    act(() => lastDeckProps.current.onClick({ object: initialCells[1] }));
    expect(within(readout).getAllByText("0")).toHaveLength(2);
    act(() => lastDeckProps.current.onClick({ object: initialCells[2] }));
    expect(within(readout).getByText("Incomplete source coverage")).toBeVisible();
    expect(within(readout).queryByText("Estimated residents")).toBeNull();

    const size = screen.getByRole("slider", { name: "Equal-area grid width" });
    fireEvent.change(size, { target: { value: "1" } });
    expect(size).toHaveAttribute("aria-valuetext", "2 km");
    await screen.findByText("Select a cell to inspect it.");
    expect(layer().data[0].density).toBe(125.25 / 4);
    expect(requested).toEqual(["5km.json.gz", "2km.json.gz"]);
});
