import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import NodeToolTip from "./NodeToolTip";
import {
    HOUSE_LINE_COLORS,
    convertToChart,
    createLabel,
    dataAsOfText,
    mergeMonarchies,
    monarchImageUrl,
    monarchyColors,
    readRoyaltyIndex,
    searchDates,
    setPortraitIds,
} from "./RoyalTreeUtils";

function person(id, label, extra = {}) {
    return { id, label, "sex or gender": "male", ...extra };
}

describe("royalty index provenance", () => {
    it("reads a name list and a stamped index", () => {
        expect(readRoyaltyIndex(["England", "France"]).monarchies).toEqual(["England", "France"]);
        expect(dataAsOfText(readRoyaltyIndex(["England"]))).toBe("");
        const index = readRoyaltyIndex({
            generatedAt: "2026-11-19T03:04:05Z",
            sourceWindow: { from: "2026-11-01T00:00:00Z", to: "2026-11-19T03:04:05Z" },
            monarchies: ["England"],
        });
        expect(index.monarchies).toEqual(["England"]);
        expect(dataAsOfText(index)).toBe("Data as of 2026-11-19 (Wikidata 2026-11-01 – 2026-11-19)");
        expect(dataAsOfText({
            generatedAt: "2026-11-19T03:04:05Z",
            sourceWindow: { from: "2026-11-19T03:04:05Z", to: "2026-11-19T03:04:05Z" },
        })).toBe("Data as of 2026-11-19");
    });
});

describe("RoyalTree labels, search dates, and BCE tooltips", () => {
    const caesar = {
        id: "Q1048",
        label: "Julius Caesar",
        "date of birth": "-0100-07-12T00:00:00Z",
        "date of death": "-0044-03-15T00:00:00Z",
    };

    it("formats a BCE life span for the label and the search row", () => {
        expect(createLabel(caesar)).toBe("Julius Caesar\n101 BCE-45 BCE");
        expect(searchDates(caesar)).toBe("101 BCE–45 BCE");
        expect(searchDates({ label: "Unknown" })).toBe("");
        expect(monarchImageUrl("Q1048")).toBe("https://makoa.link/monarchy-small/Q1048.webp");
        expect(monarchyColors(6)).toBe(monarchyColors(0));
        expect(monarchyColors(-1)).toBe(monarchyColors(5));
    });

    it("shows the day-precision BCE dates in the tooltip", () => {
        render(
            <NodeToolTip
                data={{
                    ...caesar,
                    "date of birth": { time: "-0100-07-12T00:00:00Z", precision: 11 },
                    "date of death": { time: "-0044-03-15T00:00:00Z", precision: 11 },
                }}
            />
        );
        expect(screen.getByText("Julius Caesar")).toBeInTheDocument();
        expect(screen.getByText("12 July 101 BCE")).toBeInTheDocument();
        expect(screen.getByText("15 March 45 BCE")).toBeInTheDocument();
        expect(screen.getByText("Date of birth:")).toBeInTheDocument();
        expect(screen.getByText("Date of death:")).toBeInTheDocument();
    });
});

describe("convertToChart", () => {
    const data = {
        dad: person("dad", "Dad", { "sex or gender": "male", spouse: ["mom", "ghost"], family: "Tudor" }),
        mom: person("mom", "Mom", { "sex or gender": "female", spouse: ["dad"] }),
        child: person("child", "Child", {
            "sex or gender": "female",
            father: "dad",
            mother: "mom",
            sibling: ["sib"],
            family: "Tudor",
            image: ["portrait"],
        }),
        // Has a Commons image but no small portrait was made.
        sib: person("sib", "Sib", { father: "dad", mother: "mom", sibling: ["child"], image: ["missing.jpg"] }),
        onlyMother: person("onlyMother", "Only mother", { mother: "mom", father: "" }),
        onlyFather: person("onlyFather", "Only father", { father: "dad" }),
        a: person("a", "Ada", { sibling: ["b"] }),
        b: person("b", "Bea", { sibling: ["a"] }),
        orphan: person("orphan", "Orphan", { sibling: ["missing"] }),
    };

    it("links spouses, parents, and siblings that the chart does not already connect", () => {
        setPortraitIds(["child"]);
        const chart = convertToChart(
            data,
            ["child"],
            new Set(["child"]),
            { child: 1 },
            [{ source: "child", target: "missing" }, { source: "dad", target: "child" }],
            true,
            new Set(["dad", "mom", "child"]),
        );
        const marriage = chart.nodes.find(node => node.type === "marriage");
        expect(marriage.label).toBe("Dad + Mom");
        expect(chart.nodes.filter(node => node.type === "marriage")).toHaveLength(1);
        expect(chart.edges.some(edge => edge.source === marriage.id && edge.target === "child")).toBe(true);
        expect(chart.edges.some(edge => edge.source === "mom" && edge.target === "onlyMother")).toBe(true);
        expect(chart.edges.some(edge => edge.source === "dad" && edge.target === "onlyFather")).toBe(true);
        expect(chart.edges.some(edge => edge.relation === "sibling" && edge.source === "a")).toBe(true);
        expect(chart.edges.some(edge => edge.relation === "sibling" && (edge.source === "child" || edge.target === "sib"))).toBe(false);
        expect(chart.edges.some(edge => edge.relation === "succession" && edge.source === "dad" && edge.target === "child")).toBe(true);
        expect(chart.edges.some(edge => edge.target === "missing")).toBe(false);

        const child = chart.nodes.find(node => node.id === "child");
        expect(child.monarch).toBe(true);
        expect(child.icon.img).toBe(monarchImageUrl("child"));
        // Only listed portraits are requested; the rest keep their colour.
        expect(chart.nodes.find(node => node.id === "sib").icon).toBeUndefined();
        expect(child.band).toBe(1);
        const orphan = chart.nodes.find(node => node.id === "orphan");
        expect(orphan.isBridge).toBe(true);
        const tudor = chart.edges.filter(edge => edge.family === "Tudor");
        expect(tudor.length).toBeGreaterThan(1);
        expect(new Set(tudor.map(edge => edge.color)).size).toBe(1);
    });

    it("omits the succession overlay when it is off", () => {
        const chart = convertToChart(data, [], new Set(), {}, [{ source: "dad", target: "child" }], false, null);
        expect(chart.edges.some(edge => edge.relation === "succession")).toBe(false);
        expect(chart.nodes.find(node => node.id === "orphan").isBridge).toBe(false);
    });
});

describe("mergeMonarchies", () => {
    it("bridges two monarchies through a shared ancestor and lists search rows", () => {
        const anc = person("anc", "Ancestor");
        const e1 = person("e1", "English", { father: "anc" });
        const e2 = person("e2", "English heir", { father: "e1" });
        const f1 = person("f1", "French", { father: "anc" });
        const blank = { id: "blank" };
        const merged = mergeMonarchies([
            { nodes: { e1, e2, blank }, extendedNodes: { anc }, monarchList: ["e1", "e2"] },
            { nodes: { f1 }, extendedNodes: { anc, f1 }, monarchList: ["f1"] },
        ], ["England", "France"], { includeSiblings: false, maxDepth: 2 });

        expect(merged.data.anc.label).toBe("Ancestor");
        expect(merged.sharedNodes.has("anc")).toBe(true);
        expect(merged.memberFlag.has("e1")).toBe(true);
        expect(merged.memberFlag.has("anc")).toBe(false);
        expect(merged.successionEdges).toEqual([
            expect.objectContaining({ source: "e1", target: "e2", monarchy: "England" }),
        ]);
        expect(merged.peopleList.map(row => row.label)).toEqual([
            "Ancestor", "English", "English heir", "French",
        ]);
        expect(merged.peopleList.find(row => row.id === "e1")).toMatchObject({ monarch: true, dates: "" });
        expect(merged.memberCounts).toEqual([3, 1]);
    });

    it("uses a sibling only when that bridge is requested", () => {
        const anc = person("anc", "Ancestor");
        const sib = person("sib", "Sibling", { father: "anc" });
        const e1 = person("e1", "English", { sibling: ["sib"] });
        const f1 = person("f1", "French", { father: "anc" });
        const payloads = [
            { nodes: { e1 }, extendedNodes: { sib, anc }, monarchList: ["e1"] },
            { nodes: { f1 }, extendedNodes: { anc }, monarchList: ["f1"] },
        ];
        const closed = mergeMonarchies(payloads, ["England", "France"], { includeSiblings: false, maxDepth: 2 });
        expect(closed.data.sib).toBeUndefined();
        expect(closed.data.anc).toBeUndefined();

        const open = mergeMonarchies(payloads, ["England", "France"], { includeSiblings: true, maxDepth: 2 });
        expect(open.data.sib.label).toBe("Sibling");
        expect(open.data.anc.label).toBe("Ancestor");
        expect(open.sharedNodes.has("anc")).toBe(true);
    });

    it("keeps a house's ranked members and the ancestor that connects them", () => {
        const par = person("par", "Parent");
        const emperor = person("h1", "Emperor", { father: "par" });
        const count = person("h2", "Count");
        const duke = person("h3", "Duke", { father: "par" });
        const merged = mergeMonarchies([{
            type: "house",
            members: { h1: 6, h2: 1, h3: 3 },
            monarchList: ["h1"],
            nodes: {},
            extendedNodes: { h1: emperor, h2: count, h3: duke, par },
        }], ["Tudor"]);
        expect(Object.keys(merged.data).sort()).toEqual(["h1", "h3", "par"]);
        expect(merged.memberFlag.has("h1")).toBe(true);
        expect(merged.memberFlag.has("h3")).toBe(true);
        expect(merged.memberFlag.has("par")).toBe(false);
        expect(merged.memberFlag.has("h2")).toBe(false);
        expect(merged.successionEdges).toEqual([]);
        expect(merged.memberCounts).toEqual([2]);
    });
});

describe("house line colours", () => {
    it("are distinct and keep 3:1 contrast with the light canvas", () => {
        const luminance = (hex) => {
            const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
                .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const canvas = luminance("#F4F5F2");
        expect(new Set(HOUSE_LINE_COLORS).size).toBe(HOUSE_LINE_COLORS.length);
        HOUSE_LINE_COLORS.forEach((hex) => {
            expect((canvas + 0.05) / (luminance(hex) + 0.05), hex).toBeGreaterThanOrEqual(3);
        });
    });
});
