// Behaviour tests for root-cause diagnosis (Funnel Lab extension, /v2/labs/...).
// The seed plants one true story (LRP value perception falls after a price rise; CeraVe gains)
// plus decoys. These tests check the engine finds the story, rules out decoys, and refuses to
// explain noise. The LLM is disabled in tests (FUNNEL_LAB_DISABLE_LLM=1), so narratives are templated.
import { describe, expect, it } from "vitest";
import { app } from "./app.ts";

const LABS = "/v2/labs/category-views/cv_dermo_skincare_nz";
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
    expect(body.ai_signal.new_associations).toContain("pricier than CeraVe");
  });

  it("names the competitor that gained and rules out the decoy event", async () => {
    const { body } = await diagnosis();
    expect(body.competitors[0].brand_id).toBe("cerave");
    expect(body.hypotheses.map((h: any) => h.id)).toContain("competitor");
    expect(body.ruled_out.join(" ")).toMatch(/Cetaphil packaging refresh/);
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
    expect(body.narrative.text).toMatch(/consideration fell 7 points, from 43% to 36% \(Sept–Nov 2026 vs Jun–Aug 2026\), a real change, biggest among 18–34-year-olds in Auckland/);
    expect(body.narrative.text).toMatch(/and CeraVe is winning/);
    expect(body.narrative.text).not.toMatch(/p [<=]|pts|base|RELIABLE|DIRECTIONAL|\d\.\d/);
    expect(body.narrative.text.split(/\s+/).length).toBeLessThan(60);
    expect(body.notice).toMatch(/Synthetic/i);
  });

  it("gives every finding a plain version for marketers", async () => {
    const { body } = await diagnosis();
    expect(body.plain).toMatchObject({ real: true, verdict: "Consideration fell 7 points, from 43% to 36%", group: "18–34-year-olds in Auckland: 44% → 33%" });
    expect(body.hypotheses[0].plain.title).toBe('Fewer people see La Roche-Posay as "good value for money"');
    // Wording only: `change` holds raw numbers for the page to format.
    const all = JSON.stringify([body.plain, body.hypotheses.map(({ plain: { change: _c, ...words } }: any) => words), body.ruled_out]);
    expect(body.plain.headline).toBe('Fewer people are considering La Roche-Posay (43% → 36%), most likely because fewer people see it as "good value for money".');
    expect(body.hypotheses[0].plain).toMatchObject({ short: 'Seen as less "good value for money"', action: 'Strengthen your "good value for money" message' });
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
    const { body } = await get(`${LABS}/ai-perception?brand_ids=${encodeURIComponent('["la-roche-posay","cerave"]')}`);
    expect(body.items.length).toBe(24);
    expect(body.items[0]).toHaveProperty("period");
    expect(body.items[0]).toHaveProperty("sentiment");
    expect(body.next_token).toBeNull();
  });

  it("lists logged events with periods and brand names", async () => {
    const { body } = await get(`${LABS}/events`);
    expect(body.items.some((e: any) => e.brand_name === "CeraVe")).toBe(true);
    expect(body.items[0]).not.toHaveProperty("wave");
  });
});
