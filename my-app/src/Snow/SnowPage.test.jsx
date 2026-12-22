import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

function mockSnow(body, { enso = { anomaly: null }, oni = null, meta = {} } = {}) {
    server.use(
        http.get("*/snow/enso.json", () => HttpResponse.json(enso)),
        http.get("*/snow/oni.json", () => HttpResponse.json(oni)),
        http.get("*/snow/meta.json", () => HttpResponse.json(meta)),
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
            http.get("*/snow/oni.json", () => HttpResponse.json(null)),
            http.get("*/snow/meta.json", () => HttpResponse.json({})),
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

    it("shows the CPC alert and latest ONI when 2026 has no DJF yet", async () => {
        const with2026 = {
            "Stevens_Pass_US-2": {
                1999: [month("Jan", 8)],
                2009: [month("Jan", 11)],
                2026: [month("Nov", 4)],
            },
        };
        mockSnow(with2026, {
            enso: {
                season: "2026",
                phase: "El Nino",
                status: "El Niño Advisory",
                anomaly: 3.2,
                week: "2026-11-11",
                issued: "2026-11-12",
            },
            oni: {
                seasons: { 1999: -1.47, 2009: 1.47, 2025: -0.39 },
                latest: { season: "ASO", value: 2.46, year: 2026 },
                fetchedAt: "2026-11-20",
            },
        });
        render(
            <MemoryRouter>
                <Snow />
            </MemoryRouter>
        );

        const badge = await screen.findByText(
            "El Niño Advisory (ONI +2.46, ASO 2026, as of 20 Nov 2026)"
        );
        expect(badge).toHaveAttribute("data-phase", "El Nino");
        expect(badge).not.toHaveTextContent(/Unknown|Neutral/);
        expect(screen.getByText("2026–27 season")).toBeInTheDocument();
        expect(screen.getByText("ASO 2026 · as of 20 Nov 2026")).toBeInTheDocument();

        const season = screen.getByRole("combobox", { name: "Season" });
        await userEvent.selectOptions(season, "1999");
        expect(screen.getByText("1999–00 season: La Niña, moderate (ONI -1.47)")).toBeInTheDocument();
        await userEvent.selectOptions(season, "2009");
        expect(screen.getByText("2009–10 season: El Niño, moderate (ONI +1.47)")).toBeInTheDocument();
        expect(screen.getByText("El Niño Advisory (ONI +2.46, ASO 2026, as of 20 Nov 2026)")).toBeInTheDocument();
    });

    it("shows the data-through date from updater metadata", async () => {
        mockSnow(snowfall, {
            meta: {
                source: "https://wsdot.com/Travel/Real-time/Service/api/MountainPass/SnowFallData",
                dataThrough: "2026-11-19",
            },
        });
        render(
            <MemoryRouter>
                <Snow />
            </MemoryRouter>
        );
        expect(await screen.findByTestId("data-through")).toHaveTextContent("Data through 19 Nov 2026");
        expect(screen.queryByText("2026-11-19")).not.toBeInTheDocument();
    });

    it("omits the data-through label when metadata has no date", async () => {
        mockSnow(snowfall, { meta: { generatedAt: "2026-11-20T00:00:00Z" } });
        render(
            <MemoryRouter>
                <Snow />
            </MemoryRouter>
        );
        expect(await screen.findByRole("heading", { name: "Stevens Pass US-2" })).toBeInTheDocument();
        expect(screen.queryByTestId("data-through")).not.toBeInTheDocument();
    });

    describe("latest-report snapshot", () => {
        const day = (name, dayOfMonth, accumulated, depth) => ({
            month: name,
            dailySnowFall: [{ day: dayOfMonth, newDailySnowFall: 1, totalSnowFall: depth, accumulatedSnowFall: accumulated }],
        });
        const data = {
            lastDate: { "Stevens_Pass_US-2": "2026-12-21", "Snoqualmie_Pass_I-90": "2026-03-25" },
            "Stevens_Pass_US-2": {
                2020: [day("Dec", 21, 120, 50)],
                2021: [day("Dec", 21, 80, 40)],
                2022: [day("Dec", 21, 100, 45)],
                2026: [day("Dec", 21, 90, 54)],
            },
            "Snoqualmie_Pass_I-90": {
                2024: [day("Mar", 25, 200, 70)],
                2025: [day("Mar", 25, 150, 0)],
            },
            "White_Pass_US-12": {},
        };

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(new Date(2026, 11, 23));
        });
        afterEach(() => vi.useRealTimers());

        it("follows the selected pass and ignores the chart season", async () => {
            mockSnow(data);
            render(<MemoryRouter><Snow /></MemoryRouter>);
            const card = await screen.findByTestId("pass-snapshot");
            expect(card).toHaveTextContent("Latest report: 21 Dec 2026 · 2026–27 winter");
            expect(card).toHaveTextContent("Snow depth54 in");
            expect(card).toHaveTextContent("Snowfall so far90 in");
            expect(card).toHaveTextContent("By 21 Dec 2026: 90% of the usual 100 in, 3rd snowiest of 4 winters.");

            await userEvent.selectOptions(screen.getByRole("combobox", { name: "Season" }), "2020");
            expect(screen.getByTestId("pass-snapshot")).toHaveTextContent("Snowfall so far90 in");

            await userEvent.selectOptions(screen.getByRole("combobox", { name: "Mountain pass" }), "Snoqualmie_Pass_I-90");
            const prior = screen.getByTestId("pass-snapshot");
            expect(prior).toHaveTextContent("No report yet this winter (2026–27).");
            expect(prior).toHaveTextContent("Last report: 25 Mar 2026 · 2025–26 winter");
            expect(prior).toHaveTextContent("Snow depth0 in");
            expect(prior).toHaveTextContent("Too few earlier winters reported on this date to compare (1 of 3 needed).");

            await userEvent.selectOptions(screen.getByRole("combobox", { name: "Mountain pass" }), "White_Pass_US-12");
            expect(screen.getByTestId("pass-snapshot")).toHaveTextContent("No reports from this pass yet.");
        });

        it("never shows a small average as zero", async () => {
            const totals = [0, 0, 0, 1, 1];
            const seasons = Object.fromEntries(totals.map((total, i) => [2022 + i, [day("Nov", 3, total, 0)]]));
            mockSnow({ lastDate: { "Stevens_Pass_US-2": "2026-11-03" }, "Stevens_Pass_US-2": seasons });
            render(<MemoryRouter><Snow /></MemoryRouter>);
            expect(await screen.findByTestId("pass-snapshot")).toHaveTextContent("400% of the usual 0.25 in");
        });
    });
});
