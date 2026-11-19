import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import Bio from "./Bio";

describe("Bio", () => {
    it("shows the main sections and gives every external link its own label", () => {
        render(
            <MemoryRouter>
                <Bio />
            </MemoryRouter>
        );
        for (const section of ["Work Experience", "Skills", "Education", "Projects", "Cover Letter"]) {
            expect(screen.getByRole("heading", { level: 2, name: section })).toBeInTheDocument();
        }
        expect(screen.getByRole("heading", { level: 1, name: "Russell Makoa Martin" })).toBeInTheDocument();
        expect(screen.getByRole("heading", { level: 3, name: "College of William and Mary" })).toBeInTheDocument();

        const links = screen.getAllByRole("link");
        const labels = links.map(link => link.textContent.trim());
        const external = labels.filter(label => label !== "View Project");
        expect(new Set(external).size).toBe(external.length);
        expect(external).toEqual(expect.arrayContaining([
            "GitHub",
            "LinkedIn",
            "LiveKit Inference launch post",
            "voice cloning launch post",
            "speech-to-speech launch post",
            "view benchmarks",
        ]));

        const projects = links.filter(link => link.textContent.trim() === "View Project");
        const destinations = projects.map(link => link.getAttribute("href")).sort();
        expect(destinations).toEqual(["/Hurricane", "/Hurricane", "/RoyalTree", "/RoyalTree"]);
    });
});
