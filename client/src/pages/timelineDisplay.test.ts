import { describe, expect, it } from "vitest";
import { DISPLAY_OPTIONS, RECOMMENDED, encodeDisplay, isRecommended, parseDisplay, rememberDisplay, rememberedDisplay } from "./timelineDisplay.ts";

describe("Timeline Display options", () => {
  it("offers what the chart draws besides its lines, all on as Recommended", () => {
    expect(DISPLAY_OPTIONS.map((o) => o.label)).toEqual(["Milestones", "Likely ranges", "Change badges", "Value pills"]);
    expect(isRecommended(RECOMMENDED)).toBe(true);
    expect(isRecommended(["milestones", "pills"])).toBe(false);
  });

  it("round-trip through a link, in the menu's order, with none as 'none'", () => {
    expect(encodeDisplay(["pills", "milestones"])).toBe("milestones,pills");
    expect(encodeDisplay([])).toBe("none");
    for (const on of [[], ["ranges"], ["milestones", "badges", "pills"], RECOMMENDED] as const) expect(parseDisplay(encodeDisplay([...on]))).toEqual(on);
  });

  it("read a link leniently: no param means the remembered choice, unknown options are dropped", () => {
    expect(parseDisplay(null)).toBeNull();
    expect(parseDisplay("pills,sparkles,pills")).toEqual(["pills"]);
  });

  it("are remembered while moving around the app", () => {
    expect(rememberedDisplay()).toEqual(RECOMMENDED);
    rememberDisplay(["badges"]);
    expect(rememberedDisplay()).toEqual(["badges"]);
    rememberDisplay(RECOMMENDED);
  });
});
