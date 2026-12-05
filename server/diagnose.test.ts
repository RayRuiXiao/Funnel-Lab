// Behaviour tests for root-cause diagnosis (Funnel Lab extension, /v2/labs/...).
// The seed plants one true story (Tesla's value perception falls in an EV price war; BYD gains)
// plus decoys. These tests check the engine finds the story, rules out decoys, and refuses to
// explain noise. The LLM is disabled in tests (FUNNEL_LAB_DISABLE_LLM=1), so narratives are templated.
import { describe, expect, it } from "vitest";
import { app } from "./app.ts";

const LABS = "/v2/labs/category-views/cv_new_cars_nz";
const get = async (path: string) => {
  const res = await app.request(path);
  return { status: res.status, body: (await res.json()) as any };
};
const diagnosis = (q: Record<string, string> = {}) => get(`${LABS}/diagnosis?${new URLSearchParams({ narrate: "false", ...q })}`);

describe("diagnosis", () => {
  it("confirms the consideration drop is real and locates it in conversion, not reach", async () => {
    const { status, body } = await diagnosis();
    expect(status).toBe(200);
    expect(body.headline.significant).toBe(true);
    expect(body.headline.diff).toBeLessThan(-0.03);
    expect(body.funnel_stage.locus).toMatch(/^conversion, not reach/);
  });

  it("finds the planted cause: value-for-money perception, backed by AI-perception and a logged price event", async () => {
    const { body } = await diagnosis();
    expect(body.statement_drivers[0].statement).toBe("Is good value for money");
    const top = body.hypotheses[0];
    expect(top.id).toBe("perception");
    expect(top.confidence).toBe("high");
    expect(top.evidence.join(" ")).toMatch(/AI assistants/);
    expect(top.evidence.join(" ")).toMatch(/price/i);
    expect(body.ai_signal.new_associations).toContain("pricier than BYD");
  });

  it("names the competitor that gained and rules out the decoy event", async () => {
    const { body } = await diagnosis();
    expect(body.competitors[0].brand_id).toBe("byd");
    expect(body.hypotheses.map((h: any) => h.id)).toContain("competitor");
    expect(body.ruled_out.join(" ")).toMatch(/Mercedes-Benz – New CLA open to order/);
    expect(body.ruled_out.length).toBeLessThanOrEqual(5); // a year of real campaigns doesn't bury the answer
  });

  it("narrows to a segment that actually narrows the base, with its reliability attached", async () => {
    const { body } = await diagnosis();
    expect(body.concentration.filters).toContain("Region:Auckland");
    expect(body.concentration.filters.some((f: string) => f.startsWith("Gender:"))).toBe(false); // both genders moved → not a narrowing
    expect(["RELIABLE", "DIRECTIONAL", "INSUFFICIENT"]).toContain(body.concentration.indicator);
  });

  it("refuses to explain noise", async () => {
    const { body } = await diagnosis({ metric: "PREFERENCE", filters: JSON.stringify(["Region:Otago"]) });
    expect(body.headline.significant).toBe(false);
    expect(body.hypotheses.map((h: any) => h.id)).toEqual(["noise"]);
  });

  it("keeps the summary short, plain and built from computed facts", async () => {
    const { body } = await diagnosis();
    expect(body.narrative.source).toBe("template");
    // Written for marketers: whole numbers, no statistics jargon, short.
    expect(body.narrative.text).toMatch(/consideration fell 7 points, from 27% to 20% \(Sept–Nov 2026 vs Jun–Aug 2026\), a real change, biggest among people in Auckland earning \$50,000–\$149,999/);
    expect(body.narrative.text).toMatch(/and BYD is winning/);
    expect(body.narrative.text).not.toMatch(/p [<=]|pts|base|RELIABLE|DIRECTIONAL|\d\.\d/);
    expect(body.narrative.text.split(/\s+/).length).toBeLessThan(60);
    expect(body.notice).toMatch(/Synthetic/i);
  });

  it("gives every finding a plain version for marketers", async () => {
    const { body } = await diagnosis();
    expect(body.plain).toMatchObject({ real: true, verdict: "Consideration fell 7 points, from 27% to 20%", group: "people in Auckland earning $50,000–$149,999: 32% → 12%" });
    expect(body.hypotheses[0].plain.title).toBe('Fewer people see Tesla as "good value for money"');
    // The price war: the value drop lines up with the competitor's offers, not Tesla's own cheaper Model 3.
    expect(body.hypotheses[0].plain.points.join(" ")).toMatch(/BYD – 'Pick Your Perk'/);
    const all = JSON.stringify([body.plain, body.hypotheses.map((h: any) => h.plain), body.ruled_out]);
    expect(all).not.toMatch(/p [<=]|pts|\bbase\b|RELIABLE|DIRECTIONAL|fictional|\d\.\d/);
  });

  it("validates inputs with the v2 error envelope", async () => {
    const bad = await diagnosis({ metric: "LOVE" });
    expect(bad.status).toBe(422);
    expect(bad.body.error_code).toBe("validation_failed");
    const badFilter = await diagnosis({ filters: JSON.stringify(["Planet:Mars"]) });
    expect(badFilter.status).toBe(400);
    expect(badFilter.body.error_code).toBe("invalid_filter_string");
  });
});

describe("signals", () => {
  it("returns AI perception by month, paginated", async () => {
    const { body } = await get(`${LABS}/ai-perception?brand_ids=${encodeURIComponent('["tesla","byd"]')}`);
    expect(body.items.length).toBe(24);
    expect(body.items[0]).toHaveProperty("period");
    expect(body.items[0]).toHaveProperty("sentiment");
    expect(body.next_token).toBeNull();
  });

  it("lists logged events with periods and brand names", async () => {
    const { body } = await get(`${LABS}/events`);
    expect(body.items.some((e: any) => e.brand_name === "BYD")).toBe(true);
    // Logged events are real, sourced campaigns.
    expect(body.items.every((e: any) => e.source !== "logged" || e.sources.length > 0)).toBe(true);
    expect(body.items[0]).not.toHaveProperty("wave");
  });
});

describe("Find campaigns demo", () => {
  // Honda's "Your Test Drive Could Win a Prelude" giveaway (21 May – 31 Jul 2026) is planted in the survey
  // but deliberately left out of the campaign calendar, so Find campaigns → Honda has a real move to explain.
  const youngInvestigation = async (month: string) => {
    const params = new URLSearchParams({
      start_period: month, end_period: month, smoothing: "1mo", brand_ids: '["honda"]', metrics: '["INVESTIGATION"]',
      filters: '["Age:18 to 24 years","Age:25 to 34 years"]', minimum_indicator: "INSUFFICIENT",
    });
    const { body } = await get(`/v2/category-views/cv_new_cars_nz/funnel?${params}`);
    return body.items[0].value.percent as number;
  };

  it("has Honda investigation jump among under-35s during the giveaway, then fade", async () => {
    const [mar, jun, aug] = [await youngInvestigation("2026-03-01"), await youngInvestigation("2026-06-01"), await youngInvestigation("2026-08-01")];
    expect(jun - mar).toBeGreaterThan(0.08);
    expect(jun - aug).toBeGreaterThan(0.08);
  });

  it("leaves the giveaway out of the calendar, for Find campaigns to discover", async () => {
    const { body } = await get(`${LABS}/events`);
    expect(body.items.some((e: any) => e.brand_id === "honda" && /win|giveaway|draw/i.test(e.label))).toBe(false);
  });
});
