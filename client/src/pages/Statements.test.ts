import { describe, expect, it } from "vitest";
import { competitorAverage, packPills } from "./Statements.tsx";

const W = 40; // pill width
const gaps = (xs: number[]) => xs.slice(1).map((x, i) => x - xs[i]);

describe("statement pills", () => {
  it("leaves pills that don't overlap where they are", () => {
    expect(packPills([100, 200, 300], 600)).toEqual([100, 200, 300]);
  });
  it("pushes overlapping pills apart, keeping their order", () => {
    const out = packPills([200, 205, 210], 600);
    expect(gaps(out).every((g) => g >= W)).toBe(true);
    expect(out[0]).toBe(200);
  });
  it("keeps every pill inside the strip, pulling back from the right edge", () => {
    const out = packPills([590, 595, 598], 600);
    expect(out.at(-1)).toBeLessThanOrEqual(600 - W / 2);
    expect(out[0]).toBeGreaterThanOrEqual(W / 2);
    expect(gaps(out).every((g) => g >= W)).toBe(true);
  });
});

describe("competitor average", () => {
  const row = (brand_id: string, statement: string, percent: number) =>
    ({ brand_id, brand_name: brand_id, statement, metric: "PROMPTED_AWARENESS", value: { percent, weight: 0, base_weight: 0 }, sample: { indicator: "INSUFFICIENT", size: 40 }, precision: { n_eff: 40, ci: [0, 1], moe: 0.1 } }) as any;
  it("averages the competitors on each statement, leaving the account brand out", () => {
    const out = competitorAverage([row("lrp", "A", 0.9), row("cerave", "A", 0.2), row("avene", "A", 0.4), row("cerave", "B", 0.5), row("avene", "B", 0.7)], "lrp");
    expect(out.map((r) => [r.statement, Math.round(r.value.percent * 100)])).toEqual([["A", 30], ["B", 60]]);
    expect(out[0]).toMatchObject({ brand_id: "competitor-average", sample: { indicator: "RELIABLE", size: 2 } });
  });
  it("needs at least two competitors", () => {
    expect(competitorAverage([row("lrp", "A", 0.9), row("cerave", "A", 0.2)], "lrp")).toEqual([]);
  });
});
