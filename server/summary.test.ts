// The Timeline's Summarize: facts computed from the chart's own rolling averages, phrases written from
// them, a template that only calls real changes real, a model that can only arrange those phrases, and
// the endpoint with a fake model (OpenRouter, scripted like llm.test.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRANDS, LATEST_WAVE, WAVES, type BrandId } from "../lib/domain.ts";
import { twoProportionTest } from "../lib/stats.ts";
import { app } from "./app.ts";
import { resetLimits } from "./limits.ts";
import { setOpenRouterFetch } from "./llm.ts";
import {
  clearWritten, fillWriting, ordinal, phrases, summaryFacts, templateSummary, type FunnelFacts, type MetricFacts, type SummaryQuery,
} from "./summary.ts";

const VIEW = "/v2/labs/category-views/cv_new_cars_nz";
const ALL = BRANDS.map((b) => b.id) as BrandId[];
const YEAR = { start: 0, end: LATEST_WAVE, smoothing: 3 };
const metricQ = (o: Partial<SummaryQuery> = {}): SummaryQuery => ({ view: { kind: "metric", metric: "CONSIDERATION" }, brand_ids: ALL, filters: {}, ...YEAR, ...o });
const funnelQ = (brand_id: BrandId, o: Partial<SummaryQuery> = {}): SummaryQuery => ({ view: { kind: "full_funnel", brand_id }, brand_ids: ALL, filters: {}, ...YEAR, ...o });
const AUCKLAND = { Region: ["Auckland"] };
const THIN = { Gender: ["Female"], Region: ["Auckland"], Age: ["25 to 34 years"] };
const OTAGO_YOUNG_WOMEN = { Gender: ["Female"], Age: ["18 to 24 years"], Region: ["Otago"] };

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
  it("use the chart's first and last points, the chart's rounding, and its test for a real change", async () => {
    const f = summaryFacts(metricQ({ filters: AUCKLAND })) as MetricFacts;
    const pts = await chartPoints("CONSIDERATION", ["Region:Auckland"]);
    const at = (brand: string, wave: number) => pts.find((p) => p.brand_id === brand && p.period === WAVES[wave]);
    const [a, b] = [at("tesla", 0), at("tesla", LATEST_WAVE)];
    // The change is the exact difference, rounded, as the chart's badges show it.
    expect(f.yours).toMatchObject({ from: whole(a.value.percent), to: whole(b.value.percent), change: Math.round((b.value.percent - a.value.percent) * 100) });
    expect(f.yours.real).toBe(twoProportionTest(a.value.percent, a.precision.n_eff, b.value.percent, b.precision.n_eff).significant);
    expect(f.yours.real).toBe(true);
    expect(f.group).toBe("people in Auckland");
    expect(f.period).toEqual({ from: "December 2025", to: "November 2026", rolling_average_months: 3 });
  });

  it("round a competitor's change as the chart's badge does (BYD's consideration: ▲8, not 9)", async () => {
    const f = summaryFacts(metricQ()) as MetricFacts;
    const pts = (await chartPoints("CONSIDERATION")).filter((p) => p.brand_id === "byd");
    const badge = Math.round((pts.at(-1).value.percent - pts[0].value.percent) * 100);
    expect(f.competitor_moves.find((m) => m.brand === "BYD")!.change).toBe(badge);
    expect(badge).toBe(8);
  });

  it("rank among the brands shown, sharing a rank on a tie, and average the competitors", async () => {
    const f = summaryFacts(metricQ({ view: { kind: "metric", metric: "PROMPTED_AWARENESS" } })) as MetricFacts;
    const last = (await chartPoints("PROMPTED_AWARENESS")).filter((p) => p.period === WAVES[LATEST_WAVE]);
    const mine = whole(last.find((p) => p.brand_id === "tesla").value.percent);
    const higher = last.filter((p) => whole(p.value.percent) > mine).length;
    const tied = last.some((p) => p.brand_id !== "tesla" && whole(p.value.percent) === mine);
    expect(f.yours.rank_to).toEqual({ rank: higher + 1, tied });
    const rivals = last.filter((p) => p.brand_id !== "tesla");
    expect(f.competitor_average!.to).toBe(whole(rivals.reduce((s, p) => s + p.value.percent, 0) / rivals.length));
    expect(f.brands).toEqual({ count: 11, all: true });
    expect(f.competitor_moves.map((m) => m.brand)).toEqual(["Jaecoo", "BYD"]);
  });

  it("keep a metric to the Brands filter, always with your brand; rank a Full funnel among every brand", () => {
    expect((summaryFacts(metricQ({ brand_ids: ["byd", "kia"] })) as MetricFacts).brands).toEqual({ count: 3, all: false });
    const f = summaryFacts(funnelQ("tesla", { brand_ids: ["tesla", "byd"] })) as FunnelFacts;
    expect(f.brands).toEqual({ count: 11, all: true });
    expect(f.compared_with).toBe("the competitor average");
  });

  it("call nothing real when the first and last points share months of data", () => {
    const f = summaryFacts(metricQ({ start: LATEST_WAVE - 2 })) as MetricFacts;
    expect(f.changes_testable).toBe(false);
    expect(f.yours.real).toBe(false);
    expect(f.competitor_moves).toEqual([]);
    expect(words(templateSummary(f))).toMatch(/no change can be called real yet/);
  });

  it("for a Full funnel, compare your stages with the competitor average, and a competitor's with yours", () => {
    const mine = summaryFacts(funnelQ("tesla")) as FunnelFacts;
    expect(mine.stages.map((s) => s.stage)).toEqual(["Awareness", "Consideration", "Investigation", "Usage", "Preference"]);
    expect(mine.step).toMatchObject({ kind: "weakest", from_stage: "Investigation", to_stage: "Usage" });
    const byd = summaryFacts(funnelQ("byd")) as FunnelFacts;
    expect(byd).toMatchObject({ brand: "BYD", is_your_brand: false, compared_with: "your brand (Tesla)" });
    expect(byd.stages.map((s) => s.compared)).toEqual(mine.stages.map((s) => s.to));
    expect(byd.step!.rate).toBeLessThanOrEqual(100);
  });
});

describe("thin groups and no data", () => {
  it("say there are too few people to tell, call nothing real, and state no numbers or ranks (85 people)", () => {
    const f = summaryFacts(metricQ({ filters: THIN })) as MetricFacts;
    expect(f.reliability).toBe("too few people");
    expect(f.yours.real).toBe(false);
    expect(f.competitor_moves).toEqual([]);
    const text = words(templateSummary(f));
    expect(f.thin_months).toEqual(["December 2025", "November 2026"]);
    expect(text).toMatch(/too few people were surveyed in December 2025 and November 2026 to tell how your consideration moved\. To read this group, widen it/);
    expect(text).not.toMatch(/real change|\d+%|\d+(st|nd|rd|th)\b|points/);
  });

  it("never turn a handful of people into a real change (Kia, 18–24-year-old women in Otago)", () => {
    const f = summaryFacts(metricQ({ filters: OTAGO_YOUNG_WOMEN })) as MetricFacts;
    expect(f.competitor_moves).toEqual([]);
    expect(words(templateSummary(f))).not.toMatch(/Kia|real change/);
  });

  it("take reliability from the weaker month: the first point near the survey's start rests on fewer people", () => {
    // Wellington: December 2025 averages that month alone and is too thin; from May, every point averages three.
    const wellington = { Region: ["Wellington"] };
    const year = summaryFacts(metricQ({ filters: wellington }));
    expect(year).toMatchObject({ reliability: "too few people", thin_months: ["December 2025"] });
    // Only the first month is thin, so a shorter period is the fix.
    expect(words(templateSummary(year))).toMatch(/too few people were surveyed in December 2025 to tell how your consideration moved\. To compare, show a shorter period/);
    expect(summaryFacts(metricQ({ filters: wellington, start: 5 })).reliability).toBe("reliable");
  });

  it("say so when nobody was surveyed in a month, instead of reading empty months as 0%", () => {
    const f = summaryFacts(funnelQ("tesla", { filters: OTAGO_YOUNG_WOMEN, smoothing: 1 }));
    expect(f.no_data).toEqual(["November 2026"]);
    const ps = templateSummary(f);
    expect(ps).toHaveLength(1);
    expect(words(ps)).toMatch(/nobody in this group was surveyed in November 2026, so there's nothing to summarise yet/);
    expect(words(ps)).not.toMatch(/steady|level|rank|1st/);
  });
});

describe("summary template", () => {
  const cases: [string, SummaryQuery][] = [
    ["awareness, all buyers", metricQ({ view: { kind: "metric", metric: "PROMPTED_AWARENESS" } })],
    ["consideration in Auckland", metricQ({ filters: AUCKLAND })],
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
    expect(text).not.toMatch(/\d\.\d|p-value|significan|sample|RELIABLE|DIRECTIONAL|conversion|\breach\b|\{|\}/i);
    expect(text).toMatch(/^From (December 2025|September 2026) to November 2026, among /);
    const anyReal = f.view === "metric" ? f.yours.real || f.competitor_moves.length > 0 : f.stages.some((s) => s.real);
    expect(/\breal change/.test(text)).toBe(anyReal);
  });

  it("writes for your team: your brand is 'you', a competitor is named", () => {
    const auckland = words(templateSummary(summaryFacts(metricQ({ filters: AUCKLAND }))));
    expect(auckland).toMatch(/^From December 2025 to November 2026, among people in Auckland, your consideration fell \d+ points, from \d+% to \d+%: a real change\./);
    expect(auckland).toMatch(/The competitor average went from \d+% to \d+%, so you're \d+ points below it\./);
    expect(auckland).toMatch(/Use Why\? in the legend/);
    expect(auckland).not.toMatch(/Tesla/);
    const byd = words(templateSummary(summaryFacts(funnelQ("byd"))));
    expect(byd).toMatch(/BYD's awareness rose 6 points/);
    expect(byd).toMatch(/Against you, BYD is ahead on consideration/);
  });

  it("moves a rank only alongside a real change, so it never contradicts 'steady'", () => {
    const awareness = summaryFacts(metricQ({ view: { kind: "metric", metric: "PROMPTED_AWARENESS" } })) as MetricFacts;
    expect(awareness.yours.real).toBe(false);
    const text = words(templateSummary(awareness));
    expect(text).toMatch(/within normal ups and downs\. You're (joint )?\d+(st|nd|rd|th) of all 11 brands\./);
    expect(text).not.toMatch(/slipped|moved up/);
    expect(text).toMatch(/Your position is steady/);
  });

  it("numbers ranks", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd"]);
  });
});

describe("a model's write-up", () => {
  const p = phrases(summaryFacts(metricQ({ filters: AUCKLAND })));
  const good = "{period}, {group}, {yours_move}: {yours_verdict}. Meanwhile {yours_rank}.\n\n{average_move}, so {average_gap}.\n\n{suggestion}.";

  it("is filled in from the facts' own phrases", () => {
    const out = fillWriting(good, p)!;
    expect(out).toHaveLength(3);
    expect(out[0]).toBe(`F${p.period.slice(1)}, ${p.group}, ${p.yours_move}: ${p.yours_verdict}. Meanwhile ${p.yours_rank}.`);
    expect(out[1]).toMatch(/^The competitor average/);
  });

  // The review's probes: each states something the facts don't, so each is refused (and the template is used).
  it.each([
    ["swapped numbers", "{period}, {group}, your consideration fell 16 points, from 9% to 25%: {yours_verdict}."],
    ["the wrong direction", "{period}, {group}, {yours_verdict}: your consideration rose 9 points."],
    ["a change that isn't real", "{yours_move}: {yours_verdict}. Kia's consideration rose 3 points, a real change."],
    ["number words", "{period}, {group}, {yours_verdict}: it fell nine points, from twenty-five percent."],
    ["the wrong rank", "{yours_move}: {yours_verdict}. You're 1st of all 11 brands."],
    ["a claim with no fact behind it", "{yours_move}: {yours_verdict}.\n\nTesla is collapsing and you should sell."],
    ["a placeholder that doesn't exist", "{yours_move}: {yours_verdict}. {kia_move}."],
    ["leaving out whether it's real", "{period}, {group}, {yours_move}."],
    ["a link", "{yours_move}: {yours_verdict}. See [the data](https://example.com) {suggestion}."],
    ["a heading", "# Summary\n\n{yours_move}: {yours_verdict}."],
    ["bold of its own", "{yours_move}: **{yours_verdict}**."],
    ["a month", "{yours_move} since March: {yours_verdict}."],
    ["statistics words", "{yours_move}: {yours_verdict}, statistically speaking."],
    ["nothing", ""],
  ])("refuses %s", (_name, text) => {
    expect(fillWriting(text, p)).toBeNull();
  });

  it("must keep the small-group caveat when there is one", () => {
    const early = phrases(summaryFacts(metricQ({ filters: { Age: ["25 to 34 years"] } })));
    expect(early.reliability).toMatch(/early signal/);
    expect(fillWriting("{period}, {group}, {yours_move}: {yours_verdict}.", early)).toBeNull();
    expect(fillWriting("{period}, {group}, {yours_move}: {yours_verdict}. {reliability}.", early)).not.toBeNull();
  });
});

describe("POST /summary", () => {
  const post = async (body: object) => {
    const res = await app.request(`${VIEW}/summary`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const BODY = { view: "metric", metric: "CONSIDERATION", start_period: "2025-12-01", end_period: "2026-11-01", smoothing: "3mo", filters: ["Region:Auckland"] };
  afterEach(() => {
    delete process.env.SUMMARIES_PER_VISITOR_PER_HOUR;
    resetLimits();
  });

  it("validates the view, its metric or brand, and the period", async () => {
    expect((await post({ ...BODY, metric: undefined })).body).toMatchObject({ error_code: "validation_failed", message: expect.stringMatching(/metric is required/) });
    expect((await post({ ...BODY, view: "full_funnel" })).body.message).toMatch(/brand_id is required/);
    expect((await post({ ...BODY, brand_ids: ["ford"] })).status).toBe(422);
    expect((await post({ ...BODY, start_period: "2026-11-01" })).body.message).toMatch(/start_period must be before end_period/);
    expect((await post({ ...BODY, smoothing: "13mo" })).body.error_code).toBe("invalid_smoothing_value");
    expect((await post({ ...BODY, filters: ["Planet:Mars"] })).body.error_code).toBe("invalid_filter_string");
  });

  it("takes filters as strings or { name, value } objects, like the query endpoints", async () => {
    const { status, body } = await post({ ...BODY, filters: [{ name: "Region", value: "Auckland" }] });
    expect(status).toBe(200);
    expect(body.facts.group).toBe("people in Auckland");
  });

  it("writes the template when no model is set up", async () => {
    const { status, body } = await post(BODY);
    expect(status).toBe(200);
    expect(body).toMatchObject({ source: "template", fallback: "no_model", facts: { view: "metric", metric: "Consideration" } });
    expect(body.paragraphs.join(" ")).toMatch(/fell \*\*\d+ points\*\*/);
  });

  it("summarises a Full funnel for the brand shown, among every brand", async () => {
    const { body } = await post({ view: "full_funnel", brand_id: "byd", brand_ids: ["tesla", "byd"], start_period: "2025-12-01", end_period: "2026-11-01" });
    expect(body.facts).toMatchObject({ view: "full_funnel", brand: "BYD", brands: { count: 11, all: true } });
    expect(body.paragraphs[0]).toMatch(/\*\*BYD\*\*'s awareness/);
  });

  it("caps summaries per visitor", async () => {
    process.env.SUMMARIES_PER_VISITOR_PER_HOUR = "1";
    expect((await post(BODY)).status).toBe(200);
    const over = await post(BODY);
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ error_code: "rate_limited", message: expect.stringMatching(/1 summaries this hour/) });
  });

  describe("with a model", () => {
    let requests: any[] = [];
    let reply = "";
    beforeEach(() => {
      delete process.env.FUNNEL_LAB_DISABLE_LLM;
      process.env.LLM_PROVIDER = "openrouter";
      process.env.OPENROUTER_API_KEY = "test";
      resetLimits();
      clearWritten();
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

    it("has the model arrange the phrases, and fills in every fact itself", async () => {
      reply = "{period}, {group}, {yours_move}: {yours_verdict}.\n\nMeanwhile {yours_rank}.";
      const { body } = await post(BODY);
      expect(body).toMatchObject({ source: "llm", model: "test-model" });
      const p = phrases(body.facts);
      expect(body.paragraphs).toEqual([`F${p.period.slice(1)}, ${p.group}, ${p.yours_move}: ${p.yours_verdict}.`, `Meanwhile ${p.yours_rank}.`]);
      expect(requests).toHaveLength(1);
      const [system, user] = requests[0].messages;
      expect(system.content).toMatch(/Refer to a phrase ONLY by its placeholder/);
      expect(system.content).toMatch(/Never type a number/);
      expect(user.content).toMatch(/^PHRASES:\n\{period\}: from December 2025 to November 2026/);
    });

    it("reuses the write-up for the same facts, without another model call", async () => {
      reply = "{period}, {group}, {yours_move}: {yours_verdict}.";
      process.env.MODEL_CALLS_PER_VISITOR_PER_HOUR = "1";
      const first = await post(BODY);
      const again = await post(BODY);
      expect(first.body.source).toBe("llm");
      expect(again.body).toMatchObject({ source: "llm", paragraphs: first.body.paragraphs });
      expect(requests).toHaveLength(1);
    });

    it("falls back to the template when the model states a fact itself", async () => {
      reply = "{period}, {group}, your consideration fell 37 points: {yours_verdict}.";
      const { body } = await post(BODY);
      expect(body).toMatchObject({ source: "template", fallback: "model_error" });
      expect(body.paragraphs[0]).toMatch(/fell \*\*\d+ points\*\*, from/);
    });

    it("doesn't call the model for a group too thin to say anything about", async () => {
      reply = "{yours_move}.";
      const { body } = await post({ ...BODY, filters: ["Gender:Female", "Region:Auckland", "Age:25 to 34 years"] });
      expect(body.source).toBe("template");
      expect(requests).toHaveLength(0);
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
