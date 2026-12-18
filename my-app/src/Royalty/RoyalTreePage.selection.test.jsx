import React from "react";
import { MemoryRouter } from "react-router-dom";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RoyalTreePage from "./RoyalTreePage";

// Minimal smoke test: component renders without crashing when fetch is mocked.
describe("RoyalTreePage selection", () => {
    beforeEach(() => {
        vi.spyOn(global, "fetch").mockResolvedValue({
            ok: true,
            json: async () => ({ monarchies: ["England"] }),
            arrayBuffer: async () => new ArrayBuffer(0),
        });
    });
    it("renders", async () => {
        render(<MemoryRouter><RoyalTreePage viewport={{ isMobile: false, width: 1200 }} /></MemoryRouter>);
        await waitFor(() => expect(document.body).toBeTruthy());
    });
});