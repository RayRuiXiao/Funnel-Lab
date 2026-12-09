import { describe, expect, it } from "vitest";
import { LATEST_WAVE, LATEST_YEAR_START as Y, WAVES } from "../../lib/domain.ts";
import {
  activePeriod, comparisonOf, dashboardContext, earlierRange, initialState, lastMonths, monthsBehind, monthsText, parseMonths, periodKind,
  periodOf, periodPatch, pickMonth, presetOf, rangeMonths, shownRange, toFilterStrings, trendWaves, viewStateFor, whyAsk, type ViewState,
} from "./state.ts";

// Wave 0 is Dec 2024, the survey's first month; Y is Dec 2025, the first of the dashboard's 12 months.
const s0 = initialState("cv");

describe("view state helpers", () => {
  it("serialises filters in the API's Dimension:Value format", () => {
    expect(toFilterStrings({ Age: ["18 to 24 years", "25 to 34 years"], Gender: ["Female"] })).toEqual([
      "Age:18 to 24 years", "Age:25 to 34 years", "Gender:Female",
    ]);
  });
  it("maps a period to first-of-month start/end periods", () => {
    expect(periodOf({ end: 11, months: 3 })).toEqual({ start_period: WAVES[9], end_period: WAVES[11] });
  });
  it("clamps the period at the first wave", () => {
    expect(periodOf({ end: 1, months: 6 }).start_period).toBe(WAVES[0]);
  });
});

describe("periods", () => {
  it("starts snapshot pages on the last 3 months and the Timeline on a full year of 3-month averages", () => {
    expect(s0.range).toEqual({ from: LATEST_WAVE - 2, to: LATEST_WAVE });
    expect(s0.trend).toEqual({ months: 12, to: LATEST_WAVE, rolling: 3 });
    expect(trendWaves(s0.trend)).toEqual(WAVES.map((_, i) => i).slice(Y)); // Dec 2025 – Nov 2026
  });
  it("takes the last N months, fewer when the survey hasn't run that long", () => {
    expect(lastMonths(6)).toEqual({ from: Y + 6, to: Y + 11 });
    expect(lastMonths(12, 7)).toEqual({ from: 0, to: 7 });
    expect(rangeMonths({ from: 3, to: 7 })).toBe(5);
  });
  it("never starts the Timeline before the survey's first month", () => {
    expect(trendWaves({ months: 6, to: 11, rolling: 3 })).toEqual([6, 7, 8, 9, 10, 11]);
    expect(trendWaves({ months: 12, to: 8, rolling: 3 })).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it("counts the months of data behind a point: only those since the survey began", () => {
    expect([0, 1, 2, 11].map((w) => monthsBehind(w, 3))).toEqual([1, 2, 3, 3]);
    expect(monthsBehind(4, 12)).toBe(5);
  });
  it("knows which pages show a trend", () => {
    expect(periodKind("funnel/timeline")).toBe("trend");
    expect(["funnel/overview", "conversion", "statements", "category/profile"].map(periodKind)).toEqual(["range", "range", "range", "range"]);
  });
  it("gives each page its own period: a date range's months, or the Timeline's rolling window at its last point", () => {
    const s: ViewState = { ...s0, range: { from: 3, to: 8 }, trend: { months: 6, to: 10, rolling: 1 } };
    expect(activePeriod(s, "range")).toEqual({ end: 8, months: 6 });
    expect(activePeriod(s, "trend")).toEqual({ end: 10, months: 1 });
  });
  it("never turns a 6-month date range into a 6-month rolling average, or the reverse", () => {
    const sixMonths = { ...s0, ...periodPatch(s0, "range", undefined, 6) };
    expect(sixMonths.range).toEqual({ from: Y + 6, to: Y + 11 });
    expect(sixMonths.trend).toEqual(s0.trend); // switching to the Timeline: still 3-month averages
    const sixAvg = { ...s0, ...periodPatch(s0, "trend", undefined, 6) };
    expect(sixAvg.trend).toEqual({ months: 12, to: LATEST_WAVE, rolling: 6 });
    expect(sixAvg.range).toEqual(s0.range); // switching back: still the last 3 months
  });
  it("moves a period's end month on the page that shows it", () => {
    expect(periodPatch(s0, "range", 7)).toEqual({ range: { from: 5, to: 7 } });
    expect(periodPatch(s0, "trend", 7)).toEqual({ trend: { months: 12, to: 7, rolling: 3 } });
  });
  it("reads an API smoothing as months", () => {
    expect(["1mo", "5mo", "12mo", "1y", "13mo", "0mo", "3", undefined].map(parseMonths)).toEqual([1, 5, 12, 12, undefined, undefined, undefined, undefined]);
  });
});

describe("what a page compares", () => {
  it("compares a date range with the same months just before, when the survey has them", () => {
    expect(earlierRange({ from: 9, to: 11 })).toEqual({ from: 6, to: 8 });
    expect(earlierRange({ from: 6, to: 11 })).toEqual({ from: 0, to: 5 });
    expect(earlierRange({ from: 0, to: 11 })).toBeNull(); // the survey's first 12 months
    expect(earlierRange({ from: 3, to: 7 })).toBeNull(); // 5 months, only 3 before
    expect(earlierRange(lastMonths(12))).toEqual({ from: 0, to: Y - 1 }); // Last 12 months, against the year before
    expect([1, 3].map(monthsText)).toEqual(["month", "3 months"]);
  });
  it("gives the comparison Why? and Ask AI send: the range before, or the Timeline's first and last points", () => {
    expect(comparisonOf(s0, "range")).toEqual({ from: LATEST_WAVE - 3, end: LATEST_WAVE, months: 3 });
    expect(comparisonOf({ ...s0, range: lastMonths(12) }, "range")).toEqual({ from: Y - 1, end: LATEST_WAVE, months: 12 });
    expect(comparisonOf({ ...s0, range: lastMonths(12, Y - 1) }, "range")).toBeNull(); // nothing before Dec 2024
    expect(comparisonOf(s0, "trend")).toEqual({ from: Y, end: LATEST_WAVE, months: 3 });
    expect(comparisonOf({ ...s0, trend: { months: 6, to: 11, rolling: 6 } }, "trend")).toBeNull(); // every pair shares months
    expect(comparisonOf({ ...s0, trend: { months: 12, to: 11, rolling: 12 } }, "trend")).toBeNull();
  });
});

describe("the Date range menu", () => {
  it("knows which preset a range is, if any", () => {
    expect([lastMonths(3), lastMonths(6), lastMonths(12), { from: 3, to: 7 }, lastMonths(3, 10)].map(presetOf)).toEqual([3, 6, 12, null, null]);
  });
  it("picks a custom range in two clicks, either way round", () => {
    expect(pickMonth(null, 5)).toEqual({ anchor: 5 });
    expect(pickMonth(5, 8)).toEqual({ range: { from: 5, to: 8 } });
    expect(pickMonth(8, 5)).toEqual({ range: { from: 5, to: 8 } });
    expect(pickMonth(4, 4)).toEqual({ range: { from: 4, to: 4 } });
  });
  it("highlights the chosen range, or the one being picked up to the hovered month", () => {
    const chosen = { from: 9, to: 11 };
    expect(shownRange(chosen, null, 3)).toEqual(chosen);
    expect(shownRange(chosen, 6, null)).toEqual({ from: 6, to: 6 });
    expect(shownRange(chosen, 6, 2)).toEqual({ from: 2, to: 6 });
  });
});

describe("Open … buttons from Ask AI", () => {
  it("open a snapshot page on the answer's months as a date range", () => {
    const s = viewStateFor("cv", { page: "funnel/overview", filters: ["Gender:Female"], end_period: "2026-10-01", smoothing: "5mo" });
    expect(s.range).toEqual({ from: Y + 6, to: Y + 10 }); // Jun – Oct 2026
    expect(s.trend).toEqual(s0.trend);
    expect(s.filters).toEqual({ Gender: ["Female"] });
  });
  it("open the Timeline on a full year ending the answer's month, with its rolling average", () => {
    const s = viewStateFor("cv", { page: "funnel/timeline", filters: [], end_period: "2026-07-01", smoothing: "6mo" });
    expect(s.trend).toEqual({ months: 12, to: Y + 7, rolling: 6 });
    expect(s.range).toEqual(s0.range);
  });
  it("fall back to the defaults when the answer used them", () => {
    const s = viewStateFor("cv", { page: "statements", filters: [] });
    expect(s).toEqual(s0);
  });
});

describe("dashboard context for typed questions", () => {
  it("describes a date range, with the API's end_period and smoothing, and what it's compared with", () => {
    expect(dashboardContext({ ...s0, range: { from: Y + 6, to: Y + 11 }, filters: { Region: ["Auckland"] } }, "range")).toBe(
      "(Dashboard context: date range 2026-06-01 to 2026-11-01, one figure over those months (end_period 2026-11-01, smoothing 6mo); " +
        'changes compare with 2025-12-01 to 2026-05-01, filters ["Region:Auckland"].)',
    );
    expect(dashboardContext({ ...s0, range: lastMonths(12) }, "range")).toMatch(/smoothing 12mo\); changes compare with 2024-12-01 to 2025-11-01, filters none\.\)$/);
  });
  it("says when a date range has no earlier months to compare with", () => {
    expect(dashboardContext({ ...s0, range: lastMonths(12, Y - 1) }, "range")).toBe(
      "(Dashboard context: date range 2024-12-01 to 2025-11-01, one figure over those months (end_period 2025-11-01, smoothing 12mo); " +
        "the survey starts 2024-12-01, with no earlier data, so there's no earlier 12 months to compare with, filters none.)",
    );
  });
  it("describes the Timeline's span and rolling average, and its first points' shorter averages", () => {
    expect(dashboardContext(s0, "trend")).toBe(
      "(Dashboard context: timeline 2025-12-01 to 2026-11-01, each month a 3mo rolling average (smoothing 3mo), filters none.)",
    );
    expect(dashboardContext({ ...s0, trend: { months: 12, to: Y - 1, rolling: 3 } }, "trend")).toBe(
      "(Dashboard context: timeline 2024-12-01 to 2025-11-01, each month a 3mo rolling average (smoothing 3mo); " +
        "the survey starts 2024-12-01, with no earlier data, so the points 2024-12-01 to 2025-01-01 average fewer than 3 months, filters none.)",
    );
    expect(dashboardContext({ ...s0, trend: { months: 6, to: LATEST_WAVE, rolling: 3 } }, "trend")).toBe(
      "(Dashboard context: timeline 2026-06-01 to 2026-11-01, each month a 3mo rolling average (smoothing 3mo), filters none.)",
    );
    expect(dashboardContext({ ...s0, trend: { months: 12, to: 11, rolling: 12 } }, "trend")).toMatch(
      /average fewer than 12 months; every two points share months, so no change between them can be significant, filters none\.\)$/,
    );
  });
});

describe("Why? questions", () => {
  const base = { metric: "CONSIDERATION" as const, fromWave: WAVES.indexOf("2026-02-01"), endWave: WAVES.indexOf("2026-11-01"), smoothing: 3, filters: [] as string[] };
  it("asks about your own brand's change directly, naming the months", () => {
    const { question, call } = whyAsk({ ...base, brand_id: "tesla", diff: -0.07 });
    expect(question).toBe("Why did Tesla's consideration fall 7 points between February and November 2026? What are the likely causes, and what should we do?");
    expect(call).toEqual({
      name: "diagnose_change",
      input: { brand_id: "tesla", metric: "CONSIDERATION", filters: [], from_period: "2026-02-01", end_period: "2026-11-01", smoothing: "3mo" },
    });
  });
  it("asks about a competitor's change from your side", () => {
    expect(whyAsk({ ...base, brand_id: "byd", diff: 0.06 }).question).toBe(
      "Why did BYD's consideration rise 6 points between February and November 2026? What does it mean for Tesla, and what should we do?",
    );
  });
  it("names the group, the rolling window and a year end, and passes them on", () => {
    const { question, call } = whyAsk({
      ...base, brand_id: "honda", metric: "INVESTIGATION", diff: 0.11, fromWave: WAVES.indexOf("2025-12-01"), endWave: WAVES.indexOf("2026-07-01"), smoothing: 6,
      filters: ["Age:18 to 24 years", "Age:25 to 34 years"],
    });
    expect(question).toBe(
      "Why did Honda's investigation rise 11 points between December 2025 and July 2026 (6-month averages) among 18–34-year-olds? What does it mean for Tesla, and what should we do?",
    );
    expect(call.input).toMatchObject({ filters: ["Age:18 to 24 years", "Age:25 to 34 years"], from_period: "2025-12-01", end_period: "2026-07-01", smoothing: "6mo" });
  });
  it("says when the first month has fewer months of data than the rolling average", () => {
    expect(whyAsk({ ...base, brand_id: "byd", diff: 0.06, fromWave: 0 }).question).toMatch(
      /^Why did BYD's consideration rise 6 points between December 2024 \(one month of data\) and November 2026\?/,
    );
    expect(whyAsk({ ...base, brand_id: "byd", diff: 0.06, fromWave: 1 }).question).toMatch(/between January 2025 \(two months of data\) and November 2026\?/);
    expect(whyAsk({ ...base, brand_id: "byd", diff: 0.06, fromWave: 0, smoothing: 1 }).question).toMatch(/between December 2024 and November 2026 \(no rolling average\)\?/);
    expect(whyAsk({ ...base, brand_id: "byd", diff: 0.06, fromWave: Y }).question).toMatch(/between December 2025 and November 2026\?/); // a full average now
  });
  it("names two date ranges on snapshot pages, not a rolling average", () => {
    const q = (fromWave: number, smoothing: number) => whyAsk({ ...base, brand_id: "tesla", diff: -0.05, fromWave, smoothing, ranges: true });
    expect(q(Y + 8, 3).question).toMatch(/^Why did Tesla's consideration fall 5 points from June–August to September–November 2026\?/);
    expect(q(Y + 5, 6).question).toMatch(/fall 5 points from December 2025–May 2026 to June–November 2026\?/);
    expect(q(Y + 10, 1).question).toMatch(/fall 5 points from October to November 2026\?/);
    expect(q(Y + 8, 3).call.input).toMatchObject({ from_period: "2026-08-01", end_period: "2026-11-01", smoothing: "3mo" });
  });
});
