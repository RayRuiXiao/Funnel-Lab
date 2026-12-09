import { describe, expect, it } from "vitest";
import { monthsOf, viewsFor } from "./views.ts";

describe("dashboard buttons for a chat answer", () => {
  it("maps the tools an answer used to the matching page, metric and filters", () => {
    const views = viewsFor([
      { name: "diagnose_change", input: { metric: "CONSIDERATION", filters: ["Age:18 to 24 years", "Region:Auckland"] }, ok: true },
      { name: "get_statements", input: { metric: "PROMPTED_AWARENESS" }, ok: true },
      { name: "search_web", input: { query: "x" }, ok: true },
    ]);
    expect(views).toEqual([
      { page: "funnel/timeline", metric: "CONSIDERATION", filters: ["Age:18 to 24 years", "Region:Auckland"], brand: undefined, label: "Open Timeline · Consideration · 18 to 24 years, Auckland" },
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
});
