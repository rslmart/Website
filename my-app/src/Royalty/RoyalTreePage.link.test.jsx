import React from "react";
import { gzipSync } from "node:zlib";
import { MemoryRouter } from "react-router-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cytoscape from "cytoscape";
import RoyalTreePage from "./RoyalTreePage";

// One Q-id person per tree. The cytoscape mock has no nodes, so each graph it
// creates answers getElementById for these people with a small fake node.
const PEOPLE = {
    England: { id: "Q1", label: "A Monarch" },
    France: { id: "Q2", label: "B Monarch" },
    Spain: { id: "Q3", label: "C Monarch" },
};
const MONARCHIES = Object.keys(PEOPLE);

function okJson(value) {
    const bytes = gzipSync(JSON.stringify(value));
    return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

function payload(monarchy) {
    const person = { ...PEOPLE[monarchy], "sex or gender": "male" };
    return { nodes: { [person.id]: person }, extendedNodes: {}, monarchList: [person.id] };
}

function fakeNode(person) {
    const node = {
        id: () => person.id,
        data: (key) => (key ? undefined : { ...person, monarch: true }),
        empty: () => false,
        nonempty: () => true,
        removeClass: () => node,
        addClass: () => node,
    };
    return node;
}

class PatchingInstances extends Array {
    push(...instances) {
        instances.forEach((cy) => {
            cy.getElementById = (id) => {
                const person = Object.values(PEOPLE).find((p) => p.id === id);
                return person ? fakeNode(person) : { empty: () => true, nonempty: () => false };
            };
        });
        return super.push(...instances);
    }
}

function mockFetches(waiting = {}) {
    vi.spyOn(global, "fetch").mockImplementation(async (url) => {
        const name = String(url).split("/").at(-1);
        if (name === "index.json") return okJson({ monarchies: MONARCHIES });
        if (name === "houses.json") return { ok: false, status: 404 };
        if (name === "portraits.gz") return okJson([]);
        const monarchy = name.replace(/\.json\.gz$/, "");
        if (waiting[monarchy]) return waiting[monarchy];
        return okJson(payload(monarchy));
    });
}

const address = () => window.location.pathname + window.location.search + window.location.hash;
const title = () => document.querySelector(".royal-tree-title")?.textContent;

describe("RoyalTree shareable links", () => {
    const original = cytoscape.instances;

    beforeEach(() => {
        cytoscape.instances = new PatchingInstances();
        window.localStorage.setItem("royaltyHelpSeen", "1");
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        cytoscape.instances = original;
        window.history.replaceState(null, "", "/");
        vi.restoreAllMocks();
    });

    it("restores the trees and the open person, keeps other parameters, and drops the person on close", async () => {
        window.history.replaceState(null, "", "/RoyalTree?trees=France&person=Q2&measure=1#top");
        mockFetches();
        render(<MemoryRouter><RoyalTreePage /></MemoryRouter>);
        expect(await screen.findByRole("link", { name: "B Monarch on Wikidata (opens in a new tab)" })).toBeInTheDocument();
        expect(title()).toBe("France");
        expect(address()).toBe("/RoyalTree?trees=France&person=Q2&measure=1#top");

        fireEvent.click(screen.getByRole("button", { name: "Close details" }));
        await waitFor(() => expect(address()).toBe("/RoyalTree?trees=France&measure=1#top"));
    });

    it("lets the visitor's tree choice win over a link that is still loading", async () => {
        let releaseFrance;
        const france = new Promise((resolve) => { releaseFrance = () => resolve(okJson(payload("France"))); });
        window.history.replaceState(null, "", "/RoyalTree?trees=France&person=Q2");
        mockFetches({ France: france });
        render(<MemoryRouter><RoyalTreePage /></MemoryRouter>);
        fireEvent.click(await screen.findByRole("checkbox", { name: "Spain" }));
        releaseFrance();
        await waitFor(() => expect(title()).toBe("France, Spain"));
        await waitFor(() => expect(address()).toBe("/RoyalTree?trees=France,Spain"));
        expect(screen.queryByRole("link", { name: /B Monarch on Wikidata/ })).not.toBeInTheDocument();
    });

    it("ignores unknown trees and people and leaves a clean address", async () => {
        window.history.replaceState(null, "", "/RoyalTree?trees=Atlantis&person=Q404");
        mockFetches();
        render(<MemoryRouter><RoyalTreePage /></MemoryRouter>);
        await waitFor(() => expect(title()).toBe("England"));
        await waitFor(() => expect(address()).toBe("/RoyalTree"));
        expect(document.querySelector(".royal-tree-error")).toBeNull();
    });
});
