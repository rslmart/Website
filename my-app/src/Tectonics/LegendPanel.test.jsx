import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CATEGORIES } from "./constants";
import InfoPanel from "./InfoPanel";
import LegendPanel from "./LegendPanel";

const visibility = {
    convergent: true,
    ridge: true,
    transform: false,
    subduction: true,
    orogens: true,
    plates: false,
    velocity: true,
};

function renderLegend(props) {
    const onToggle = vi.fn();
    const togglePanel = vi.fn();
    render(
        <LegendPanel
            open
            categories={CATEGORIES}
            velocityScale={{ minMmYr: 20, maxMmYr: 60, minPx: 16, maxPx: 48 }}
            visibility={visibility}
            onToggle={onToggle}
            togglePanel={togglePanel}
            {...props}
        />
    );
    return { onToggle, togglePanel };
}

describe("tectonics legend", () => {
    it("lists every boundary category and reports which one was toggled", async () => {
        const { onToggle, togglePanel } = renderLegend();
        for (const { label } of Object.values(CATEGORIES)) {
            expect(screen.getByRole("checkbox", { name: label })).toBeInTheDocument();
        }
        expect(screen.getByRole("checkbox", { name: "Transform fault" })).not.toBeChecked();
        expect(screen.getByRole("checkbox", { name: /Velocity vectors, 20–60 mm\/yr/ })).toBeChecked();
        expect(screen.getByRole("link", { name: "Peter Bird (2003)" })).toHaveAttribute(
            "href",
            "https://doi.org/10.1029/2001GC000252",
        );

        await userEvent.click(screen.getByRole("checkbox", { name: "Transform fault" }));
        expect(onToggle).toHaveBeenCalledWith("transform");
        await userEvent.click(screen.getByRole("checkbox", { name: "Plates (click to identify)" }));
        expect(onToggle).toHaveBeenCalledWith("plates");
        await userEvent.click(screen.getByRole("button", { name: "Collapse panel" }));
        expect(togglePanel).toHaveBeenCalledTimes(1);
    });

    it("collapses to a single control and can render inside the phone sheet", async () => {
        const togglePanel = vi.fn();
        const { rerender } = render(
            <LegendPanel
                open={false}
                categories={CATEGORIES}
                velocityScale={null}
                visibility={visibility}
                onToggle={() => {}}
                togglePanel={togglePanel}
            />
        );
        expect(screen.queryByRole("checkbox")).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Legend +" }));
        expect(togglePanel).toHaveBeenCalledTimes(1);

        rerender(
            <LegendPanel
                embedded
                open={false}
                categories={CATEGORIES}
                velocityScale={null}
                visibility={visibility}
                onToggle={() => {}}
                togglePanel={togglePanel}
            />
        );
        expect(screen.getByRole("checkbox", { name: "Orogeny" })).toBeInTheDocument();
        expect(screen.getByRole("checkbox", { name: "Velocity vectors" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Legend +" })).toBeNull();
    });
});

describe("tectonics info panel", () => {
    it("names the plate and its code, and closes", async () => {
        const onClose = vi.fn();
        render(<InfoPanel plate={{ PlateName: "Pacific", Code: "PA" }} onClose={onClose} />);
        expect(screen.getByRole("heading", { name: "Pacific" })).toBeInTheDocument();
        expect(screen.getByText("PA")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("keeps the same fields without a close button when embedded", () => {
        render(<InfoPanel embedded plate={{ PlateName: "Nazca", Code: "NZ" }} onClose={() => {}} />);
        expect(screen.getByRole("heading", { name: "Nazca" })).toBeInTheDocument();
        expect(screen.getByText("NZ")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    });
});
