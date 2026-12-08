import { describe, expect, it } from "vitest";
import { viewsFor } from "./views.ts";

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
    expect(v).toMatchObject({ end_period: "2026-07-01", smoothing: "6mo", label: "Open Timeline · Investigation · to Jul 26" });
    const [d] = viewsFor([{ name: "diagnose_change", input: { end_period: "2026-11-01", smoothing: "3mo" }, ok: true }]);
    expect(d).not.toHaveProperty("end_period");
    expect(d).not.toHaveProperty("smoothing");
  });

  it("keeps any 1–12 month date range for snapshot pages, but only the Timeline's rolling averages there", () => {
    const [funnel] = viewsFor([{ name: "get_funnel", input: { end_period: "2026-10-01", smoothing: "5mo" }, ok: true }]);
    expect(funnel).toMatchObject({ page: "funnel/overview", end_period: "2026-10-01", smoothing: "5mo" });
    const [trend] = viewsFor([{ name: "diagnose_change", input: { end_period: "2026-10-01", smoothing: "5mo" }, ok: true }]);
    expect(trend).toMatchObject({ page: "funnel/timeline", end_period: "2026-10-01" });
    expect(trend).not.toHaveProperty("smoothing");
    const [bad] = viewsFor([{ name: "get_statements", input: { smoothing: "13mo" }, ok: true }]);
    expect(bad).not.toHaveProperty("smoothing");
  });
});
