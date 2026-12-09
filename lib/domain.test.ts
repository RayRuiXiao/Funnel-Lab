import { describe, expect, it } from "vitest";
import { axisLabel, monthLabel, rangeLabel, waveLabel } from "./domain.ts";

describe("Tracksuit's date styles", () => {
  it("writes months as in the Date range: short month and 4-digit year", () => {
    expect(monthLabel(0)).toBe("Dec 2025");
    expect(monthLabel(9)).toBe("Sep 2026"); // not the locale's "Sept"
  });
  it("writes a range with a long dash, or one month alone", () => {
    expect(rangeLabel(9, 11)).toBe("Sep 2026 — Nov 2026");
    expect(rangeLabel(0, 11)).toBe("Dec 2025 — Nov 2026");
    expect(rangeLabel(4, 4)).toBe("Apr 2026");
  });
  it("writes chart axis months with a short year", () => {
    expect(axisLabel(0)).toBe("Dec '25");
    expect(axisLabel(5)).toBe("May '26");
  });
  it("writes the API's short wave label the same way on every runtime", () => {
    expect(waveLabel(9)).toBe("Sep 26");
    expect(waveLabel(0, false)).toBe("Dec");
  });
});
