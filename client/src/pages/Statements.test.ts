import { describe, expect, it } from "vitest";
import { packPills } from "./Statements.tsx";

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
