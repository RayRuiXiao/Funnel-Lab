import { describe, expect, it } from "vitest";
import { WAVES } from "../../lib/domain.ts";
import { initialState, periodOf, toFilterStrings, whyAsk } from "./state.ts";

describe("view state helpers", () => {
  it("serialises filters in the API's Dimension:Value format", () => {
    expect(toFilterStrings({ Age: ["18 to 24 years", "25 to 34 years"], Gender: ["Female"] })).toEqual([
      "Age:18 to 24 years", "Age:25 to 34 years", "Gender:Female",
    ]);
  });
  it("maps the rolling window to first-of-month start/end periods", () => {
    const s = { ...initialState("cv"), endWave: 11, smoothing: 3 };
    expect(periodOf(s)).toEqual({ start_period: WAVES[9], end_period: WAVES[11] });
  });
  it("clamps the window at the first wave", () => {
    expect(periodOf({ ...initialState("cv"), endWave: 1, smoothing: 6 }).start_period).toBe(WAVES[0]);
  });
});

describe("Why? questions", () => {
  const base = { metric: "CONSIDERATION" as const, fromWave: 2, endWave: 11, smoothing: 3, filters: [] as string[] };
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
      ...base, brand_id: "honda", metric: "INVESTIGATION", diff: 0.11, fromWave: 0, endWave: 7, smoothing: 6,
      filters: ["Age:18 to 24 years", "Age:25 to 34 years"],
    });
    expect(question).toBe(
      "Why did Honda's investigation rise 11 points between December 2025 and July 2026 (6-month averages) among 18–34-year-olds? What does it mean for Tesla, and what should we do?",
    );
    expect(call.input).toMatchObject({ filters: ["Age:18 to 24 years", "Age:25 to 34 years"], from_period: "2025-12-01", end_period: "2026-07-01", smoothing: "6mo" });
  });
});
