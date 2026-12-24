import { render, screen } from "@testing-library/react";
import cytoscape from "cytoscape";
import { describe, expect, it, vi } from "vitest";
import NodeToolTip from "./NodeToolTip";
import {
    HOUSE_LINE_COLORS,
    connectedGroups,
    convertToChart,
    createLabel,
    dataAsOfText,
    houseBranches,
    kinOf,
    latestBorn,
    mergeMonarchies,
    monarchImageUrl,
    monarchyColors,
    readRoyaltyIndex,
    searchDates,
    setPortraitIds,
} from "./RoyalTreeUtils";

vi.unmock("cytoscape");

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

// A small house: founder f; his sons a and b are members, and so are their
// sons. "x" is a member on a small side line through the non-member "link".
function smallHouse() {
    const nodes = {
        f: person("f", "Founder"),
        a: person("a", "A", { father: "f", spouse: ["wa"] }),
        wa: person("wa", "Wife of A", { "sex or gender": "female", spouse: ["a"] }),
        b: person("b", "B", { father: "f" }),
        a1: person("a1", "A1", { father: "a", mother: "wa" }),
        a2: person("a2", "A2", { father: "a", mother: "wa" }),
        b1: person("b1", "B1", { father: "b" }),
        b2: person("b2", "B2", { father: "b" }),
        link: person("link", "Link", { father: "f" }),
        x: person("x", "X", { father: "link" }),
    };
    const members = { f: 6, a: 6, b: 6, a1: 6, a2: 6, b1: 6, b2: 6, x: 6 };
    return { type: "house", members, monarchList: ["b1", "a1"], nodes };
}

describe("house views", () => {
    it("show members and spouses, adding only the relatives that join groups", () => {
        // p and q are married cousins; their son r married w.
        const nodes = {
            anc: person("anc", "Ancestor"),
            gp: person("gp", "P's father", { father: "anc" }),
            gq: person("gq", "Q's father", { father: "anc" }),
            p: person("p", "P", { father: "gp", spouse: ["q"] }),
            q: person("q", "Q", { "sex or gender": "female", father: "gq", spouse: ["p"] }),
            r: person("r", "R", { father: "p", mother: "q", spouse: ["w"] }),
            w: person("w", "W", { "sex or gender": "female", spouse: ["r"] }),
            // Only her own record names the marriage.
            w2: person("w2", "Second wife", { "sex or gender": "female", spouse: ["r"] }),
        };
        const house = { type: "house", members: { p: 6, q: 6, r: 6 }, monarchList: ["r"], nodes };
        const ids = (merged) => Object.keys(merged.data).sort();
        expect(ids(mergeMonarchies([house], ["H"]))).toEqual(["p", "q", "r", "w", "w2"]);
        const all = mergeMonarchies([house], ["H"], undefined, { allRelatives: true });
        expect(ids(all)).toEqual(["gp", "gq", "p", "q", "r", "w", "w2"]);
        // With a monarchy selected, houses keep the full connecting ancestry.
        const mixed = mergeMonarchies([house, { nodes: { m: person("m", "M") }, monarchList: ["m"] }], ["H", "M"]);
        expect(ids(mixed)).toEqual(["gp", "gq", "m", "p", "q", "r"]);
    });

    it("join a second family that the largest one cannot reach", () => {
        const nodes = {
            a: person("a", "A"), b: person("b", "B", { father: "a" }), c: person("c", "C", { father: "b" }),
            top: person("top", "Shared ancestor"),
            s: person("s", "S", { father: "top" }), t: person("t", "T", { father: "top" }),
            u: person("u", "U", { father: "s" }), v: person("v", "V", { father: "t" }),
        };
        const house = { type: "house", members: { a: 6, b: 6, c: 6, u: 6, v: 6 }, monarchList: [], nodes };
        const merged = mergeMonarchies([house], ["H"]);
        const groups = connectedGroups(Object.keys(merged.data), merged.data).map((group) => group.sort());
        expect(groups).toEqual([["a", "b", "c"], expect.arrayContaining(["s", "t", "u", "v"])]);
    });

    it("show the highest rank when nobody holds a chosen one", () => {
        const nodes = { c: person("c", "Count"), d: person("d", "Other") };
        const house = { type: "house", members: { c: 1, d: 0 }, monarchList: [], nodes };
        expect(Object.keys(mergeMonarchies([house], ["H"]).data)).toEqual(["c"]);
    });

    it("colour lines by branch below the first split, and leave other views alone", () => {
        const house = smallHouse();
        const merged = mergeMonarchies([house], ["H"]);
        const { branchOf, heads } = houseBranches(house.nodes, merged.memberFlag);
        expect(heads).toEqual(["a", "b"]);
        expect(branchOf.a1).toBe(0);
        expect(branchOf.b2).toBe(1);
        expect(branchOf.f).toBeUndefined();
        const chart = convertToChart(merged.data, [], new Set(), {}, [], false, merged.memberFlag, merged.branchOf);
        const colourTo = (id) => chart.edges.find((e) => e.target === id).color;
        expect(colourTo("b1")).toBe(colourTo("b2"));
        expect(colourTo("a1")).not.toBe(colourTo("b1"));
        expect(colourTo("link")).not.toBe(colourTo("a1"));
        expect(colourTo("link")).not.toBe(colourTo("b1"));
        const plain = convertToChart(merged.data, [], new Set(), {}, [], false, merged.memberFlag);
        expect(new Set(["a1", "b1", "a"].map((id) => plain.edges.find((e) => e.target === id).color)).size).toBe(1);
    });

    it("open on the ruler born last", () => {
        expect(latestBorn([
            person("old", "Old", { "date of birth": "+1500-01-01T00:00:00Z" }),
            person("new", "New", { "date of birth": "+1700-01-01T00:00:00Z" }),
            person("unknown", "Unknown"),
        ])).toBe("new");
        expect(latestBorn([person("only", "Only")])).toBe("only");
    });
});

describe("kinOf", () => {
    it("is the person's parents, spouses and children, not siblings", () => {
        const data = {
            dad: person("dad", "Dad", { spouse: ["mum"] }),
            mum: person("mum", "Mum", { "sex or gender": "female", spouse: ["dad"] }),
            me: person("me", "Me", { father: "dad", mother: "mum", spouse: ["wife"] }),
            sis: person("sis", "Sis", { father: "dad", mother: "mum" }),
            wife: person("wife", "Wife", { "sex or gender": "female", spouse: ["me"] }),
            kid: person("kid", "Kid", { father: "me", mother: "wife" }),
            lone: person("lone", "Lone child", { father: "me" }),
        };
        const chart = convertToChart(data, []);
        const cy = cytoscape({
            headless: true,
            elements: [
                ...chart.nodes.map((n) => ({ group: "nodes", data: { id: n.id, type: n.type } })),
                ...chart.edges.map((e, i) => ({ group: "edges", data: { ...e, id: `e${i}`, style: undefined } })),
            ],
        });
        const ids = kinOf(cy.getElementById("me")).nodes('[type != "marriage"]').map((n) => n.id()).sort();
        expect(ids).toEqual(["dad", "kid", "lone", "me", "mum", "wife"]);
    });
});
