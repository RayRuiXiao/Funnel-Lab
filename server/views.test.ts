import { describe, expect, it } from "vitest";
import { comparisonMonths, monthsOf, viewsFor } from "./views.ts";

describe("dashboard buttons for a chat answer", () => {
  it("maps the tools an answer used to the matching page, metric and filters", () => {
    const views = viewsFor([
      { name: "diagnose_change", input: { metric: "CONSIDERATION", filters: ["Age:18 to 24 years", "Region:Auckland"] }, ok: true },
      { name: "get_statements", input: { metric: "PROMPTED_AWARENESS" }, ok: true },
      { name: "search_web", input: { query: "x" }, ok: true },
    ]);
    expect(views).toEqual([
      { page: "funnel/timeline", metric: "CONSIDERATION", filters: ["Age:18 to 24 years", "Region:Auckland"], brand: undefined, label: "Open Timeline · Consideration · 18 to 24 years, Auckland" },
      // A diagnosis of the latest 3 months against the 3 before (the default) is also a Comparison view.
      { page: "funnel/comparison", metric: "CONSIDERATION", filters: ["Age:18 to 24 years", "Region:Auckland"], brand: undefined, months: 3, label: "Open Comparison · Consideration · 18 to 24 years, Auckland · Last 3 months" },
      { page: "statements", metric: "PROMPTED_AWARENESS", filters: [], label: "Open Statements · Awareness" },
    ]);
  });

  it("skips failed calls, removes duplicates and keeps at most three", () => {
    const calls = [
      { name: "get_trend", input: { metric: "USAGE" }, ok: false },
      { name: "get_trend", input: { metric: "USAGE" }, ok: true },
      { name: "get_trend", input: { metric: "USAGE" }, ok: true },
      { name: "get_funnel", input: {}, ok: true },
      { name: "get_trend", input: { metric: "PREFERENCE" }, ok: true },
      { name: "get_trend", input: { metric: "CONSIDERATION" }, ok: true },
    ];
    expect(viewsFor(calls).map((v) => v.label)).toEqual(["Open Timeline · Usage", "Open Funnel", "Open Timeline · Preference"]);
  });

  it("ignores unknown metrics and brands from the model", () => {
    const [v] = viewsFor([{ name: "get_trend", input: { metric: "NOPE", brand_id: "nope", filters: [1, "Gender:Female"] }, ok: true }]);
    expect(v).toMatchObject({ metric: "CONSIDERATION", brand: undefined, filters: ["Gender:Female"] });
  });

  it("keeps the month and rolling window an answer used, when they aren't the defaults", () => {
    const [v] = viewsFor([{ name: "diagnose_change", input: { brand_id: "honda", metric: "INVESTIGATION", end_period: "2026-07-01", smoothing: "6mo", filters: [] }, ok: true }]);
    expect(v).toMatchObject({ end_period: "2026-07-01", smoothing: "6mo", label: "Open Timeline · Investigation · to Jul 2026 · 6-month averages" });
    const [d] = viewsFor([{ name: "diagnose_change", input: { end_period: "2026-11-01", smoothing: "3mo" }, ok: true }]);
    expect(d).not.toHaveProperty("end_period");
    expect(d).not.toHaveProperty("smoothing");
  });

  it("keeps any 1–12 month date range for snapshot pages, named like the Date range", () => {
    const [funnel] = viewsFor([{ name: "get_funnel", input: { end_period: "2026-10-01", smoothing: "5mo" }, ok: true }]);
    expect(funnel).toMatchObject({ page: "funnel/overview", end_period: "2026-10-01", smoothing: "5mo", label: "Open Funnel · Jun 2026 — Oct 2026" });
    const [bad] = viewsFor([{ name: "get_statements", input: { smoothing: "13mo" }, ok: true }]);
    expect(bad).not.toHaveProperty("smoothing");
  });

  it("opens a why from a date range the Timeline can't average over (a Why? on a 5-month range) as that date range", () => {
    const [v] = viewsFor([{ name: "diagnose_change", input: { metric: "CONSIDERATION", end_period: "2026-10-01", smoothing: "5mo", from_period: "2026-05-01" }, ok: true }]);
    expect(v).toMatchObject({ page: "funnel/overview", end_period: "2026-10-01", smoothing: "5mo", label: "Open Funnel · Jun 2026 — Oct 2026" });
  });

  it("reads 1y as 12 months, like the tools do", () => {
    const [v] = viewsFor([{ name: "get_trend", input: { metric: "USAGE", smoothing: "1y" }, ok: true }]);
    expect(v).toMatchObject({ page: "funnel/timeline", smoothing: "12mo", label: "Open Timeline · Usage · 12-month averages" });
    expect(monthsOf("1y")).toBe(12);
    expect([monthsOf("0mo"), monthsOf("13mo"), monthsOf("3"), monthsOf(undefined)]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("opens a Why? from the Comparison page there, with its months in the link rather than the dashboard's Date range", () => {
    const why = { brand_id: "byd", metric: "PROMPTED_AWARENESS", filters: ["Gender:Female"], from_period: "2026-05-01", end_period: "2026-11-01", smoothing: "6mo" };
    expect(viewsFor([{ name: "diagnose_change", input: why, ok: true }])).toEqual([
      { page: "funnel/timeline", metric: "PROMPTED_AWARENESS", filters: ["Gender:Female"], brand: "byd", smoothing: "6mo", label: "Open Timeline · Awareness · Female · 6-month averages" },
      { page: "funnel/comparison", metric: "PROMPTED_AWARENESS", filters: ["Gender:Female"], brand: "byd", months: 6, label: "Open Comparison · Awareness · Female · Last 6 months" },
    ]);
  });

  it("opens a summary on the Timeline it summarised: the metric, or the brand's Full funnel", () => {
    const summary = (input: object) => viewsFor([{ name: "summarize_trend", input, ok: true }]);
    expect(summary({ show: "PROMPTED_AWARENESS", brand_ids: ["tesla", "byd"], filters: ["Gender:Female"], end_period: "2026-08-01", smoothing: "6mo" })).toEqual([
      { page: "funnel/timeline", metric: "PROMPTED_AWARENESS", filters: ["Gender:Female"], end_period: "2026-08-01", smoothing: "6mo", label: "Open Timeline · Awareness · Female · to Aug 2026 · 6-month averages" },
    ]);
    expect(summary({ show: "FULL_FUNNEL", brand_id: "kia" })).toEqual([
      { page: "funnel/timeline", show: "full-funnel", brand: "kia", filters: [], label: "Open Timeline · Full funnel · Kia" },
    ]);
    expect(summary({ show: "FULL_FUNNEL" })[0]).toMatchObject({ show: "full-funnel", brand: "tesla" });
    // Not the same view as a metric's Timeline.
    expect(viewsFor([{ name: "summarize_trend", input: { show: "FULL_FUNNEL", brand_id: "kia" }, ok: true }, { name: "get_trend", input: {}, ok: true }])).toHaveLength(2);
  });

  it("offers no Comparison view for a comparison that page can't show", () => {
    const pages = (input: object) => viewsFor([{ name: "diagnose_change", input, ok: true }]).map((v) => v.page);
    expect(pages({ from_period: "2026-02-01", end_period: "2026-11-01", smoothing: "3mo" })).toEqual(["funnel/timeline"]); // not the months just before
    expect(pages({ end_period: "2026-08-01", smoothing: "3mo" })).toEqual(["funnel/timeline"]); // doesn't end with the latest month
    expect(pages({ end_period: "2025-11-01", smoothing: "12mo" })).toEqual(["funnel/timeline"]); // needs the year before the survey started
    expect(pages({ smoothing: "1mo" })).toEqual(["funnel/timeline"]); // not a period the page offers
    expect(pages({ smoothing: "5mo" })).toEqual(["funnel/overview"]); // a 5-month date range opens on the Funnel overview
    expect(viewsFor([{ name: "get_trend", input: {}, ok: true }]).map((v) => v.page)).toEqual(["funnel/timeline"]);
    expect(comparisonMonths({ smoothing: "1y" })).toBe(12); // the latest 12 months against the 12 before them
    expect(comparisonMonths({ end_period: "2025-11-01", smoothing: "12mo" })).toBeNull();
    expect(comparisonMonths({ smoothing: "6mo" })).toBe(6);
  });
});
