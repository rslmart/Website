import React from "react";
import { gzipSync } from "node:zlib";
import { MemoryRouter } from "react-router-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cytoscape from "cytoscape";
import RoyalTreePage from "./RoyalTreePage";
import { layoutGraph } from "./royalTreeLayout";

const MONARCHIES = ["England", "France", "Spain"];
const PEOPLE = {
    England: { id: "a", label: "A Monarch" },
    France: { id: "b", label: "B Monarch" },
    Spain: { id: "c", label: "C Monarch" },
};

function gzipJson(value) {
    const bytes = gzipSync(JSON.stringify(value));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function okJson(value) {
    return { ok: true, status: 200, arrayBuffer: async () => gzipJson(value) };
}

function payload(monarchy) {
    const person = { ...PEOPLE[monarchy], "sex or gender": "male" };
    return {
        nodes: { [person.id]: person },
        extendedNodes: { [person.id]: person },
        monarchList: [person.id],
    };
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

class ControllableWorker {
    static instances = [];
    constructor() {
        this.messages = [];
        ControllableWorker.instances.push(this);
    }
    postMessage(message) { this.messages.push(message); }
    terminate() {}
    replyLast(result) {
        const { id } = this.messages.at(-1);
        this.onmessage({ data: { id, result } });
    }
}

function graphNodeIds() {
    const calls = cytoscape.instances.flatMap((instance) => instance.add.mock.calls).filter(([elements]) =>
        Array.isArray(elements) && elements.some((element) => element.group === "nodes")
    );
    const elements = calls.at(-1)?.[0] ?? [];
    return elements.filter((element) => element.group === "nodes").map((element) => element.data.id).sort();
}

function title() {
    return document.querySelector(".royal-tree-title")?.textContent;
}

async function expectGraph(ids) {
    await waitFor(() => expect(graphNodeIds()).toEqual([...ids].sort()));
}

function expectSelection(selected) {
    for (const monarchy of MONARCHIES) {
        expect(screen.getByRole("checkbox", { name: monarchy })).toHaveProperty("checked", selected.includes(monarchy));
    }
}

function mockFetches(overrides = {}, portraits = async () => okJson([])) {
    vi.spyOn(global, "fetch").mockImplementation(async (url) => {
        const name = String(url).split("/").at(-1);
        if (name === "index.json") return okJson({ monarchies: MONARCHIES });
        if (name === "houses.json") return { ok: false, status: 404 };
        if (name === "portraits.gz") return portraits();
        const monarchy = name.replace(/\.json\.gz$/, "");
        if (overrides[monarchy]) return overrides[monarchy].promise;
        if (PEOPLE[monarchy]) return okJson(payload(monarchy));
        throw new Error(`Unexpected fetch: ${url}`);
    });
}

async function renderLoadedA() {
    render(<MemoryRouter><RoyalTreePage /></MemoryRouter>);
    await screen.findByRole("checkbox", { name: "France" });
    await expectGraph(["a"]);
    expect(title()).toBe("England");
    expectSelection(["England"]);
}

describe("RoyalTreePage deferred selection", () => {
    beforeEach(() => {
        cytoscape.instances.length = 0;
        // The page writes the selection to the address; start each test clean.
        window.history.replaceState(null, "", "/");
        window.localStorage.setItem("royaltyHelpSeen", "1");
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("ticks rapid B and C selections immediately, then commits A+B+C from the latest request", async () => {
        const b = deferred();
        const c = deferred();
        mockFetches({ France: b, Spain: c });
        await renderLoadedA();

        fireEvent.click(screen.getByRole("checkbox", { name: "France" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Spain" }));
        expectSelection(["England", "France", "Spain"]);
        expect(title()).toBe("England");
        await expectGraph(["a"]);

        await act(async () => b.resolve(okJson(payload("France"))));
        expect(title()).toBe("England");
        await act(async () => c.resolve(okJson(payload("Spain"))));
        await waitFor(() => expect(title()).toBe("England, France, Spain"));
        expectSelection(["England", "France", "Spain"]);
        await expectGraph(["a", "b", "c"]);
    });

    it("offers no choices until the portrait list settles, and drops an old list when it fails", async () => {
        const image = () => cytoscape.instances.flatMap((instance) => instance.add.mock.calls).flatMap(([elements]) => elements)
            .filter((element) => element.data?.id === "a").at(-1)?.data.image;
        const list = deferred();
        mockFetches({}, () => list.promise);
        const first = render(<MemoryRouter><RoyalTreePage /></MemoryRouter>);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
        expect(screen.queryByRole("checkbox", { name: "France" })).not.toBeInTheDocument();
        await act(async () => list.resolve(okJson(["a"])));
        await expectGraph(["a"]);
        expect(image()).toContain("/monarchy-small/a.webp");
        first.unmount();

        cytoscape.instances.length = 0;
        mockFetches({}, async () => ({ ok: false, status: 404 }));
        await renderLoadedA();
        expect(image()).toBeUndefined();
    });

    it("keeps A committed while B loads, then commits B's title, selection and graph", async () => {
        const b = deferred();
        mockFetches({ France: b });
        await renderLoadedA();

        fireEvent.click(screen.getByRole("checkbox", { name: "France" }));
        expect(title()).toBe("England");
        expectSelection(["England", "France"]);
        await expectGraph(["a"]);

        await act(async () => b.resolve(okJson(payload("France"))));
        await waitFor(() => expect(title()).toBe("England, France"));
        expectSelection(["England", "France"]);
        await expectGraph(["a", "b"]);
    });

    it("clears the found person when the new tree does not have them, even for a namesake", async () => {
        const namesake = { id: "b", label: "A Monarch", "sex or gender": "male" };
        const france = deferred();
        france.resolve(okJson({ nodes: { b: namesake }, extendedNodes: { b: namesake }, monarchList: ["b"] }));
        mockFetches({ France: france });
        await renderLoadedA();
        const search = screen.getByRole("combobox", { name: "Search for a person" });
        fireEvent.change(search, { target: { value: "A Monarch" } });
        fireEvent.mouseDown(screen.getByRole("option", { name: /A Monarch/ }));
        expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
        expect(search).toHaveValue("A Monarch");
        fireEvent.click(screen.getByRole("checkbox", { name: "France" }));
        await expectGraph(["a", "b"]);
        expect(search).toHaveValue("A Monarch");
        fireEvent.click(screen.getByRole("checkbox", { name: "England" }));
        await expectGraph(["b"]);
        await waitFor(() => expect(search).toHaveValue(""));
    });

    it("keeps a newer load error when an older selection finishes laying out", async () => {
        const b = deferred();
        const c = deferred();
        mockFetches({ France: b, Spain: c });
        await renderLoadedA();
        ControllableWorker.instances = [];
        vi.stubGlobal("Worker", ControllableWorker);

        fireEvent.click(screen.getByRole("checkbox", { name: "France" }));
        await act(async () => b.resolve(okJson(payload("France"))));
        await waitFor(() => expect(ControllableWorker.instances[0]?.messages).toHaveLength(1));

        fireEvent.click(screen.getByRole("checkbox", { name: "Spain" }));
        await act(async () => c.resolve({ ok: false, status: 503 }));
        const error = await screen.findByText(/Failed to load data: Failed to load .*Spain\.json\.gz \(503\)/);
        expectSelection(["England", "France"]);

        const worker = ControllableWorker.instances[0];
        await act(async () => worker.replyLast(layoutGraph(worker.messages[0].elements)));
        await expectGraph(["a", "b"]);
        expect(error).toBeInTheDocument();
        expectSelection(["England", "France"]);
        expect(title()).toBe("England, France");
    });

    it("keeps committed legend names and counts aligned during a pending removal", async () => {
        const initialFrance = deferred();
        const pendingFrance = deferred();
        const overrides = { France: initialFrance };
        mockFetches(overrides);
        await renderLoadedA();

        fireEvent.click(screen.getByRole("checkbox", { name: "France" }));
        const francePayload = payload("France");
        francePayload.nodes.b2 = { id: "b2", label: "B Second", "sex or gender": "male" };
        await act(async () => initialFrance.resolve(okJson(francePayload)));
        await waitFor(() => expect(title()).toBe("England, France"));
        await expectGraph(["a", "b", "b2"]);

        overrides.France = pendingFrance;
        fireEvent.click(screen.getByRole("checkbox", { name: "England" }));
        expectSelection(["France"]);
        expect(title()).toBe("England, France");
        const panel = within(document.querySelector(".filter-panel-container .control-panel"));
        const englandLegend = panel.getByText("England", { selector: "span" });
        const franceLegend = panel.getByText("France", { selector: "span" });
        expect(within(englandLegend.parentElement).getByText("1")).toBeInTheDocument();
        expect(within(franceLegend.parentElement).getByText("2")).toBeInTheDocument();
        expect(panel.getByText("shared between monarchies")).toBeInTheDocument();
        await expectGraph(["a", "b", "b2"]);
    });

    it("keeps the last good A when the current B request fails", async () => {
        const b = deferred();
        mockFetches({ France: b });
        await renderLoadedA();

        fireEvent.click(screen.getByRole("checkbox", { name: "France" }));
        expect(title()).toBe("England");
        expectSelection(["England", "France"]);
        await act(async () => b.resolve({ ok: false, status: 503 }));

        await screen.findByText(/Failed to load data: Failed to load .*France\.json\.gz \(503\)/);
        expect(title()).toBe("England");
        expectSelection(["England"]);
        await expectGraph(["a"]);
    });

    it("reverts rapid B and C selections to the last good A tree when the latest request fails", async () => {
        const b = deferred();
        const c = deferred();
        mockFetches({ France: b, Spain: c });
        await renderLoadedA();

        fireEvent.click(screen.getByRole("checkbox", { name: "France" }));
        fireEvent.click(screen.getByRole("checkbox", { name: "Spain" }));
        expectSelection(["England", "France", "Spain"]);
        expect(title()).toBe("England");

        await act(async () => c.reject(new Error("C request failed")));
        await screen.findByText("Failed to load data: C request failed");
        expectSelection(["England"]);
        expect(title()).toBe("England");
        await expectGraph(["a"]);
    });

    it("ignores a stale B failure after the newer C selection succeeds", async () => {
        const b = deferred();
        const c = deferred();
        const overrides = { France: b, Spain: c };
        mockFetches(overrides);
        await renderLoadedA();

        fireEvent.click(screen.getByRole("checkbox", { name: "France" }));
        overrides.France = { promise: Promise.resolve(okJson(payload("France"))) };
        fireEvent.click(screen.getByRole("checkbox", { name: "Spain" }));
        await act(async () => c.resolve(okJson(payload("Spain"))));
        await waitFor(() => expect(title()).toBe("England, France, Spain"));
        await expectGraph(["a", "b", "c"]);

        await act(async () => b.reject(new Error("stale B failure")));
        expect(screen.queryByText("Failed to load data: stale B failure")).toBeNull();
        expect(title()).toBe("England, France, Spain");
        expectSelection(["England", "France", "Spain"]);
        await expectGraph(["a", "b", "c"]);
    });
});
