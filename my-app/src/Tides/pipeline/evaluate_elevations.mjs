#!/usr/bin/env node
/* Evaluate decoded texture samples with the exact browser harmonic code. */
import { readFileSync, writeFileSync } from "node:fs";
import { prepareFrame } from "../harmonics.mjs";
import { predictElevation } from "../elevation.mjs";

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: evaluate_elevations.mjs input.json output.json");
const cases = JSON.parse(readFileSync(input, "utf8"));
const result = cases.map((item) => ({
    id: item.id,
    metres: predictElevation(item.samples, prepareFrame(item.timeMs)),
}));
writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
