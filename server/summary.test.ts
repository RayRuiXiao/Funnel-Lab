// The Timeline's Summarize, as the summarize_trend tool Ask AI runs for it: facts computed from the
// chart's own rolling averages, a ready-made summary that only calls real changes real, and a thin
// group that comes back with no values at all.
import { describe, expect, it } from "vitest";
import { BRANDS, LATEST_WAVE, LATEST_YEAR_START as Y, WAVES, type BrandId } from "../lib/domain.ts";
import { twoProportionTest } from "../lib/stats.ts";
import { app } from "./app.ts";
import { ordinal, summaryFacts, templateSummary, type FunnelFacts, type MetricFacts, type SummaryQuery } from "./summary.ts";
import { TOOLS, runTool } from "./tools.ts";

const ALL = BRANDS.map((b) => b.id) as BrandId[];
// The Timeline's default: the latest 12 months, Dec 2025 – Nov 2026 (the survey starts a year earlier, at wave 0).
const YEAR = { start: Y, end: LATEST_WAVE, smoothing: 3 };
/** The survey's first year, Dec 2024 – Nov 2025: its first points average fewer months. */
const FIRST_YEAR = { start: 0, end: Y - 1 };
const metricQ = (o: Partial<SummaryQuery> = {}): SummaryQuery => ({ view: { kind: "metric", metric: "CONSIDERATION" }, brand_ids: ALL, filters: {}, ...YEAR, ...o });
const funnelQ = (brand_id: BrandId, o: Partial<SummaryQuery> = {}): SummaryQuery => ({ view: { kind: "full_funnel", brand_id }, brand_ids: ALL, filters: {}, ...YEAR, ...o });
const AUCKLAND = { Region: ["Auckland"] };
const THIN = { Gender: ["Female"], Region: ["Auckland"], Age: ["25 to 34 years"] };
const OTAGO_YOUNG_WOMEN = { Gender: ["Female"], Age: ["18 to 24 years"], Region: ["Otago"] };

/** The chart's points: the funnel endpoint with the same span and rolling average. */
async function chartPoints(metric: string, filters: string[] = []) {
  const qs = new URLSearchParams({
    start_period: WAVES[Y], end_period: WAVES[LATEST_WAVE], smoothing: "3mo", metrics: JSON.stringify([metric]),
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
    const [a, b] = [at("tesla", Y), at("tesla", LATEST_WAVE)];
    // The change is the exact difference, rounded, as the chart's badges show it.
    expect(f.yours).toMatchObject({ from: whole(a.value.percent), to: whole(b.value.percent), change: Math.round((b.value.percent - a.value.percent) * 100) });
    expect(f.yours.real).toBe(twoProportionTest(a.value.percent, a.precision.n_eff, b.value.percent, b.precision.n_eff).significant);
    expect(f.yours.real).toBe(true);
    expect(f.group).toBe("people in Auckland");
    expect(f.period).toEqual({ from: "December 2025", to: "November 2026", rolling_average_months: 3 });
  });

  it("round a competitor's change as the chart's badge does (BYD's consideration: ▲9)", async () => {
    const f = summaryFacts(metricQ()) as MetricFacts;
    const pts = (await chartPoints("CONSIDERATION")).filter((p) => p.brand_id === "byd");
    const badge = Math.round((pts.at(-1).value.percent - pts[0].value.percent) * 100);
    expect(f.competitor_moves.find((m) => m.brand === "BYD")!.change).toBe(badge);
    expect(badge).toBe(9);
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
    // Wellington over the survey's first year: December 2024 averages that month alone and is too thin; from
    // May 2025, every point averages three. (The dashboard's year, from December 2025, averages three throughout.)
    const wellington = { Region: ["Wellington"] };
    expect(summaryFacts(metricQ({ filters: wellington })).reliability).toBe("reliable");
    const year = summaryFacts(metricQ({ filters: wellington, ...FIRST_YEAR }));
    expect(year).toMatchObject({ reliability: "too few people", thin_months: ["December 2024"] });
    // Only the first month is thin, so a shorter period is the fix.
    // The reliability chip reads the last month (Reliable here), so the advice doesn't point to it.
    const advice = words(templateSummary(year));
    expect(advice).toMatch(/too few people were surveyed in December 2024 to tell how your consideration moved\. To compare, show a shorter period that starts later, or widen the group\.$/);
    expect(advice).not.toMatch(/reliability chip/);
    expect(summaryFacts(metricQ({ filters: wellington, ...FIRST_YEAR, start: 5 })).reliability).toBe("reliable");
  });

  it("names the period and the group for a thin Full funnel too", () => {
    const kia = templateSummary(summaryFacts(funnelQ("kia", { filters: { Region: ["Wellington"] }, ...FIRST_YEAR })));
    expect(words(kia)).toMatch(/^From December 2024 to November 2025, among people in Wellington, too few people were surveyed in December 2024 to tell how Kia's funnel moved\./);
  });

  it("say so when nobody was surveyed in a month, instead of reading empty months as 0%", () => {
    const f = summaryFacts(funnelQ("tesla", { filters: OTAGO_YOUNG_WOMEN, smoothing: 1 }));
    expect(f.no_data).toEqual(["November 2026"]);
    const ps = templateSummary(f);
    expect(ps).toHaveLength(1);
    expect(words(ps)).toMatch(/among 18–24-year-old women in Otago, nobody was surveyed in November 2026, so there's nothing to summarise yet/);
    expect(words(ps)).not.toMatch(/steady|level|rank|1st/);
  });
});

describe("summary template", () => {
  const cases: [string, SummaryQuery][] = [
    ["awareness, all buyers", metricQ({ view: { kind: "metric", metric: "PROMPTED_AWARENESS" } })],
    ["consideration in Auckland", metricQ({ filters: AUCKLAND })],
    ["your full funnel", funnelQ("tesla")],
    ["BYD's full funnel", funnelQ("byd")],
    ["three months, three brands", metricQ({ start: LATEST_WAVE - 2, brand_ids: ["tesla", "byd", "kia"] })],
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
    expect(auckland).toMatch(/The competitor average (went from \d+% to \d+%|held at \d+%), so you're \d+ points below it\./);
    expect(auckland).toMatch(/Use Why\? in the legend/);
    expect(auckland).not.toMatch(/Tesla/);
    const byd = words(templateSummary(summaryFacts(funnelQ("byd"))));
    expect(byd).toMatch(/BYD's awareness rose 8 points/);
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

describe("summarize_trend (the Summarize button's tool, for Ask AI and MCP)", () => {
  const def = TOOLS.find((t) => t.name === "summarize_trend")!;
  const run = (input: object) => runTool(def, input, { surface: "chat", pending: [] }) as Promise<any>;

  it("only says a change is yours alone when there's something to compare it with", async () => {
    const period = { show: "CONSIDERATION", start_period: "2025-12-01", end_period: "2026-11-01", smoothing: "3mo" };
    // One competitor that fell too (Honda, in Auckland): no competitor average, but its real fall counts as the market moving.
    const pair = await run({ ...period, filters: ["Region:Auckland"], brand_ids: ["tesla", "honda"] });
    expect(pair.summary).toMatch(/Competitors fell too/);
    expect(pair.summary).not.toMatch(/specific to you/);
    // No competitor shown: no claim either way, just where to look.
    const alone = await run({ ...period, brand_ids: ["tesla"] });
    expect(alone.summary).not.toMatch(/specific to you|your own|Competitors (fell|rose) too/);
    expect(alone.summary).toMatch(/Use Why\? in the legend/);
  });
  const AUCKLAND_YEAR = { show: "CONSIDERATION", filters: ["Region:Auckland"], start_period: "2025-12-01", end_period: "2026-11-01", smoothing: "3mo" };

  it("is read-only and offered on both surfaces", () => {
    expect(def.readOnly).toBe(true);
    expect(def.surfaces).toBeUndefined(); // so the MCP server lists it too (server/mcp.ts)
  });

  it("returns the facts for exactly the view asked about, with a ready-made summary that quotes them", async () => {
    const r = await run(AUCKLAND_YEAR);
    const f = summaryFacts(metricQ({ filters: AUCKLAND }));
    expect(r).toMatchObject({ ...f, how_to_use: expect.stringMatching(/call a change real only where the facts say real/) });
    expect(r.summary).toBe(templateSummary(f).join("\n\n").replace(/\*\*/g, ""));
    expect(r.summary).toMatch(/^From December 2025 to November 2026, among people in Auckland, your consideration fell \d+ points, from \d+% to \d+%: a real change\./);
  });

  it("keeps a metric to the brands shown, and ranks a Full funnel among every brand", async () => {
    const three = await run({ ...AUCKLAND_YEAR, brand_ids: ["tesla", "byd", "kia"] });
    expect(three.brands).toEqual({ count: 3, all: false });
    const byd = await run({ show: "FULL_FUNNEL", brand_id: "byd", brand_ids: ["tesla"], start_period: "2025-12-01", end_period: "2026-11-01" });
    expect(byd).toMatchObject({ view: "full_funnel", brand: "BYD", brands: { count: 11, all: true } });
    expect(byd.summary).toMatch(/BYD's awareness rose 8 points/);
  });

  it("defaults to a 12-month chart ending with the latest month", async () => {
    expect((await run({ show: "USAGE" })).period).toEqual({ from: "December 2025", to: "November 2026", rolling_average_months: 3 });
    expect((await run({ show: "USAGE", end_period: "2026-06-01" })).period.from).toBe("July 2025"); // 12 months, reaching into the earlier year
  });

  it("gives a thin group no values at all: too few people to tell, with the period, the group and the fix", async () => {
    const r = await run({ show: "CONSIDERATION", filters: ["Gender:Female", "Region:Auckland", "Age:25 to 34 years"] });
    expect(Object.keys(r).sort()).toEqual(["group", "how_to_use", "metric", "no_data", "period", "reliability", "summary", "thin_months", "view"]);
    expect(r).toMatchObject({ reliability: "too few people", how_to_use: expect.stringMatching(/too few people to tell/) });
    expect(r.summary).toMatch(/^From December 2025 to November 2026, among 25–34-year-old women in Auckland, too few people were surveyed/);
    expect(JSON.stringify(r)).not.toMatch(/real change"|\d+%|"(from|to|change|rank)":\s*\d/);
    // A thin Full funnel names its period and group too.
    const kia = await run({ show: "FULL_FUNNEL", brand_id: "kia", filters: ["Region:Wellington"], start_period: "2024-12-01", end_period: "2025-11-01" });
    expect(kia).toMatchObject({ view: "full_funnel", brand: "Kia", reliability: "too few people" });
    expect(kia.summary).toMatch(/^From December 2024 to November 2025, among people in Wellington, too few people were surveyed in December 2024 to tell how Kia's funnel moved\./);
    expect(kia.stages).toBeUndefined();
  });

  it("says so when nobody was surveyed, with no values", async () => {
    const r = await run({ show: "FULL_FUNNEL", filters: ["Gender:Female", "Age:18 to 24 years", "Region:Otago"], smoothing: "1mo" });
    expect(r).toMatchObject({ no_data: ["November 2026"], summary: expect.stringMatching(/nobody was surveyed in November 2026/) });
    expect(r.stages).toBeUndefined();
  });

  it("explains bad input in words the model can fix", async () => {
    expect(await run({ ...AUCKLAND_YEAR, start_period: "2026-11-01" })).toMatchObject({ error: "validation_failed", message: expect.stringMatching(/one month has no change/) });
    expect(await run({ ...AUCKLAND_YEAR, show: "LOYALTY" })).toMatchObject({ error: "invalid_input" });
    expect(await run({ ...AUCKLAND_YEAR, smoothing: "13mo" })).toMatchObject({ error: "invalid_smoothing_value" });
    expect(await run({ ...AUCKLAND_YEAR, filters: ["Planet:Mars"] })).toMatchObject({ error: "invalid_filter_string" });
  });
});
