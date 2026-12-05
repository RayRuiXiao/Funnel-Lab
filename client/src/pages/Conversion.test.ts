import { describe, expect, it } from "vitest";
import { CONVERSION_METRICS } from "../../../lib/domain.ts";
import { ALL_STEPS, CONSECUTIVE, step, withLanes } from "./Conversion.tsx";

const lanes = (ids: string[]) => Object.fromEntries(withLanes(ids.map((id) => step(id as never))).map((s) => [s.id, s.lane]));

describe("conversion steps (Display menu)", () => {
  it("maps each step to its stage rows", () => {
    expect(step("PROMPTED_AWARENESS-CONSIDERATION")).toMatchObject({ from: 0, to: 1 });
    expect(step("CONSIDERATION-USAGE")).toMatchObject({ from: 1, to: 3 });
  });

  it("offers five steps, all of which the API returns; Consecutive is the four single steps", () => {
    expect(ALL_STEPS).toHaveLength(5);
    for (const id of ALL_STEPS) expect(CONVERSION_METRICS).toContain(id);
    expect(CONSECUTIVE).toEqual(["PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-INVESTIGATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE"]);
  });

  it("puts all five on the rail: Consideration to Usage beside the main line", () => {
    expect(lanes(ALL_STEPS)).toEqual({
      "PROMPTED_AWARENESS-CONSIDERATION": 0, "CONSIDERATION-INVESTIGATION": 0, "INVESTIGATION-USAGE": 0, "USAGE-PREFERENCE": 0,
      "CONSIDERATION-USAGE": 1,
    });
  });

  it("keeps Consideration to Usage on the main line when nothing overlaps it", () => {
    expect(lanes(["PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-USAGE", "USAGE-PREFERENCE"])["CONSIDERATION-USAGE"]).toBe(0);
    expect(lanes(["CONSIDERATION-USAGE", "INVESTIGATION-USAGE"])["CONSIDERATION-USAGE"]).toBe(1);
  });
});
