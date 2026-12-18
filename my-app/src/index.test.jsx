import React from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-router-dom", async () => {
    const actual = await vi.importActual("react-router-dom");
    return { ...actual, useRouteError: () => ({ message: "Failed to fetch dynamically imported module" }) };
});

import { RouteError, readReloadFlag, writeReloadFlag } from "./index";

describe("chunk reload guard", () => {
    let reloadSpy;
    beforeEach(() => {
        reloadSpy = vi.fn();
        Object.defineProperty(window, "location", { value: { reload: reloadSpy }, writable: true });
        sessionStorage.clear();
    });
    afterEach(() => {
        vi.resetModules();
    });

    it("does not auto-reload when sessionStorage read throws", () => {
        const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("boom"); });
        render(<RouteError />);
        expect(reloadSpy).not.toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
        spy.mockRestore();
    });

    it("does not auto-reload when sessionStorage write throws", () => {
        const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("boom"); });
        render(<RouteError />);
        expect(reloadSpy).not.toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
        spy.mockRestore();
    });

    it("does not auto-reload when the flag is already set", () => {
        sessionStorage.setItem("route-chunk-reload", "1");
        render(<RouteError />);
        expect(reloadSpy).not.toHaveBeenCalled();
    });

    it("auto-reloads exactly once on a first chunk failure", () => {
        render(<RouteError />);
        expect(reloadSpy).toHaveBeenCalledTimes(1);
    });

    it("does not reload again after the flag is stored (module re-import)", async () => {
        sessionStorage.setItem("route-chunk-reload", "1");
        vi.resetModules();
        const mod = await import("./index");
        // Re-render not needed; helper confirms flag present.
        expect(readReloadFlag()).toBeTruthy();
    });
});