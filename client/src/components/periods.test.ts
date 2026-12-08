import { describe, expect, it } from "vitest";
import type { Fix } from "../api.ts";
import { initialState } from "../state.ts";
import { suggestions } from "./AskPanel.tsx";
import { fixTitle } from "./ReliabilityMeter.tsx";

describe("the page's period in Ask AI's suggested questions", () => {
  const s = { ...initialState("cv"), range: { from: 6, to: 11 }, trend: { months: 12, to: 10, rolling: 1 } };
  it("sends a snapshot page's date range as end_period + smoothing", () => {
    for (const q of suggestions(s, "range").slice(0, 3)) expect(q.call.input).toMatchObject({ end_period: "2026-11-01", smoothing: "6mo" });
  });
  it("sends the Timeline's last point and rolling average", () => {
    for (const q of suggestions(s, "trend").slice(0, 3)) expect(q.call.input).toMatchObject({ end_period: "2026-10-01", smoothing: "1mo" });
  });
});

describe("reliability fixes", () => {
  const fix = { kind: "extend_period", title: "Use a 6-month rolling period", apply: { smoothing: 6 } } as Fix;
  it("name a longer period the way the page shows it", () => {
    expect(fixTitle(fix, "range")).toBe("Widen the date range to 6 months");
    expect(fixTitle(fix, "trend")).toBe("Use a 6-month rolling average");
    expect(fixTitle({ ...fix, kind: "widen_filter", title: "Add 35 to 44 years" } as Fix, "range")).toBe("Add 35 to 44 years");
  });
});
