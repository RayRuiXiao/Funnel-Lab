import { describe, expect, it } from "vitest";
import { LATEST_YEAR_START as Y, axisLabel, monthLabel, rangeLabel, waveLabel } from "./domain.ts";

// Y is Dec 2025, the first of the dashboard's 12 months; the survey starts a year earlier (wave 0).
describe("Tracksuit's date styles", () => {
  it("writes months as in the Date range: short month and 4-digit year", () => {
    expect(monthLabel(0)).toBe("Dec 2024");
    expect(monthLabel(Y)).toBe("Dec 2025");
    expect(monthLabel(Y + 9)).toBe("Sep 2026"); // not the locale's "Sept"
  });
  it("writes a range with a long dash, or one month alone", () => {
    expect(rangeLabel(Y + 9, Y + 11)).toBe("Sep 2026 — Nov 2026");
    expect(rangeLabel(Y, Y + 11)).toBe("Dec 2025 — Nov 2026");
    expect(rangeLabel(Y + 4, Y + 4)).toBe("Apr 2026");
  });
  it("writes chart axis months with a short year", () => {
    expect(axisLabel(Y)).toBe("Dec '25");
    expect(axisLabel(Y + 5)).toBe("May '26");
  });
  it("writes the API's short wave label the same way on every runtime", () => {
    expect(waveLabel(Y + 9)).toBe("Sep 26");
    expect(waveLabel(Y, false)).toBe("Dec");
  });
});
