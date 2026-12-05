import { describe, expect, it } from "vitest";
import { WAVES } from "../../lib/domain.ts";
import { initialState, periodOf, toFilterStrings, whyQuestionBetween } from "./state.ts";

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
  it("asks about your own brand's change directly", () => {
    expect(whyQuestionBetween("Tesla", "Consideration", -0.07, "Dec 2025", "Nov 2026")).toBe(
      "Why did Tesla's consideration fall 7 points between Dec 2025 and Nov 2026? What are the likely causes, and what should we do?",
    );
  });
  it("asks about a competitor's change from your side", () => {
    expect(whyQuestionBetween("BYD", "Consideration", 0.06, "Dec 2025", "Nov 2026")).toBe(
      "Why did BYD's consideration rise 6 points between Dec 2025 and Nov 2026? What does it mean for Tesla, and what should we do?",
    );
  });
});
