import { describe, expect, it } from "vitest";
import { CONVERSION_METRICS } from "../../../lib/domain.ts";
import { CHOICES, RECOMMENDED, overlaps, step } from "./Conversion.tsx";

describe("conversion steps (Display menu)", () => {
  it("maps each step to its stage rows", () => {
    expect(step("PROMPTED_AWARENESS-CONSIDERATION")).toMatchObject({ from: 0, to: 1 });
    expect(step("CONSIDERATION-PREFERENCE")).toMatchObject({ from: 1, to: 4 });
  });

  it("offers only steps the API returns", () => {
    for (const id of [...RECOMMENDED, ...CHOICES]) expect(CONVERSION_METRICS).toContain(id);
  });

  it("Recommended is Awareness → Consideration → Preference, with no overlap", () => {
    const [a, b] = RECOMMENDED.map(step);
    expect([a.from, a.to, b.to]).toEqual([0, 1, 4]);
    expect(overlaps(a, b)).toBe(false);
  });

  it("blocks steps that share a stretch of the rail, and allows ones that only touch", () => {
    const cu = step("CONSIDERATION-USAGE");
    expect(overlaps(cu, step("CONSIDERATION-INVESTIGATION"))).toBe(true); // one consideration step at a time
    expect(overlaps(cu, step("INVESTIGATION-USAGE"))).toBe(true);
    expect(overlaps(cu, step("PROMPTED_AWARENESS-CONSIDERATION"))).toBe(false);
    expect(overlaps(cu, step("USAGE-PREFERENCE"))).toBe(false);
  });
});
