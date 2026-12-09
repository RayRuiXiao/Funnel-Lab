// Behaviour tests for root-cause diagnosis (Funnel Lab extension, /v2/labs/...).
// The seed plants one true story (Tesla's value perception falls in an EV price war; BYD gains)
// plus decoys. These tests check the engine finds the story, rules out decoys, and refuses to
// explain noise. The LLM is disabled in tests (FUNNEL_LAB_DISABLE_LLM=1), so narratives are templated.
import { describe, expect, it } from "vitest";
import { WAVES } from "../lib/domain.ts";
import { app } from "./app.ts";
import { pickEvent } from "./diagnose.ts";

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
    expect(body.narrative.text).toMatch(/consideration fell 7 points, from 27% to 20% \(Sep–Nov 2026 vs Jun–Aug 2026\), a real change, biggest among people in Auckland earning \$50,000–\$149,999/);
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
    expect(body.items.length).toBe(48); // 2 brands × 24 months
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

describe("diagnosis behind every Why? button", () => {
  it("compares the two months a Timeline badge compares, with the same numbers", async () => {
    const params = new URLSearchParams({
      start_period: "2026-02-01", end_period: "2026-11-01", smoothing: "3mo", brand_ids: '["byd"]', metrics: '["CONSIDERATION"]', minimum_indicator: "INSUFFICIENT",
    });
    const { body: funnel } = await get(`/v2/category-views/cv_new_cars_nz/funnel?${params}`);
    const at = (p: string) => funnel.items.find((i: any) => i.period === p).value.percent as number;
    const { body } = await diagnosis({ brand_id: "byd", from_period: "2026-02-01", end_period: "2026-11-01" });
    expect(body.headline.diff).toBeCloseTo(at("2026-11-01") - at("2026-02-01"), 6);
    expect(body.plain.period).toBe("Sep–Nov 2026 vs Dec 2025–Feb 2026");
  });

  it("names a one-month period as one month (the Timeline's first point, or a 1-month date range)", async () => {
    const { body } = await diagnosis({ brand_id: "byd", from_period: "2024-12-01", end_period: "2026-11-01" }); // the survey's first month
    expect(body.plain.period).toBe("Sep–Nov 2026 vs Dec 2024");
    const { body: single } = await diagnosis({ end_period: "2026-11-01", smoothing: "1mo" });
    expect(single.plain.period).toBe("Nov 2026 vs Oct 2026");
  });

  it("uses the rolling window on screen, and refuses periods that overlap", async () => {
    const { body } = await diagnosis({ end_period: "2026-11-01", smoothing: "6mo" });
    const w = (period: string) => WAVES.indexOf(period);
    expect(body.periods).toMatchObject({
      current: { start: w("2026-06-01"), end: w("2026-11-01") }, previous: { start: w("2025-12-01"), end: w("2026-05-01") },
    });
    const bad = await diagnosis({ from_period: "2026-10-01" });
    expect(bad.status).toBe(400);
    expect(bad.body.error_code).toBe("overlapping_periods");
  });

  it("reads a competitor's rise the right way round, with next steps for Tesla", async () => {
    const { body } = await diagnosis({ brand_id: "byd" });
    expect(body.plain.stage).toBe("Just as many people know BYD, but more of them consider it.");
    const [perception, competitor] = body.hypotheses;
    expect(perception.plain.title).toBe('More people see BYD as "good value for money"');
    expect(perception.plain.points.join(" ")).toMatch(/BYD – 'Pick Your Perk'/); // its own offer, not a Tesla promotion
    expect(perception.plain.next_step).toMatch(/^Compare Tesla with BYD on "good value for money"/);
    expect(competitor.plain.title).toBe("BYD is winning the people Tesla is losing");
    expect(competitor.plain.points.join(" ")).toMatch(/where BYD gained most, Tesla fell/);
    expect(competitor.plain.next_step).toBe("Compare Tesla with BYD on the Statements page to see where BYD now beats you.");
    expect(body.ruled_out.join(" ")).not.toMatch(/Pick Your Perk/); // a cause, not a decoy
  });

  it("credits a rise to the brand's own campaign, and to the team's milestone first", async () => {
    // Honda's giveaway months among 18–34s: the logged Prelude launch lines up, until the team adds what they know.
    const q = { brand_id: "honda", metric: "INVESTIGATION", end_period: "2026-07-01", filters: JSON.stringify(["Age:18 to 24 years", "Age:25 to 34 years"]) };
    const campaign = async () => (await diagnosis(q)).body.hypotheses.find((h: any) => h.id === "campaign");
    expect((await campaign()).plain.points[0]).toMatch(/^It lines up with: Honda – All-new Prelude hybrid coupe launched/);
    const added = await app.request(`${LABS}/events`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ brand_id: "honda", period: "2026-05", kind: "promotion", label: "Test drive to win a Prelude" }),
    });
    const { id } = (await added.json()) as { id: number };
    try {
      const after = await campaign();
      expect(after.plain.title).toBe("Honda's offer lines up with the rise");
      expect(after.plain.points[0]).toBe("It lines up with your team's milestone: Honda – Test drive to win a Prelude (May 2026).");
      expect(after.plain.next_step).toMatch(/decide whether Tesla needs a response/);
    } finally {
      await app.request(`${LABS}/events/${id}`, { method: "DELETE" });
    }
  });

  it("says when nothing explains a real change, and where to look", async () => {
    // Honda's awareness, Dec 2025 to Jan 2026 (single months). Kia's usage from Mar–May to Jun–Aug used to be
    // the example; the March year-end in the earlier months now explains that one.
    const { body } = await diagnosis({ brand_id: "honda", metric: "PROMPTED_AWARENESS", end_period: "2026-01-01", smoothing: "1mo" });
    expect(body.headline.significant).toBe(true);
    expect(body.hypotheses.map((h: any) => h.id)).toEqual(["unexplained"]);
    expect(body.hypotheses[0].plain.next_step).toMatch(/^Use Find campaigns on the Timeline to look for Honda's campaigns/);
  });

  it("credits the buying season before a launch when the periods differ in peak months, and checks a year earlier", async () => {
    // Kia's usage, Dec 2025 – Feb 2026 against Sep–Nov 2025: end-of-year deals, not (only) its launches.
    const { body } = await diagnosis({ brand_id: "kia", metric: "USAGE", end_period: "2026-02-01" });
    expect(body.headline.significant).toBe(true);
    const [first, ...rest] = body.hypotheses;
    expect(first).toMatchObject({ id: "seasonality", confidence: "high", plain: { title: "The buying season lifts it" } });
    expect(first.evidence.join(" ")).toMatch(
      /include 2 of the peak buying months .*; the earlier ones none\. Against the same months a year earlier \(Dec 2024–Feb 2025\), usage moved \+0\.7 pts \(within normal variation\)/,
    );
    expect(first.plain.points.at(-1)).toBe("Against the same months a year earlier, it's about the same: the season explains it.");
    expect(rest.map((h: any) => h.id)).toContain("campaign"); // still listed, after the season
    expect(body.ruled_out.join(" ")).not.toMatch(/^Seasonality/m);
    // Not for consideration: the season moves buying, not who considers a brand.
    expect((await diagnosis({ brand_id: "kia", metric: "CONSIDERATION", end_period: "2026-02-01" })).body.hypotheses.map((h: any) => h.id)).not.toContain("seasonality");
  });

  it("ranks the team's milestones, then kept web finds, then the logged calendar", () => {
    const e = (id: number, source: "logged" | "web" | "manual", kind: string, wave: number) => ({ id, brand_id: "byd", kind, source, wave });
    const evts = [e(1, "logged", "promotion", 10), e(2, "web", "pricing", 8), e(3, "manual", "campaign", 6), e(4, "logged", "promotion", 11)];
    expect(pickEvent(evts, "byd", ["promotion", "pricing"], new Set())?.id).toBe(2); // the milestone isn't a kind asked for
    expect(pickEvent(evts, "byd", ["promotion", "pricing", "campaign"], new Set())?.id).toBe(3);
    expect(pickEvent(evts.filter((x) => x.source === "logged"), "byd", ["promotion"], new Set())?.id).toBe(4); // then the latest
    expect(pickEvent(evts, "byd", ["promotion"], new Set([1, 4]))).toBeUndefined(); // already cited by another cause
  });
});
