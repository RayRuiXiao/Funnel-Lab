import { describe, expect, it } from "vitest";
import { BRANDS, LATEST_WAVE, LATEST_YEAR_START as Y } from "../../../lib/domain.ts";
import { twoProportionTest } from "../../../lib/stats.ts";
import type { AverageItem, FunnelItem } from "../api.ts";
import { usableFix } from "../components/ReliabilityMeter.tsx";
import { initialState, lastMonths, whyAsk } from "../state.ts";
import {
  AVERAGE_ID, canPick, comparisonCards, comparisonContext, comparisonFor, comparisonRequest, earlierSpan, emptyPeriods, laterSpan, monthAt,
  comparisonCsvRows, monthsFromLink, pageMeterContext, periodChange, points, spanLabel, unavailable, vsFromLink, whyArgs, type Choice, type Pair,
} from "./Comparison.tsx";

const item = (brand_id: string, percent: number, o: { n?: number; period?: string; change?: FunnelItem["change"]; size?: number } = {}) =>
  ({
    period: o.period ?? "2026-11-01", brand_id, brand_name: brand_id, metric: "PROMPTED_AWARENESS", is_account_brand: brand_id === "tesla",
    value: { percent, weight: 0, base_weight: 0 },
    sample: { size: o.size ?? o.n ?? 3000, indicator: (o.size ?? o.n ?? 3000) >= 200 ? "RELIABLE" : "INSUFFICIENT" },
    precision: { n_eff: o.n ?? 3000, ci: [percent - 0.1, percent + 0.1], moe: 0.1 },
    change: o.change ?? null,
  }) as FunnelItem;
const average = (percent: number, o: { period?: string; change?: FunnelItem["change"] } = {}) =>
  ({
    period: o.period ?? "2026-11-01", metric: "PROMPTED_AWARENESS", competitors: ["byd", "mg"],
    value: { percent, weight: 0, base_weight: 0 }, sample: { size: 3826, indicator: "RELIABLE" },
    precision: { n_eff: 35000, ci: [percent - 0.01, percent + 0.01], moe: 0.01 }, change: o.change ?? null,
  }) as AverageItem;
const ALL = BRANDS.map((b) => b.id);
const choice = (o: Partial<Choice> = {}): Choice => ({ months: 6, vs: "preceding", metric: "CONSIDERATION", filters: [], brands: ALL, ...o });

// Wave 0 is Dec 2024, the survey's first month; Y is Dec 2025, the first of the dashboard's 12 months.
describe("comparison periods (survey: Dec 2024 to Nov 2026)", () => {
  it("names months in the dashboard's style, including ones before the survey started", () => {
    expect(monthAt(0)).toBe("Dec 2024");
    expect(monthAt(Y)).toBe("Dec 2025");
    expect(monthAt(LATEST_WAVE)).toBe("Nov 2026");
    expect(monthAt(-1)).toBe("Nov 2024");
    expect(monthAt(-3)).toBe("Sep 2024");
    expect(monthAt(-12)).toBe("Dec 2023");
    expect(monthAt(-13)).toBe("Nov 2023");
    expect(monthAt(LATEST_WAVE + 1)).toBe("Dec 2026");
  });

  it("compares the latest months with the same number of months just before them", () => {
    expect(laterSpan(6)).toEqual({ start: Y + 6, end: Y + 11 });
    expect(earlierSpan(6, "preceding")).toEqual({ start: Y, end: Y + 5 });
    expect(spanLabel(earlierSpan(6, "preceding"))).toBe("Dec 2025 — May 2026");
    expect(spanLabel(laterSpan(6))).toBe("Jun 2026 — Nov 2026");
    expect(earlierSpan(3, "preceding")).toEqual({ start: Y + 6, end: Y + 8 });
  });

  it("or with the same months a year earlier", () => {
    expect(earlierSpan(3, "last_year")).toEqual({ start: Y - 3, end: Y - 1 });
    expect(spanLabel(earlierSpan(3, "last_year"))).toBe("Sep 2025 — Nov 2025");
    expect(earlierSpan(12, "last_year")).toEqual(earlierSpan(12, "preceding"));
  });

  it("offers every comparison, as the survey has the year before the dashboard's", () => {
    for (const months of [3, 6, 12]) for (const vs of ["preceding", "last_year"] as const) expect(unavailable(months, vs)).toBeNull();
    expect([3, 6, 12].map((m) => canPick(m))).toEqual([true, true, true]);
    expect(comparisonFor(6, "last_year")).toBe("last_year");
    expect(comparisonFor(12, "preceding")).toBe("preceding");
  });

  it("offers only comparisons the survey has every month for, naming the months it would need", () => {
    const end = Y - 1; // Nov 2025: the survey's first year alone
    expect(unavailable(3, "preceding", end)).toBeNull();
    expect(unavailable(6, "preceding", end)).toBeNull();
    expect(unavailable(12, "preceding", end)).toBe("Needs Dec 2023 — Nov 2024; the survey started Dec 2024");
    expect(unavailable(3, "last_year", end)).toBe("Needs Sep 2024 — Nov 2024; the survey started Dec 2024");
    expect(unavailable(6, "last_year", end)).toBe("Needs Jun 2024 — Nov 2024; the survey started Dec 2024");
    expect(unavailable(12, "last_year", end)).toBe("Needs Dec 2023 — Nov 2024; the survey started Dec 2024");
    expect(canPick(12, end)).toBe(false);
    expect(comparisonFor(12, "preceding", end)).toBeNull();
    expect(comparisonFor(6, "preceding", end)).toBe("preceding");
    expect(comparisonFor(6, "last_year", end)).toBe("preceding");
  });

  it("opens an Ask AI link's period (?months=6) when the page can compare it", () => {
    expect(monthsFromLink("6")).toBe(6);
    expect(monthsFromLink("3")).toBe(3);
    expect(monthsFromLink("12")).toBe(12);
    expect([monthsFromLink("5"), monthsFromLink("6mo"), monthsFromLink(null)]).toEqual([null, null, null]);
  });

  it("opens a share link's comparison (?vs=last_year) only when it works for those months", () => {
    // The survey has two years, so the same months a year earlier are in it for every period the page offers.
    expect(vsFromLink("last_year", 3)).toBe("last_year");
    expect(vsFromLink("last_year", 12)).toBe("last_year");
    expect(vsFromLink("preceding", 6)).toBe("preceding");
    expect([vsFromLink(null, 3), vsFromLink("lastyear", 3)]).toEqual(["preceding", "preceding"]);
  });
});

describe("Share's CSV", () => {
  it("has a row per card: each period's value, the change and whether it's real", () => {
    const choice: Choice = { months: 6, vs: "preceding", metric: "CONSIDERATION", filters: ["Region:Auckland"], brands: ["tesla", "byd"] };
    const cards = comparisonCards(
      [item("tesla", 0.5, { period: "2026-05-01" }), item("byd", 0.3, { period: "2026-05-01" })],
      [item("tesla", 0.45), item("byd", 0.3)],
      ["tesla", "byd"],
    );
    const rows = comparisonCsvRows(cards, choice, "Auckland");
    expect(rows[0]).toEqual(["Brand", "Metric", "Earlier period", "Earlier (%)", "Later period", "Later (%)", "Change (points)", "Real change", "Compared with", "Demographics"]);
    expect(rows.slice(1).map((r) => r[0])).toEqual(["BYD", "Tesla"]);
    expect(rows[2]).toEqual(["Tesla", "Consideration", "Dec 2025 — May 2026", "50.0", "Jun 2026 — Nov 2026", "45.0", "-5.0", rows[2][7], "Preceding period", "Auckland"]);
    expect(["Yes", "No"]).toContain(rows[2][7]);
  });
});

describe("what a choice asks the API", () => {
  it("asks for each period's funnel at the period's length, ending with each period's last month", () => {
    const req = comparisonRequest(choice({ filters: ["Gender:Female"] }))!;
    const base = { smoothing: "6mo", filters: ["Gender:Female"], metrics: ["CONSIDERATION"], minimum_indicator: "INSUFFICIENT" };
    expect(req.funnel).toEqual([
      { start_period: "2026-05-01", end_period: "2026-05-01", ...base },
      { start_period: "2026-11-01", end_period: "2026-11-01", ...base },
    ]);
    expect([req.earlier, req.later]).toEqual([{ start: Y, end: Y + 5 }, { start: Y + 6, end: Y + 11 }]);
    const three = comparisonRequest(choice({ months: 3 }))!;
    expect(three.funnel.map((p) => [p.end_period, p.smoothing])).toEqual([["2026-08-01", "3mo"], ["2026-11-01", "3mo"]]);
    expect(comparisonRequest(choice({ vs: "last_year" }))!.funnel.map((p) => p.end_period)).toEqual(["2025-11-01", "2026-11-01"]);
    expect(comparisonRequest(choice({ months: 12 }))!.funnel.map((p) => [p.end_period, p.smoothing])).toEqual([["2025-11-01", "12mo"], ["2026-11-01", "12mo"]]);
  });

  it("asks for the average of the competitors shown (never your brand), when there are two or more", () => {
    const req = comparisonRequest(choice({ brands: ["tesla", "mg", "byd"] }))!;
    expect(req.average!.map((p) => [p.end_period, p.brand_ids])).toEqual([["2026-05-01", ["byd", "mg"]], ["2026-11-01", ["byd", "mg"]]]);
    expect(comparisonRequest(choice({ brands: ["tesla", "byd"] }))!.average).toBeNull();
  });

  it("asks nothing for a comparison the survey can't make", () => {
    expect(comparisonRequest(choice({ months: 12 }), Y - 1)).toBeNull();
    expect(comparisonRequest(choice({ vs: "last_year" }), Y - 1)).toBeNull();
  });
});

describe("what the page tells Ask AI", () => {
  it("describes its two periods, not the dashboard's Date range, for typed questions", () => {
    const ctx = comparisonContext(choice({ filters: ["Region:Otago"] }))!;
    expect(ctx).toMatchObject({ from: Y + 5, end: Y + 11, months: 6 });
    expect(ctx.note).toContain("Comparison page, CONSIDERATION");
    expect(ctx.note).toContain("2026-06-01 to 2026-11-01 (end_period 2026-11-01, smoothing 6mo) against the preceding 6 months, 2025-12-01 to 2026-05-01 (from_period 2026-05-01)");
    expect(ctx.note).toContain('filters ["Region:Otago"]');
    expect(comparisonContext(choice({ months: 12 }))).toMatchObject({ from: Y - 1, end: LATEST_WAVE, months: 12 });
    expect(comparisonContext(choice({ months: 12 }), Y - 1)).toBeNull();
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

  it("shows the change in whole points, rounded like everywhere else (so it matches the diagnosis)", () => {
    expect(points({ diff: -0.028, is_significant: true })).toBe(3); // 10.4% → 7.6% reads 10% → 8%, but it's a 3-point fall
    expect(points({ diff: 0.012, is_significant: false })).toBe(1);
    expect(points({ diff: 0.004, is_significant: false })).toBe(0); // shown as "–"
  });
});

describe("Why? on a card", () => {
  const pair = (o: Partial<Pair> = {}): Pair => ({
    id: "jaecoo", name: "Jaecoo", average: false, before: { percent: 0.104 }, after: { percent: 0.076 }, change: { diff: -0.028, is_significant: true }, ...o,
  });

  it("asks about exactly the comparison the data was loaded for, with the exact change", () => {
    const args = whyArgs(pair(), choice({ months: 3, filters: ["Region:Otago"] }))!;
    expect(args).toEqual({
      brand_id: "jaecoo", metric: "CONSIDERATION", diff: -0.028, fromWave: Y + 8, endWave: Y + 11, smoothing: 3, filters: ["Region:Otago"], ranges: true,
    });
    const { question, call } = whyAsk(args);
    expect(question).toMatch(/^Why did Jaecoo's consideration fall 3 points from June–August to September–November 2026 among people in Otago\?/);
    expect(call.input).toMatchObject({ from_period: "2026-08-01", end_period: "2026-11-01", smoothing: "3mo", filters: ["Region:Otago"] });
    expect(whyArgs(pair(), choice())).toMatchObject({ fromWave: Y + 5, endWave: Y + 11, smoothing: 6 });
  });

  it("has nothing to ask for a change that could be noise, or for the competitor average", () => {
    expect(whyArgs(pair({ change: { diff: -0.028, is_significant: false } }), choice())).toBeNull();
    expect(whyArgs(pair({ id: AVERAGE_ID, average: true }), choice())).toBeNull();
  });
});

describe("comparison cards", () => {
  const before = ["tesla", "toyota", "byd", "mg", "audi"].map((id, i) => item(id, 0.5 + i / 20, { period: "2026-05-01" }));
  const after = ["tesla", "toyota", "byd", "mg", "audi"].map((id, i) => item(id, 0.52 + i / 20, { size: id === "mg" ? 150 : undefined }));
  const avg = { before: average(0.6, { period: "2026-05-01" }), after: average(0.62, { change: { vs_period: "2026-05-01", diff: 0.02, p_value: 0.001, is_significant: true } }) };

  it("puts Competitor Average first, then the brands in the Brands filter from A to Z (your brand isn't moved first)", () => {
    const cards = comparisonCards(before, after, ["tesla", "toyota", "byd", "mg", "audi"], avg);
    expect(cards.map((c) => c.name)).toEqual(["Competitor Average", "Audi", "BYD", "MG", "Tesla", "Toyota"]);
  });

  it("takes the competitor average and its change from the API (tested on respondent rows)", () => {
    const [a] = comparisonCards(before, after, ALL, avg);
    expect(a).toMatchObject({ id: AVERAGE_ID, average: true, before: { percent: 0.6 }, after: { percent: 0.62 }, change: { diff: 0.02, is_significant: true } });
    expect(comparisonCards(before, after, ["tesla", "byd"], null).map((c) => c.id)).toEqual(["byd", "tesla"]);
  });

  it("only shows the brands in the Brands filter", () => {
    expect(comparisonCards(before, after, ["tesla", "byd", "mg"], avg).map((c) => c.id)).toEqual([AVERAGE_ID, "byd", "mg", "tesla"]);
  });

  it("gives a value on under 200 people its likely range, and leaves a missing period empty", () => {
    const cards = comparisonCards(before.filter((i) => i.brand_id !== "audi"), after, ["tesla", "mg", "audi"], null);
    const mg = cards.find((c) => c.id === "mg")!;
    expect(mg.after!.range!.people).toBe(150);
    expect(mg.after!.range!.ci[0]).toBeCloseTo(0.57);
    expect(mg.before!.range).toBeUndefined();
    const audi = cards.find((c) => c.id === "audi")!;
    expect(audi.before).toBeNull();
    expect(audi.change).toBeNull();
  });

  it("knows when no one in the group answered in a period, so there's nothing to compare", () => {
    expect(emptyPeriods(before, after)).toEqual([false, false]);
    expect(emptyPeriods([], after)).toEqual([true, false]);
    expect(emptyPeriods(before.map((i) => ({ ...i, sample: { size: 0, indicator: "INSUFFICIENT" } })), [])).toEqual([true, true]);
    const [card] = comparisonCards([item("byd", 1, { size: 0, period: "2026-05-01" })], [item("byd", 1, { size: 1 })], ["byd"], null);
    expect(card.before).toBeNull();
    expect(card.change).toBeNull();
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
    ctx.set({ range: lastMonths(12) }); // a full year, against the year before
    ctx.set({ filters: { Region: ["Otago"] } });
    expect(picked).toEqual([6, 12]);
    expect(patches).toEqual([{ filters: { Region: ["Otago"] } }]);
  });
});
