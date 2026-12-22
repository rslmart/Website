import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { lastDeckProps } from "../test/mocks/deckglReact";
import { server } from "../test/networkGuard";
import Tides from "./Tides";

/* The payload served in tests is plain JSON at the .gz URL; the loader
 * checks the gzip magic bytes and falls back to plain text, which also
 * covers a server that decompresses on the fly. */
const station = (id, name, lat, lng, azi) => ({
    id, name, lat, lng, bin: 1, binDepth: 10, azi,
    meanMaj: 0, meanMin: 0,
    cons: [["M2", 28.984104, 100, 160, 0, 0], ["K1", 15.041069, 30, 150, 0, 0]],
});
const payload = {
    meta: { fetched: "2026-11-25T00:00:00.000Z" },
    stations: [
        station("TEST1", "Test Narrows", 40.6, -74.0, 317),
        station("TEST2", "Test Gate", 37.8, -122.5, 59),
    ],
};

const layers = () => (lastDeckProps.current?.layers ?? []).flat(Infinity).filter(Boolean);
const byId = (id) => layers().find((l) => l.id === id);

describe("Tides page", () => {
    it("renders CO-OPS arrows under the UTC control with attribution", async () => {
        // A fixed start time: at slack water a station has no arrow to find.
        vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 5, 15, 0, 0));
        server.use(http.get("*/tides/stations.json.gz", () => HttpResponse.json(payload)));
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Tides />
            </MemoryRouter>,
        );

        await screen.findByText("2 CO-OPS current stations");
        expect(screen.getByText(/Harmonic constituents and current predictions/i)).toBeVisible();
        expect(screen.getByRole("link", { name: /NOAA NOS CO-OPS Metadata API/i })).toHaveAttribute(
            "href",
            "https://api.tidesandcurrents.noaa.gov/mdapi/prod/",
        );

        const shafts = byId("tide-arrows");
        const heads = byId("tide-arrow-heads");
        expect(shafts).toBeTruthy();
        expect(heads).toBeTruthy();
        expect(shafts.props.data.length).toBe(2);
        const surface = byId("tide-height-surface");
        expect(surface).toBeTruthy();
        expect(lastDeckProps.current.views.props.repeat).toBe(true);
        expect(surface.props.textureParameters).toMatchObject({ addressModeU: "repeat" });
        expect(surface.props.states).toHaveLength(6);
        expect(surface.props.verticalExaggeration).toBe(2000);
        expect(surface.props.m2Texture).toMatch(/\/tides\/m2-elevation\.png$/);
        expect(screen.getByText(/The FES2022 Tide product was funded by CNES, produced by LEGOS, NOVELTIS and CLS and made freely available by AVISO\./)).toBeVisible();
        expect(screen.getByRole("link", { name: /DOI 10\.24400\/527896\/A01-2024\.004/ })).toHaveAttribute(
            "href", "https://doi.org/10.24400/527896/A01-2024.004",
        );
        expect(screen.getByLabelText(/Vertical exaggeration/)).toHaveValue("2000");
        expect(screen.getByLabelText("Tide height legend in meters")).toBeVisible();

        // The time input is the single absolute UTC driver.
        const input = screen.getByLabelText(/Time \(UTC\)/);
        expect(input).toBeInTheDocument();
        const before = shafts.props.getTargetPosition(shafts.props.data[0]);

        const statesBefore = byId("tide-height-surface").props.states;
        fireEvent.change(input, { target: { value: "2026-06-15T06:00" } });
        const afterShafts = byId("tide-arrows");
        const after = afterShafts.props.getTargetPosition(afterShafts.props.data[0]);
        expect(after).not.toEqual(before);
        expect(byId("tide-height-surface").props.states).not.toEqual(statesBefore);

        fireEvent.change(screen.getByLabelText(/Vertical exaggeration/), { target: { value: "4000" } });
        expect(byId("tide-height-surface").props.verticalExaggeration).toBe(4000);
        fireEvent.click(screen.getByLabelText(/Global tide-height surface/));
        expect(byId("tide-height-surface")).toBeUndefined();
        expect(byId("tide-arrows")).toBeTruthy();
        fireEvent.click(screen.getByLabelText(/Global tide-height surface/));
        expect(byId("tide-height-surface").props.verticalExaggeration).toBe(4000);

        // Steppers move one hour and recompute the layer.
        fireEvent.click(screen.getByRole("button", { name: "+1 h" }));
        expect(byId("tide-arrows").props.data.length).toBe(2);

        // Hover surfaces the predicted current for the hovered station.
        act(() => {
            lastDeckProps.current.onHover({ object: byId("tide-arrows").props.data[1] });
        });
        expect(screen.getByText(/Test Gate: \d+\.\d+ kn toward \d+°/)).toBeVisible();

        // Playback toggles.
        const play = screen.getByRole("button", { name: "Play" });
        fireEvent.click(play);
        expect(screen.getByRole("button", { name: "Pause" })).toHaveAttribute("aria-pressed", "true");
        fireEvent.click(screen.getByRole("button", { name: "Pause" }));
        expect(screen.getByRole("button", { name: "Play" })).toHaveAttribute("aria-pressed", "false");
    });

    it("updates hover tooltip during playback and clears when the arrow disappears", async () => {
        const playbackPayload = {
            meta: payload.meta,
            stations: [{
                ...station("TEST1", "Test Narrows", 40.6, -74.0, 317),
                cons: [["M2", 28.984104, 100, 160, 0, 0]],
            }],
        };
        server.use(http.get("*/tides/stations.json.gz", () => HttpResponse.json(playbackPayload)));
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Tides />
            </MemoryRouter>,
        );
        await screen.findByText("1 CO-OPS current stations");
        fireEvent.change(screen.getByLabelText(/Time \(UTC\)/), { target: { value: "2026-06-15T00:00" } });

        act(() => {
            lastDeckProps.current.onHover({ object: byId("tide-arrows").props.data[0] });
        });
        const initialText = screen.getByRole("status").textContent;
        vi.useFakeTimers();
        try {
            fireEvent.click(screen.getByRole("button", { name: "Play" }));
            act(() => vi.advanceTimersByTime(1000));

            let arrow = byId("tide-arrows")?.props.data.find((item) => item.id === "TEST1");
            expect(arrow).toBeTruthy();
            const playingText = `${arrow.name}: ${arrow.speedKn.toFixed(2)} kn toward ${arrow.direction.toFixed(0)}°`;
            expect(playingText).not.toBe(initialText);
            expect(screen.getByRole("status").textContent).toBe(playingText);

            let removed = false;
            for (let step = 0; step < 32; step += 1) {
                act(() => vi.advanceTimersByTime(250));
                arrow = byId("tide-arrows")?.props.data.find((item) => item.id === "TEST1");
                if (!arrow) {
                    removed = true;
                    break;
                }
                const expected = `${arrow.name}: ${arrow.speedKn.toFixed(2)} kn toward ${arrow.direction.toFixed(0)}°`;
                expect(screen.getByRole("status").textContent).toBe(expected);
            }
            expect(removed).toBe(true);
            expect(screen.getByRole("status").textContent).toBe("Hover over a station for its predicted current.");
        } finally {
            vi.useRealTimers();
        }
    });

    it("shows an error panel when the data fails to load", async () => {
        server.use(
            http.get("*/tides/stations.json.gz", () => HttpResponse.json(payload)),
        );
        // override with a failure for a distinct render
        server.use(http.get("*/tides/stations.json.gz", () => new HttpResponse(null, { status: 500 })));
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Tides />
            </MemoryRouter>,
        );
        await screen.findByText("Could not load current-station data.");
    });
});
