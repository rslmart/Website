import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MobileDrawer from "./MobileDrawer";

describe("MobileDrawer focus", () => {
    it("moves focus in, traps Tab both ways, closes on Escape, restores opener", () => {
        function Harness() {
            const [open, setOpen] = React.useState(false);
            return (
                <>
                    <button type="button" onClick={() => setOpen(true)}>Open drawer</button>
                    <MobileDrawer open={open} onClose={() => setOpen(false)} title="Controls">
                        <button type="button">First</button>
                        <button type="button">Last</button>
                    </MobileDrawer>
                </>
            );
        }
        render(<Harness />);
        const opener = screen.getByRole("button", { name: "Open drawer" });
        opener.focus();
        fireEvent.click(opener);
        const dialog = screen.getByRole("dialog", { name: "Controls" });
        expect(document.activeElement).toBe(dialog);

        const close = screen.getByRole("button", { name: "Close" });
        const first = screen.getByRole("button", { name: "First" });
        const last = screen.getByRole("button", { name: "Last" });
        last.focus();
        fireEvent.keyDown(window, { key: "Tab" });
        expect(document.activeElement).toBe(close);

        close.focus();
        fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
        expect(document.activeElement).toBe(last);

        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("dialog", { name: "Controls" })).toBeNull();
        expect(document.activeElement).toBe(opener);
    });
});