import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import Home from "./Home";

const CARDS = [
    ["/Bio", "Resume / CV", "background, experience"],
    ["/Hurricane", "Hurricanes", "tropical cyclone"],
    ["/Density", "Density", "population density"],
    ["/RoyalTree", "RoyalTree", "genealogies"],
    ["/Snow", "WA Snowfall", "mountain-pass"],
    ["/Tectonics", "Tectonic Plates", "plate boundaries"],
    ["/Tides", "Tidal Currents", "tidal current stations"],
];

describe("Home", () => {
    it("lists one card for each project", () => {
        render(
            <MemoryRouter>
                <Home />
            </MemoryRouter>
        );
        const cards = screen.getAllByRole("link", { name: /Explore/ });
        expect(cards).toHaveLength(CARDS.length);
        for (const [href, title, phrase] of CARDS) {
            const card = screen.getByRole("link", { name: new RegExp(title) });
            expect(card).toHaveAttribute("href", href);
            expect(card).toHaveTextContent(phrase);
            expect(card).toHaveTextContent("Explore");
        }
    });
});