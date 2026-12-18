import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { ROUTES } from "../src/siteMeta.js";

const source = readFileSync(new URL("./spa-routes.candidate.js", import.meta.url), "utf8");
const context = vm.createContext({});
vm.runInContext(source, context, { filename: "spa-routes.candidate.js" });

function event(uri, querystring = {}) {
    return { request: { uri, querystring, method: "GET", headers: {} } };
}

test("every canonical route and trailing-slash variant selects its own shell", () => {
    const root = event("/");
    assert.strictEqual(context.handler(root), root.request);
    assert.equal(root.request.uri, "/index.html");

    for (const route of ROUTES.filter(({ path }) => path !== "/")) {
        const plain = event(route.path);
        assert.strictEqual(context.handler(plain), plain.request);
        assert.equal(plain.request.uri, `${route.path}.html`);

        const trailing = event(`${route.path}/`);
        assert.strictEqual(context.handler(trailing), trailing.request);
        assert.equal(trailing.request.uri, `${route.path}/index.html`);
    }
});

test("population aliases permanently redirect to Density and preserve the query", () => {
    for (const uri of ["/population", "/Population", "/POPULATION/"]) {
        const response = context.handler(event(uri, {
            from: { value: "old link" },
            tag: { value: "a", multiValue: ["a", "b"] },
        }));
        assert.equal(response.statusCode, 308);
        assert.equal(response.headers.location.value, "/Density?from=old%20link&tag=a&tag=b");
    }

    const noQuery = context.handler(event("/population"));
    assert.equal(noQuery.headers.location.value, "/Density");
});

test("unknown extensionless paths and data or asset URIs pass through unchanged", () => {
    for (const uri of [
        "/not-a-page",
        "/hurricane/gridsat/hour-without-extension",
        "/hurricane/storms.json.gz",
        "/assets/index-current.js",
    ]) {
        const input = event(uri);
        const original = input.request;
        assert.strictEqual(context.handler(input), original);
        assert.equal(original.uri, uri);
    }
});
