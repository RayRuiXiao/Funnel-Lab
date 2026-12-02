import { describe, expect, it } from "vitest";
import { WAVES } from "../../lib/domain.ts";
import { initialState, periodOf, toFilterStrings } from "./state.ts";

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
