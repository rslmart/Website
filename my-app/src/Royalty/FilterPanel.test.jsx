import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import FilterPanel from "./filter-panel";

const bridgeOptions = { includeSiblings: false, maxDepth: 2 };
const rankOptions = { visibleRanks: [6, 5, 4, 3] };

function renderPanel(overrides = {}) {
    const handlers = {
        onChange: vi.fn(),
        onBridgeChange: vi.fn(),
        onRankChange: vi.fn(),
        onToggleSuccession: vi.fn(),
    };
    render(
        <FilterPanel
            selectedMonarchs={["England", "France", "house-tudor"]}
            monarchyOptions={["England", "France"]}
            houseOptions={[{ id: "house-tudor", name: "House of Tudor" }]}
            memberCounts={[12, 9, 4]}
            sharedCount={2}
            bridgeOptions={bridgeOptions}
            rankOptions={rankOptions}
            showSuccession
            {...handlers}
            {...overrides}
        />
    );
    return handlers;
}

describe("monarchy filter panel", () => {
    it("adds and removes a monarchy, and shows each selection's count", async () => {
        const { onChange } = renderPanel();
        expect(screen.getByText("12")).toBeInTheDocument();
        expect(screen.getByText("shared between monarchies")).toBeInTheDocument();
        expect(screen.getByText("2")).toBeInTheDocument();

        await userEvent.click(screen.getByRole("checkbox", { name: "France" }));
        expect(onChange).toHaveBeenCalledWith("selectedMonarchs", ["England", "house-tudor"]);

        await userEvent.click(screen.getByRole("checkbox", { name: "England" }));
        expect(onChange).toHaveBeenLastCalledWith("selectedMonarchs", ["France", "house-tudor"]);
    });

    it("filters house ranks and widens the ancestor bridge", async () => {
        const { onRankChange, onBridgeChange, onToggleSuccession } = renderPanel();
        await userEvent.click(screen.getByRole("checkbox", { name: "Duke" }));
        expect(onRankChange).toHaveBeenCalledWith({ visibleRanks: [6, 5, 4] });

        fireEvent.change(screen.getByRole("slider"), { target: { value: "4" } });
        expect(onBridgeChange).toHaveBeenCalledWith({ includeSiblings: false, maxDepth: 4 });
        expect(screen.getByText("2 gen")).toBeInTheDocument();

        await userEvent.click(screen.getByRole("checkbox", { name: "Include siblings" }));
        expect(onBridgeChange).toHaveBeenCalledWith({ includeSiblings: true, maxDepth: 2 });

        await userEvent.click(screen.getByRole("checkbox", { name: "Show succession" }));
        expect(onToggleSuccession).toHaveBeenCalledWith(false);
    });

    it("hides the bridge controls until two groups are selected", () => {
        renderPanel({ selectedMonarchs: ["England"], sharedCount: 0 });
        expect(screen.queryByRole("slider")).toBeNull();
        expect(screen.queryByText("shared between monarchies")).toBeNull();
        expect(screen.getByRole("checkbox", { name: "Show succession" })).toBeInTheDocument();
    });

    it("offers every connecting relative only when houses alone are shown", async () => {
        renderPanel();
        expect(screen.queryByRole("checkbox", { name: "Show all connecting relatives" })).toBeNull();
    });

    it("turns on every connecting relative for a house view", async () => {
        const { onRankChange } = renderPanel({ selectedMonarchs: ["house-tudor"], memberCounts: [4] });
        await userEvent.click(screen.getByRole("checkbox", { name: "Show all connecting relatives" }));
        expect(onRankChange).toHaveBeenCalledWith({ visibleRanks: [6, 5, 4, 3], allRelatives: true });
    });
});
