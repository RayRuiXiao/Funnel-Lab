import { describe, expect, it } from "vitest";
import type { FunnelItem } from "../api.ts";
import { changeBetween } from "./Timeline.tsx";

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
});
