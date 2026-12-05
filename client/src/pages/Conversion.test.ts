import { describe, expect, it } from "vitest";
import { CONVERSION_METRICS } from "../../../lib/domain.ts";
import { OPTIONS, railSteps, step } from "./Conversion.tsx";

const drawn = (picked: string[]) => railSteps(picked as never).map((s) => s.id);

describe("conversion steps (Display menu)", () => {
  it("maps each step to its stage rows", () => {
    expect(step("PROMPTED_AWARENESS-CONSIDERATION")).toMatchObject({ from: 0, to: 1 });
    expect(step("CONSIDERATION-USAGE")).toMatchObject({ from: 1, to: 3 });
  });

  it("offers four options, each stage to the next, all of which the API returns", () => {
    expect(OPTIONS).toEqual(["PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-INVESTIGATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE"]);
    for (const id of [...OPTIONS, "CONSIDERATION-USAGE"]) expect(CONVERSION_METRICS).toContain(id);
  });

  it("draws the four steps when all are ticked (Recommended)", () => {
    expect(drawn(OPTIONS)).toEqual(OPTIONS);
  });

  it("skips Investigation when Consideration to Investigation is off: Consideration links straight to Usage", () => {
    expect(drawn(["PROMPTED_AWARENESS-CONSIDERATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE"])).toEqual([
      "PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-USAGE", "USAGE-PREFERENCE",
    ]);
  });

  it("draws only what's ticked otherwise", () => {
    expect(drawn(["CONSIDERATION-INVESTIGATION", "USAGE-PREFERENCE"])).toEqual(["CONSIDERATION-INVESTIGATION", "USAGE-PREFERENCE"]);
    expect(drawn([])).toEqual([]);
  });
});
