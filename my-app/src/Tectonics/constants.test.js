import { describe, expect, it } from "vitest";
import {
    CATEGORIES,
    STEP_CLASS_CATEGORY,
    STEP_CLASS_LABEL,
    TOOTH_LENGTH_PX,
    TOOTH_SPACING_PX,
    categoryForStepClass,
    colorForStepClass,
} from "./constants";

describe("PB2002 step-class contract", () => {
    it("maps every step class onto one legend category and one label", () => {
        expect(Object.keys(STEP_CLASS_CATEGORY).sort()).toEqual(Object.keys(STEP_CLASS_LABEL).sort());
        for (const [code, category] of Object.entries(STEP_CLASS_CATEGORY)) {
            expect(CATEGORIES[category].label.length).toBeGreaterThan(0);
            expect(categoryForStepClass(code)).toBe(category);
            expect(colorForStepClass(code)).toBe(CATEGORIES[category].color);
            expect(STEP_CLASS_LABEL[code]).toMatch(/boundary|ridge|fault|zone/i);
        }
        expect(new Set(Object.values(STEP_CLASS_CATEGORY))).toEqual(new Set(Object.keys(CATEGORIES)));
    });

    it("leaves an unknown step class uncategorised", () => {
        expect(categoryForStepClass("ZZZ")).toBeUndefined();
        expect(categoryForStepClass(undefined)).toBeUndefined();
        const fallback = colorForStepClass("ZZZ");
        expect(fallback).toHaveLength(3);
        expect(fallback).toEqual(colorForStepClass(undefined));
        for (const { color } of Object.values(CATEGORIES)) {
            expect(fallback).not.toBe(color);
        }
    });

    it("spaces subduction teeth in pixels", () => {
        expect(TOOTH_SPACING_PX).toBeGreaterThan(TOOTH_LENGTH_PX);
        expect(TOOTH_LENGTH_PX).toBeGreaterThan(0);
    });
});
