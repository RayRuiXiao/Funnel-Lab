import { describe, expect, it } from "vitest";
import {
  indicatorFor, kishNeff, marginOfError, minimumDetectableChange, normalCdf, requiredNeffForMoe, twoProportionTest, wilson,
} from "./stats.ts";

describe("normalCdf", () => {
  it("matches standard normal table values", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.959964)).toBeCloseTo(0.975, 4);
    expect(normalCdf(-1)).toBeCloseTo(0.158655, 4);
  });
});

describe("margin of error", () => {
  it("is ±3.9 pts at n≈630, Tracksuit's stated national read", () => {
    expect(marginOfError(631)).toBeCloseTo(0.039, 3);
  });
  it("is roughly ±20 pts for a 25-person niche", () => {
    expect(marginOfError(25)).toBeCloseTo(0.196, 2);
  });
  it("inverts: required n for ±3.9% ≈ 632", () => {
    expect(requiredNeffForMoe(0.039)).toBeGreaterThanOrEqual(631);
    expect(requiredNeffForMoe(0.039)).toBeLessThanOrEqual(632);
  });
});

describe("kishNeff", () => {
  it("equals n when every weight is equal", () => {
    expect(kishNeff(100, 100)).toBe(100);
  });
  it("shrinks when weights vary (design effect)", () => {
    const w = [0.5, 0.5, 2, 2];
    const sum = w.reduce((a, b) => a + b, 0);
    const sum2 = w.reduce((a, b) => a + b * b, 0);
    expect(kishNeff(sum, sum2)).toBeCloseTo(2.94, 2);
  });
});

describe("wilson interval", () => {
  it("stays inside [0, 1] for extreme proportions", () => {
    const [lo, hi] = wilson(0, 20);
    expect(lo).toBe(0);
    expect(hi).toBeGreaterThan(0.1);
    expect(hi).toBeLessThan(0.2);
  });
  it("contains p", () => {
    const [lo, hi] = wilson(0.42, 500);
    expect(lo).toBeLessThan(0.42);
    expect(hi).toBeGreaterThan(0.42);
  });
});

describe("twoProportionTest", () => {
  it("flags a 7-pt move on ~1,500 people as significant", () => {
    expect(twoProportionTest(0.43, 1500, 0.36, 1500).significant).toBe(true);
  });
  it("does NOT flag a 5-pt move on 60 people", () => {
    expect(twoProportionTest(0.4, 60, 0.35, 60).significant).toBe(false);
  });
  it("is symmetric in direction", () => {
    expect(twoProportionTest(0.3, 400, 0.4, 400).z).toBeCloseTo(-twoProportionTest(0.4, 400, 0.3, 400).z, 10);
  });
});

describe("minimumDetectableChange", () => {
  it("gets smaller as the sample grows", () => {
    expect(minimumDetectableChange(0.4, 1000)).toBeLessThan(minimumDetectableChange(0.4, 100));
  });
});

describe("indicatorFor (Tracksuit API thresholds)", () => {
  it("maps 200+ / 100–199 / <100", () => {
    expect(indicatorFor(200)).toBe("RELIABLE");
    expect(indicatorFor(199)).toBe("DIRECTIONAL");
    expect(indicatorFor(100)).toBe("DIRECTIONAL");
    expect(indicatorFor(99)).toBe("INSUFFICIENT");
  });
});
