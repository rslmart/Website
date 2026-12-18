import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import CapWarningDialog from "../Royalty/CapWarningDialog";
import MobileDrawer from "./MobileDrawer";

describe("MobileDrawer focus", () => {
    it("yields Tab trapping to a warning dialog above the drawer", async () => {
        render(
            <>
                <MobileDrawer open onClose={vi.fn()} title="Controls">
                    <button type="button">Drawer control</button>
                </MobileDrawer>
                <CapWarningDialog count={2709} cap={2000} onCancel={vi.fn()} onContinue={vi.fn()} />
            </>
        );
        const cancel = screen.getByRole("button", { name: "Cancel" });
        const showAll = screen.getByRole("button", { name: "Show all" });
        expect(cancel).toHaveFocus();

        await userEvent.tab();
        expect(showAll).toHaveFocus();
        await userEvent.tab();
        expect(cancel).toHaveFocus();
        await userEvent.tab({ shift: true });
        expect(showAll).toHaveFocus();
    });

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