import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../test/networkGuard";
import Snow from "./SnowPage";

function month(name, inches) {
    return {
        month: name,
        dailySnowFall: [{
            day: 1,
            newDailySnowFall: inches,
            totalSnowFall: inches,
            accumulatedSnowFall: inches,
        }],
    };
}

const snowfall = {
    "Stevens_Pass_US-2": { 2005: [month("Jan", 12)] },
    "Snoqualmie_Pass_I-90": {
        2000: [month("Jan", 4)],
        2005: [month("Jan", 9)],
    },
};

function mockSnow(body) {
    server.use(
        http.get("*/snow/enso.json", () => HttpResponse.json({ anomaly: null })),
        http.get("*/snow/pass_snowfall_data.json", () => (
            body instanceof Response ? body : HttpResponse.json(body)
        )),
    );
}

describe("Snow page", () => {
    beforeEach(() => {
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    it("retries a failed snowfall fetch and then charts the default pass", async () => {
        let failed = true;
        server.use(
            http.get("*/snow/enso.json", () => HttpResponse.json(null)),
            http.get("*/snow/pass_snowfall_data.json", () => (
                failed
                    ? new HttpResponse(null, { status: 500 })
                    : HttpResponse.json(snowfall)
            )),
        );
        render(
            <MemoryRouter>
                <Snow />
            </MemoryRouter>
        );
        expect(await screen.findByRole("alert")).toHaveTextContent("HTTP 500");
        expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();

        failed = false;
        await userEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByRole("heading", { name: "Stevens Pass US-2" })).toBeInTheDocument();
        expect(screen.getByRole("combobox", { name: "Season" })).toHaveValue("2005");
        expect(screen.getByText(/September and June readings are charted/)).toBeInTheDocument();
    });

    it("falls back to a season the newly selected pass actually recorded", async () => {
        mockSnow(snowfall);
        render(
            <MemoryRouter>
                <Snow />
            </MemoryRouter>
        );
        const pass = await screen.findByRole("combobox", { name: "Mountain pass" });
        await userEvent.selectOptions(pass, "Snoqualmie_Pass_I-90");
        const season = screen.getByRole("combobox", { name: "Season" });
        await userEvent.selectOptions(season, "2000");
        expect(season).toHaveValue("2000");

        await userEvent.selectOptions(pass, "Stevens_Pass_US-2");
        expect(screen.getByRole("heading", { name: "Stevens Pass US-2" })).toBeInTheDocument();
        expect(screen.getByRole("combobox", { name: "Season" })).toHaveValue("2005");
        expect([...screen.getByRole("combobox", { name: "Season" }).options].map(option => option.value))
            .toEqual(["2005"]);
    });
});
