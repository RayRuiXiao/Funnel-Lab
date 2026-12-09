import { describe, expect, it } from "vitest";
import type { Fix } from "../api.ts";
import { LATEST_YEAR_START as Y } from "../../../lib/domain.ts";
import { initialState } from "../state.ts";
import { suggestions } from "./AskPanel.tsx";
import { fixTitle } from "./ReliabilityMeter.tsx";

describe("the page's period in Ask AI's suggested questions", () => {
  const s = { ...initialState("cv"), range: { from: Y + 6, to: Y + 11 }, trend: { months: 12, to: Y + 10, rolling: 1 } };
  it("sends a snapshot page's date range as end_period + smoothing", () => {
    for (const q of suggestions(s, "range").slice(0, 3)) expect(q.call.input).toMatchObject({ end_period: "2026-11-01", smoothing: "6mo" });
  });
  it("sends the Timeline's last point and rolling average", () => {
    for (const q of suggestions(s, "trend").slice(0, 3)) expect(q.call.input).toMatchObject({ end_period: "2026-10-01", smoothing: "1mo" });
  });
  it("asks why about exactly what the page compares", () => {
    const why = (st: typeof s, kind: "range" | "trend") => suggestions(st, kind).find((q) => q.call.name === "diagnose_change");
    expect(why(s, "range")?.call.input).toMatchObject({ from_period: "2026-05-01", end_period: "2026-11-01", smoothing: "6mo" });
    expect(why(initialState("cv"), "trend")?.call.input).toMatchObject({ from_period: "2025-12-01", end_period: "2026-11-01", smoothing: "3mo" });
  });
  it("on a page with its own period (Comparison), asks about what that page compares, not the Date range", () => {
    const page = { from: Y + 5, end: Y + 11, months: 6, note: "(Dashboard context: …)" };
    const qs = suggestions(initialState("cv"), "range", page);
    expect(qs.find((q) => q.call.name === "diagnose_change")?.call.input).toMatchObject({ from_period: "2026-05-01", end_period: "2026-11-01", smoothing: "6mo" });
    expect(qs.find((q) => q.call.name === "check_reliability")?.call.input).toMatchObject({ end_period: "2026-11-01", smoothing: "6mo" });
  });
  it("doesn't offer the why when the page has nothing to compare (it would only fail)", () => {
    const year = { ...s, range: { from: 0, to: 11 }, trend: { months: 12, to: 11, rolling: 12 } };
    for (const kind of ["range", "trend"] as const) {
      const qs = suggestions(year, kind);
      expect(qs.some((q) => q.call.name === "diagnose_change")).toBe(false);
      expect(qs).toHaveLength(3);
    }
  });
});

describe("reliability fixes", () => {
  const fix = { kind: "extend_period", title: "Use 6 months of data", apply: { smoothing: 6 } } as Fix;
  it("name a longer period the way the page shows it (the server's own words fit both)", () => {
    expect(fixTitle(fix, "range")).toBe("Widen the date range to 6 months");
    expect(fixTitle(fix, "trend")).toBe("Use a 6-month rolling average");
    expect(fixTitle({ ...fix, kind: "widen_filter", title: "Add 35 to 44 years" } as Fix, "range")).toBe("Add 35 to 44 years");
  });
});
