import { describe, expect, it } from "vitest";
import { twoProportionTest } from "../../../lib/stats.ts";
import type { FunnelItem } from "../api.ts";
import { usableFix } from "../components/ReliabilityMeter.tsx";
import { initialState, lastMonths } from "../state.ts";
import {
  AVERAGE_ID, canPick, comparisonCards, comparisonFor, competitorAverage, earlierSpan, laterSpan, monthAt, pageMeterContext, periodChange,
  shownPoints, spanLabel, unavailable,
} from "./Comparison.tsx";

const item = (brand_id: string, percent: number, o: { n?: number; period?: string; change?: FunnelItem["change"]; size?: number } = {}) =>
  ({
    period: o.period ?? "2026-11-01", brand_id, brand_name: brand_id, metric: "PROMPTED_AWARENESS", is_account_brand: brand_id === "tesla",
    value: { percent, weight: 0, base_weight: 0 },
    sample: { size: o.size ?? o.n ?? 3000, indicator: (o.size ?? o.n ?? 3000) >= 200 ? "RELIABLE" : "INSUFFICIENT" },
    precision: { n_eff: o.n ?? 3000, ci: [percent - 0.1, percent + 0.1], moe: 0.1 },
    change: o.change ?? null,
  }) as FunnelItem;

describe("comparison periods (survey: Dec 2025 to Nov 2026)", () => {
  it("names months in the dashboard's style, including ones before the survey started", () => {
    expect(monthAt(0)).toBe("Dec 2025");
    expect(monthAt(11)).toBe("Nov 2026");
    expect(monthAt(-1)).toBe("Nov 2025");
    expect(monthAt(-3)).toBe("Sep 2025");
    expect(monthAt(-12)).toBe("Dec 2024");
    expect(monthAt(-13)).toBe("Nov 2024");
    expect(monthAt(12)).toBe("Dec 2026");
  });

  it("compares the latest months with the same number of months just before them", () => {
    expect(laterSpan(6)).toEqual({ start: 6, end: 11 });
    expect(earlierSpan(6, "preceding")).toEqual({ start: 0, end: 5 });
    expect(spanLabel(earlierSpan(6, "preceding"))).toBe("Dec 2025 — May 2026");
    expect(spanLabel(laterSpan(6))).toBe("Jun 2026 — Nov 2026");
    expect(earlierSpan(3, "preceding")).toEqual({ start: 6, end: 8 });
  });

  it("or with the same months a year earlier", () => {
    expect(earlierSpan(3, "last_year")).toEqual({ start: -3, end: -1 });
    expect(earlierSpan(12, "last_year")).toEqual(earlierSpan(12, "preceding"));
  });

  it("offers only comparisons the survey has every month for, and says which month is missing", () => {
    expect(unavailable(3, "preceding")).toBeNull();
    expect(unavailable(6, "preceding")).toBeNull();
    expect(unavailable(12, "preceding")).toBe("Needs survey data from Dec 2024");
    expect(unavailable(3, "last_year")).toBe("Needs survey data from Sep 2025");
    expect(unavailable(6, "last_year")).toBe("Needs survey data from Jun 2025");
    expect(unavailable(12, "last_year")).toBe("Needs survey data from Dec 2024");
  });

  it("can't pick Last 12 months; picking a period keeps the comparison when it can, else switches to one that works", () => {
    expect(canPick(3)).toBe(true);
    expect(canPick(6)).toBe(true);
    expect(canPick(12)).toBe(false);
    expect(comparisonFor(12, "preceding")).toBeNull();
    expect(comparisonFor(6, "preceding")).toBe("preceding");
    expect(comparisonFor(6, "last_year")).toBe("preceding");
  });

  it("opens up once there's more data (two years of waves)", () => {
    expect(unavailable(12, "preceding", 23)).toBeNull();
    expect(unavailable(6, "last_year", 23)).toBeNull();
    expect(comparisonFor(6, "last_year", 23)).toBe("last_year");
    expect(canPick(12, 23)).toBe(true);
  });
});

describe("the reliability meter on this page", () => {
  const fix = (months: number) => ({ kind: "extend_period", title: "", detail: "", cost: "free", result: null, apply: { smoothing: months } }) as const;
  const periods = { months: [3, 6], title: (m: number) => `Compare the last ${m} months` };

  it("reads the page's later period as a date range, not the dashboard's", () => {
    const state = { ...initialState("cv"), range: { from: 2, to: 4 } };
    const ctx = pageMeterContext({ state, set: () => {} }, 6, () => {});
    expect(ctx.kind).toBe("range");
    expect(ctx.state.range).toEqual(lastMonths(6));
    expect(ctx.state.filters).toBe(state.filters);
  });

  it("offers only longer periods the page can compare: no 12-month fix while the survey has one year", () => {
    expect(usableFix(fix(6), periods)).toBe(true);
    expect(usableFix(fix(12), periods)).toBe(false);
    expect(usableFix({ ...fix(12), kind: "remove_filter", apply: { filters: [] } } as never, periods)).toBe(true);
    expect(usableFix(fix(12))).toBe(true); // other pages: every fix, as before
  });

  it("sets the page's period from the longer-period fix and passes filter fixes to the dashboard, never its Date range", () => {
    const picked: number[] = [];
    const patches: object[] = [];
    const ctx = pageMeterContext({ state: initialState("cv"), set: (p) => patches.push(p) }, 3, (m) => picked.push(m));
    ctx.set({ range: lastMonths(6) });
    ctx.set({ range: lastMonths(12) }); // can't be compared yet: ignored
    ctx.set({ filters: { Region: ["Otago"] } });
    expect(picked).toEqual([6]);
    expect(patches).toEqual([{ filters: { Region: ["Otago"] } }]);
  });
});

describe("the change between the periods", () => {
  it("uses the API's change when it's against this earlier period", () => {
    const before = item("byd", 0.71, { period: "2026-05-01" });
    const after = item("byd", 0.75, { change: { vs_period: "2026-05-01", diff: 0.041, p_value: 0.001, is_significant: true } });
    expect(periodChange(before, after)).toEqual({ diff: 0.041, is_significant: true });
  });

  it("tests the two periods itself when the API's change is against another period", () => {
    const before = item("byd", 0.71, { period: "2025-11-01" });
    const after = item("byd", 0.75, { change: { vs_period: "2026-05-01", diff: 0.01, p_value: 0.5, is_significant: false } });
    const t = twoProportionTest(0.71, 3000, 0.75, 3000);
    expect(periodChange(before, after)).toEqual({ diff: t.diff, is_significant: t.significant });
    expect(t.significant).toBe(true);
  });

  it("shows the difference between the whole numbers on the bars", () => {
    expect(shownPoints(0.804, 0.816)).toBe(2); // "80%" → "82%" is up 2, though the exact change is 1.2
    expect(shownPoints(0.853, 0.834)).toBe(-2);
    expect(shownPoints(0.902, 0.898)).toBe(0); // "90%" both: shown as "–"
  });
});

describe("competitor average", () => {
  const pair = (id: string, before: number, after: number, n = 3000) => ({ id, before: item(id, before, { n, period: "2026-05-01" }), after: item(id, after, { n }) });

  it("is the mean of the competitors shown, leaving out your brand", () => {
    const avg = competitorAverage([pair("tesla", 0.9, 0.5), pair("byd", 0.2, 0.3), pair("mg", 0.4, 0.5)], "tesla")!;
    expect(avg.id).toBe(AVERAGE_ID);
    expect(avg.before!.percent).toBeCloseTo(0.3);
    expect(avg.after!.percent).toBeCloseTo(0.4);
    expect(avg.change!.diff).toBeCloseTo(0.1);
    expect(avg.before!.range).toBeUndefined(); // an average of brands, not a sample of people
  });

  it("needs at least two competitors", () => {
    expect(competitorAverage([pair("tesla", 0.9, 0.8), pair("byd", 0.2, 0.3)], "tesla")).toBeNull();
  });

  it("calls a change real only if it would be however closely the brands move together", () => {
    const rivals = (d: number) => ["byd", "mg", "kia", "audi"].map((id) => pair(id, 0.5, 0.5 + d));
    // 1.5 points down across four brands: real if the brands were independent samples, but not in the
    // worst case (the same people answer for every brand), so it isn't called real.
    const small = competitorAverage(rivals(-0.015), "tesla")!;
    const independentSe = Math.sqrt((4 * 2 * (0.25 / 3000)) / 16);
    expect(Math.abs(small.change!.diff) / independentSe).toBeGreaterThan(1.96);
    expect(small.change!.is_significant).toBe(false);
    // 4 points down across them all is real either way.
    expect(competitorAverage(rivals(-0.04), "tesla")!.change!.is_significant).toBe(true);
    // As is a 4-point fall for one brand on its own (same test as a single brand).
    expect(twoProportionTest(0.5, 3000, 0.46, 3000).significant).toBe(true);
  });
});

describe("comparison cards", () => {
  const before = ["tesla", "toyota", "byd", "mg", "audi"].map((id, i) => item(id, 0.5 + i / 20, { period: "2026-05-01" }));
  const after = ["tesla", "toyota", "byd", "mg", "audi"].map((id, i) => item(id, 0.52 + i / 20, { size: id === "mg" ? 150 : undefined }));

  it("puts Competitor Average first, then the brands in the Brands filter from A to Z (your brand isn't moved first)", () => {
    const cards = comparisonCards(before, after, ["tesla", "toyota", "byd", "mg", "audi"], "tesla");
    expect(cards.map((c) => c.name)).toEqual(["Competitor Average", "Audi", "BYD", "MG", "Tesla", "Toyota"]);
  });

  it("only shows the brands in the Brands filter, and averages just the competitors among them", () => {
    const cards = comparisonCards(before, after, ["tesla", "byd", "mg"], "tesla");
    expect(cards.map((c) => c.id)).toEqual([AVERAGE_ID, "byd", "mg", "tesla"]);
    expect(cards[0].after!.percent).toBeCloseTo((0.52 + 0.1 + 0.52 + 0.15) / 2);
  });

  it("has no Competitor Average with fewer than two competitors", () => {
    expect(comparisonCards(before, after, ["tesla", "byd"], "tesla").map((c) => c.id)).toEqual(["byd", "tesla"]);
  });

  it("gives a value on under 200 people its likely range, and leaves a missing period empty", () => {
    const cards = comparisonCards(before.filter((i) => i.brand_id !== "audi"), after, ["tesla", "mg", "audi"], "tesla");
    const mg = cards.find((c) => c.id === "mg")!;
    expect(mg.after!.range!.people).toBe(150);
    expect(mg.after!.range!.ci[0]).toBeCloseTo(0.57);
    expect(mg.after!.range!.ci[1]).toBeCloseTo(0.77);
    expect(mg.before!.range).toBeUndefined();
    const audi = cards.find((c) => c.id === "audi")!;
    expect(audi.before).toBeNull();
    expect(audi.change).toBeNull();
  });
});
