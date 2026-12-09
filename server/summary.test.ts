// The Timeline's Summarize: facts computed from the chart's own rolling averages, a template that only
// calls real changes real, and the endpoint with a fake model (OpenRouter, scripted like llm.test.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRANDS, LATEST_WAVE, WAVES, type BrandId } from "../lib/domain.ts";
import { twoProportionTest } from "../lib/stats.ts";
import { app } from "./app.ts";
import { resetLimits } from "./limits.ts";
import { setOpenRouterFetch } from "./llm.ts";
import { checkWriting, ordinal, summaryFacts, templateSummary, type FunnelFacts, type MetricFacts, type SummaryQuery } from "./summary.ts";

const VIEW = "/v2/labs/category-views/cv_new_cars_nz";
const ALL = BRANDS.map((b) => b.id) as BrandId[];
const YEAR = { start: 0, end: LATEST_WAVE, smoothing: 3 };
const metricQ = (o: Partial<SummaryQuery> = {}): SummaryQuery => ({ view: { kind: "metric", metric: "CONSIDERATION" }, brand_ids: ALL, filters: {}, ...YEAR, ...o });
const funnelQ = (brand_id: BrandId, o: Partial<SummaryQuery> = {}): SummaryQuery => ({ view: { kind: "full_funnel", brand_id }, brand_ids: ALL, filters: {}, ...YEAR, ...o });

/** The chart's points: the funnel endpoint with the same span and rolling average. */
async function chartPoints(metric: string, filters: string[] = []) {
  const qs = new URLSearchParams({
    start_period: WAVES[0], end_period: WAVES[LATEST_WAVE], smoothing: "3mo", metrics: JSON.stringify([metric]),
    filters: JSON.stringify(filters), minimum_indicator: "INSUFFICIENT",
  });
  return (await (await app.request(`/v2/category-views/cv_new_cars_nz/funnel?${qs}`)).json()).items as any[];
}
const whole = (x: number) => Math.round(x * 100);
const words = (ps: string[]) => ps.join(" ").replace(/\*\*/g, "");

describe("summary facts", () => {
  it("uses the chart's first and last points, and calls a change real only when the chart's test does", async () => {
    const f = summaryFacts(metricQ({ filters: { Region: ["Auckland"] } })) as MetricFacts;
    const pts = await chartPoints("CONSIDERATION", ["Region:Auckland"]);
    const at = (brand: string, wave: number) => pts.find((p) => p.brand_id === brand && p.period === WAVES[wave]);
    const [a, b] = [at("tesla", 0), at("tesla", LATEST_WAVE)];
    expect(f.yours).toMatchObject({ from: whole(a.value.percent), to: whole(b.value.percent), change: whole(b.value.percent) - whole(a.value.percent) });
    expect(f.yours.real).toBe(twoProportionTest(a.value.percent, a.precision.n_eff, b.value.percent, b.precision.n_eff).significant);
    expect(f.yours).toMatchObject({ change: -9, real: true });
    expect(f.group).toBe("people in Auckland");
    expect(f.period).toEqual({ from: "December 2025", to: "November 2026", rolling_average_months: 3 });
  });

  it("ranks among the brands shown and averages the competitors", async () => {
    const f = summaryFacts(metricQ({ view: { kind: "metric", metric: "PROMPTED_AWARENESS" } })) as MetricFacts;
    const last = (await chartPoints("PROMPTED_AWARENESS")).filter((p) => p.period === WAVES[LATEST_WAVE]);
    const sorted = [...last].sort((x, y) => y.value.percent - x.value.percent);
    expect(f.yours.rank_to).toBe(sorted.findIndex((p) => p.brand_id === "tesla") + 1);
    expect(f.leader).toEqual(sorted[0].brand_id === "tesla" ? null : { brand: sorted[0].brand_name, value: whole(sorted[0].value.percent) });
    const rivals = last.filter((p) => p.brand_id !== "tesla");
    expect(f.competitor_average!.to).toBe(whole(rivals.reduce((s, p) => s + p.value.percent, 0) / rivals.length));
    expect(f.brands).toEqual({ count: 11, all: true });
    // Only real moves, biggest first.
    expect(f.competitor_moves.map((m) => m.brand)).toEqual(["Jaecoo", "BYD"]);
  });

  it("keeps to the Brands filter, always with your brand", () => {
    const f = summaryFacts(metricQ({ brand_ids: ["byd", "kia"] })) as MetricFacts;
    expect(f.brands).toEqual({ count: 3, all: false });
    expect(f.yours.rank_to).toBeLessThanOrEqual(3);
  });

  it("calls nothing real when the first and last points share months of data", () => {
    const f = summaryFacts(metricQ({ start: LATEST_WAVE - 2, smoothing: 3 })) as MetricFacts;
    expect(f.changes_testable).toBe(false);
    expect(f.yours.real).toBe(false);
    expect(f.competitor_moves).toEqual([]);
    expect(words(templateSummary(f))).toMatch(/no change can be called real yet/);
  });

  it("for a Full funnel, compares your stages with the competitor average, and a competitor's with yours", () => {
    const mine = summaryFacts(funnelQ("tesla")) as FunnelFacts;
    expect(mine.stages.map((s) => s.stage)).toEqual(["Awareness", "Consideration", "Investigation", "Usage", "Preference"]);
    expect(mine.compared_with).toBe("the competitor average");
    expect(mine.step).toMatchObject({ kind: "weakest", from_stage: "Investigation", to_stage: "Usage" });
    const byd = summaryFacts(funnelQ("byd")) as FunnelFacts;
    expect(byd).toMatchObject({ brand: "BYD", is_your_brand: false, compared_with: "your brand (Tesla)" });
    // BYD's stages are compared with Tesla's.
    expect(byd.stages.map((s) => s.compared)).toEqual(mine.stages.map((s) => s.to));
    // Every share stays a share.
    expect(byd.step!.rate).toBeLessThanOrEqual(100);
  });

  it("says when a group is too small to tell", () => {
    const f = summaryFacts(metricQ({ filters: { Gender: ["Female"], Age: ["18 to 24 years"], Region: ["Otago"] } }));
    expect(f.reliability).toBe("too few people");
    expect(words(templateSummary(f))).toMatch(/Too few people in this group were surveyed to tell/);
  });
});

describe("summary template", () => {
  const cases: [string, SummaryQuery][] = [
    ["awareness, all buyers", metricQ({ view: { kind: "metric", metric: "PROMPTED_AWARENESS" } })],
    ["consideration in Auckland", metricQ({ filters: { Region: ["Auckland"] } })],
    ["your full funnel", funnelQ("tesla")],
    ["BYD's full funnel", funnelQ("byd")],
    ["three months, three brands", metricQ({ start: 9, brand_ids: ["tesla", "byd", "kia"] })],
  ];
  it.each(cases)("%s: whole numbers, plain words, and a real change only where the facts say so", (_name, q) => {
    const f = summaryFacts(q);
    const ps = templateSummary(f);
    const text = words(ps);
    expect(ps.length).toBeGreaterThanOrEqual(2);
    expect(ps.length).toBeLessThanOrEqual(4);
    expect(text).not.toMatch(/\d\.\d|p-value|significan|sample|RELIABLE|DIRECTIONAL|conversion|\breach\b/i);
    expect(text).toMatch(/^From (December 2025|September 2026) to November 2026, among /);
    // A model's write-up is held to the same numbers, so the template passes its own check.
    expect(checkWriting(ps.join("\n\n"), f)).toEqual(ps);
    const anyReal = f.view === "metric" ? f.yours.real || f.competitor_moves.length > 0 : f.stages.some((s) => s.real);
    expect(/\breal change/.test(text)).toBe(anyReal);
  });

  it("writes for your team: your brand is 'you', a competitor is named", () => {
    const auckland = words(templateSummary(summaryFacts(metricQ({ filters: { Region: ["Auckland"] } }))));
    expect(auckland).toMatch(/^From December 2025 to November 2026, among people in Auckland, your consideration fell 9 points, from 25% to 16%: a real change\./);
    expect(auckland).toMatch(/The competitor average went from \d+% to \d+%, so you're \d+ points below it\./);
    expect(auckland).not.toMatch(/Tesla/);
    const byd = words(templateSummary(summaryFacts(funnelQ("byd"))));
    expect(byd).toMatch(/BYD's awareness rose 6 points/);
    expect(byd).toMatch(/Against you, BYD is ahead on consideration/);
  });

  it("numbers ranks", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd"]);
  });
});

describe("checking a model's write-up", () => {
  const f = summaryFacts(metricQ({ filters: { Region: ["Auckland"] } }));
  it("keeps paragraphs whose numbers all come from the facts", () => {
    expect(checkWriting("Your consideration fell **9 points**, to **16%**.\n\nThat's a real change.", f)).toEqual([
      "Your consideration fell **9 points**, to **16%**.", "That's a real change.",
    ]);
  });
  it("rejects a made-up or unrounded number, and statistics jargon", () => {
    expect(checkWriting("Your consideration fell 37 points.", f)).toBeNull();
    expect(checkWriting("Your consideration fell 9.4 points.", f)).toBeNull();
    expect(checkWriting("A statistically significant fall of 9 points.", f)).toBeNull();
    expect(checkWriting("", f)).toBeNull();
  });
});

describe("POST /summary", () => {
  const post = async (body: object) => {
    const res = await app.request(`${VIEW}/summary`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const BODY = { view: "metric", metric: "CONSIDERATION", start_period: "2025-12-01", end_period: "2026-11-01", smoothing: "3mo", filters: ["Region:Auckland"] };

  it("validates the view, its metric or brand, and the period", async () => {
    expect((await post({ ...BODY, metric: undefined })).body).toMatchObject({ error_code: "validation_failed", message: expect.stringMatching(/metric is required/) });
    expect((await post({ ...BODY, view: "full_funnel" })).body.message).toMatch(/brand_id is required/);
    expect((await post({ ...BODY, brand_ids: ["ford"] })).status).toBe(422);
    expect((await post({ ...BODY, start_period: "2026-11-01" })).body.message).toMatch(/start_period must be before end_period/);
    expect((await post({ ...BODY, smoothing: "13mo" })).body.error_code).toBe("invalid_smoothing_value");
    expect((await post({ ...BODY, filters: ["Planet:Mars"] })).body.error_code).toBe("invalid_filter_string");
  });

  it("writes the template when no model is set up", async () => {
    const { status, body } = await post(BODY);
    expect(status).toBe(200);
    expect(body).toMatchObject({ source: "template", fallback: "no_model", facts: { view: "metric", metric: "Consideration" } });
    expect(body.paragraphs.join(" ")).toMatch(/fell \*\*9 points\*\*/);
  });

  it("summarises a Full funnel for the brand shown", async () => {
    const { body } = await post({ view: "full_funnel", brand_id: "byd", start_period: "2025-12-01", end_period: "2026-11-01" });
    expect(body.facts).toMatchObject({ view: "full_funnel", brand: "BYD" });
    expect(body.paragraphs[0]).toMatch(/BYD's awareness/);
  });

  describe("with a model", () => {
    let requests: any[] = [];
    let reply = "";
    beforeEach(() => {
      delete process.env.FUNNEL_LAB_DISABLE_LLM;
      process.env.LLM_PROVIDER = "openrouter";
      process.env.OPENROUTER_API_KEY = "test";
      resetLimits();
      requests = [];
      setOpenRouterFetch((async (_u: string, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body)));
        const body = { model: "test-model", choices: [{ finish_reason: "stop", message: { content: reply } }] };
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch);
    });
    afterEach(() => {
      process.env.FUNNEL_LAB_DISABLE_LLM = "1";
      delete process.env.LLM_PROVIDER;
      delete process.env.OPENROUTER_API_KEY;
      delete process.env.MODEL_CALLS_PER_VISITOR_PER_HOUR;
      resetLimits();
    });

    it("has the model write it up from the facts alone", async () => {
      reply = "In Auckland your consideration fell **9 points**, to **16%**: a real change.\n\nYou're now **8th** of all 11 brands.";
      const { body } = await post(BODY);
      expect(body).toMatchObject({ source: "llm", model: "test-model" });
      expect(body.paragraphs).toEqual(["In Auckland your consideration fell **9 points**, to **16%**: a real change.", "You're now **8th** of all 11 brands."]);
      expect(requests).toHaveLength(1);
      const [system, user] = requests[0].messages;
      expect(system.content).toMatch(/Use ONLY the facts JSON/);
      expect(system.content).toMatch(/"You", "your" and "we" always mean Tesla/);
      expect(system.content).toMatch(/Call a change real only when its "real" field is true/);
      expect(JSON.parse(user.content.replace(/^Facts JSON:\n/, ""))).toEqual(body.facts);
    });

    it("falls back to the template when the model writes a number the facts don't hold", async () => {
      reply = "Your consideration fell 37 points.";
      const { body } = await post(BODY);
      expect(body).toMatchObject({ source: "template", fallback: "model_error" });
      expect(body.paragraphs[0]).toMatch(/fell \*\*9 points\*\*/);
    });

    it("uses the template, without calling the model, once the visitor is over their limit", async () => {
      process.env.MODEL_CALLS_PER_VISITOR_PER_HOUR = "0";
      reply = "Never sent.";
      const { body } = await post(BODY);
      expect(body).toMatchObject({ source: "template", fallback: "limit" });
      expect(requests).toHaveLength(0);
    });
  });
});
