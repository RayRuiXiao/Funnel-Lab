import { describe, expect, it } from "vitest";
import { WAVES } from "../../../lib/domain.ts";
import type { FunnelItem } from "../api.ts";
import { changeBetween, overlapNote, partialNote, splitPartial } from "./Timeline.tsx";

const point = (percent: number, n: number) =>
  ({ value: { percent }, precision: { n_eff: n, ci: [0, 1], moe: 0 }, sample: { size: n, indicator: n >= 200 ? "RELIABLE" : "INSUFFICIENT" } }) as unknown as FunnelItem;

describe("timeline change badge", () => {
  it("is the end minus the start (86% → 82% is -4 pts)", () => {
    expect(Math.round(changeBetween(point(0.86, 2000), point(0.82, 2000), 9, 3).diff * 100)).toBe(-4);
  });
  it("is significant for a real move between windows that don't overlap", () => {
    expect(changeBetween(point(0.86, 2000), point(0.82, 2000), 9, 3).is_significant).toBe(true);
  });
  it("is never significant between overlapping rolling windows (shared respondents)", () => {
    expect(changeBetween(point(0.86, 2000), point(0.82, 2000), 2, 3).is_significant).toBe(false);
  });
  it("isn't significant for a small move on a small sample", () => {
    expect(changeBetween(point(0.5, 40), point(0.45, 40), 9, 3).is_significant).toBe(false);
  });
  it("can be significant from the survey's first month (its 1-month point) to a 3-month average 11 months later", () => {
    expect(changeBetween(point(0.27, 600), point(0.2, 1900), 11, 3).is_significant).toBe(true);
  });
  it("is never significant across a full year of 12-month averages (the last one includes the first month)", () => {
    expect(changeBetween(point(0.27, 600), point(0.2, 7000), 11, 12).is_significant).toBe(false);
  });
});

describe("the survey's first months on the Timeline", () => {
  const pts = (waves: number[]) => waves.map((w) => ({ period: WAVES[w] }));
  it("dashes the points with fewer months than the rolling average, joined to the first full one", () => {
    const { partial, full } = splitPartial(pts([0, 1, 2, 3]), 3);
    expect(partial.map((p) => p.period)).toEqual([WAVES[0], WAVES[1], WAVES[2]]);
    expect(full.map((p) => p.period)).toEqual([WAVES[2], WAVES[3]]);
  });
  it("draws everything solid when every point has its full window", () => {
    expect(splitPartial(pts([6, 7, 8]), 3)).toEqual({ partial: [], full: pts([6, 7, 8]) });
    expect(splitPartial(pts([0, 1]), 1).partial).toEqual([]);
  });
  it("dashes everything when no point has a full window yet", () => {
    expect(splitPartial(pts([0, 1, 2]), 12)).toEqual({ partial: pts([0, 1, 2]), full: [] });
  });
  it("says briefly which points have fewer months, and why", () => {
    const all = WAVES.map((_, i) => i);
    expect(partialNote(all, 3)).toBe("Dashed: Dec '25 and Jan '26 have only 1 and 2 months of data, as the survey starts in Dec 2025.");
    expect(partialNote(all, 6)).toBe("Dashed: Dec '25 to Apr '26 have under 6 months of data, as the survey starts in Dec 2025.");
    expect(partialNote([1, 2, 3], 3)).toBe("Dashed: Jan '26 has only 2 months of data, as the survey starts in Dec 2025.");
    expect(partialNote(all, 1)).toBeNull();
    expect(partialNote([6, 7, 8], 6)).toBeNull();
  });
  it("says so when every two points share months, so no change can show as real", () => {
    const all = WAVES.map((_, i) => i);
    expect(overlapNote(all, 12)).toMatch(/^Every two points here share months/);
    expect(overlapNote([6, 7, 8, 9, 10, 11], 6)).toMatch(/^Every two points here share months/);
    expect(overlapNote(all, 6)).toBeNull();
    expect(overlapNote([11], 3)).toBeNull();
  });
});
