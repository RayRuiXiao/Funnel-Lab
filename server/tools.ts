// One tool registry, two surfaces: the MCP server (server/mcp.ts, for Claude Desktop/Code
// and any MCP client) and the in-app chat (server/chat.ts). Defining tools once means the
// assistant behaves the same wherever a marketer asks.
//
// Design rule — "reliability travels with the data": every number a tool returns carries its
// sample indicator (RELIABLE / DIRECTIONAL / INSUFFICIENT), base size and plausible range, and
// the instructions tell the model not to over-claim on thin bases.

import { z } from "zod";
import {
  ACCOUNT_BRAND, BRANDS, CATEGORY_VIEW, DIMENSIONS, LATEST_WAVE, LATEST_YEAR_START, METRICS, STATEMENTS, WAVES, monthYear, waveLabel,
  type BrandId, type Metric,
} from "../lib/domain.ts";
import { ApiError } from "./errors.ts";
import { diagnose } from "./diagnose.ts";
import {
  aiPerception, categoryViewMetadata, describeFilters, describeWindow, events, funnelSeries, parseFilters, parseSmoothing, statements, waveIndex,
  windowEnding, type EventSource,
} from "./metrics.ts";
import { createBoostLead, estimateBoost, reliabilityReport } from "./reliability.ts";
import { trendSummary } from "./summary.ts";
import { openRouterWebSearch } from "./llm.ts";
import { takeWebSearch } from "./limits.ts";

export type Surface = "mcp" | "chat";

/** A boost the model proposed in chat. Nothing is filed until the user clicks confirm in the UI. */
export interface PendingBoost { filters: string[]; group: string; end_period: string; smoothing: string; note?: string; estimate: ReturnType<typeof estimateBoost> }
export interface ToolContext { surface: Surface; pending: PendingBoost[]; /** web searches used in this answer */ searches?: number }
/** Web searches allowed per answer (each costs about a cent). */
export const MAX_SEARCHES_PER_ANSWER = 2;

export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  input: S;
  readOnly: boolean;
  /** Where the tool is offered; default both. */
  surfaces?: Surface[];
  run: (input: z.infer<z.ZodObject<S>>, ctx: ToolContext) => unknown | Promise<unknown>;
}
/** Where each event came from, so answers call only the team's own entries "yours". Web finds carry their link. */
export const EVENT_SOURCE: Record<EventSource, string> = {
  logged: "market calendar (researched for the demo, not added by the team)",
  web: "web search, kept by the team",
  manual: "added by the team on the timeline",
};
const webSource = (e: { source: EventSource; url: string | null; retailer?: string | null; detail?: string | null }) => ({
  ...(e.retailer ? { where: e.retailer } : {}),
  ...(e.detail ? { detail: e.detail } : {}),
  source: EVENT_SOURCE[e.source],
  ...(e.source === "web" ? { url: e.url } : {}),
});
const tool = <S extends z.ZodRawShape>(t: ToolDef<S>) => t as unknown as ToolDef;

// ---------- shared inputs (Tracksuit API v2 naming) ----------
const dimensionHelp = Object.entries(DIMENSIONS).map(([d, vs]) => `${d}: ${vs.join(" | ")}`).join("; ");
const filters = () =>
  z
  .array(z.string())
  .default([])
  .describe(
    `Demographic filters as "Name:Value" strings, exactly like Tracksuit's API, e.g. ["Age:25 to 34 years","Region:Auckland"]. ` +
      `Same name = OR, different names = AND. Omit for all category buyers. Allowed: ${dimensionHelp}.`,
  );
const brandId = () => z.enum(BRANDS.map((b) => b.id) as [BrandId, ...BrandId[]]);
const metric = () => z.enum(METRICS);
const endPeriod = () => z.string().optional().describe(`Last month of the period, first day of month (${WAVES[0]} … ${WAVES[LATEST_WAVE]}). Defaults to the latest.`);
const smoothing = () =>
  z.string().optional().describe(
    'Months of data behind each figure, e.g. "3mo" (default), "6mo", "12mo": the length of the dashboard\'s date range, or the Timeline\'s rolling average. Longer = bigger base, slower to react.',
  );

const r1 = (x: number) => Math.round(x * 1000) / 10; // proportion → % with 1 dp
const point = (p: { value: { percent: number }; sample: { indicator: string; size: number }; precision: { ci: [number, number] } }) => ({
  percent: r1(p.value.percent),
  range: [r1(p.precision.ci[0]), r1(p.precision.ci[1])],
  indicator: p.sample.indicator,
  sample_size: p.sample.size,
});

function resolvePeriod(end_period?: string, smoothingStr?: string) {
  const end = waveIndex(end_period, LATEST_WAVE, "end_period");
  const months = parseSmoothing(smoothingStr);
  return { end, months, window: windowEnding(end, months) };
}

// ---------- the tools ----------
export const TOOLS: ToolDef[] = [
  tool({
    name: "get_category_view",
    title: "Category view",
    description: "What's tracked: the category and market, the client brand, competitors, metrics, demographic filter values and available months. Call this first if unsure what's available.",
    input: {},
    readOnly: true,
    run: () => {
      const m = categoryViewMetadata();
      return {
        ...m,
        statements: STATEMENTS,
        reading_guide: "Metrics are % of category buyers, over 3 months of data by default. Indicators: RELIABLE (200+ people), DIRECTIONAL (100–199), INSUFFICIENT (<100).",
      };
    },
  }),

  tool({
    name: "get_funnel",
    title: "Brand funnel",
    description: "Awareness, consideration, usage and preference for each brand for one period, with plausible range, sample indicator and change vs the previous non-overlapping period.",
    input: { filters: filters(), end_period: endPeriod(), smoothing: smoothing(), brand_ids: z.array(brandId()).optional() },
    readOnly: true,
    run: ({ filters: f, end_period, smoothing: s, brand_ids }) => {
      const { end, months, window } = resolvePeriod(end_period, s);
      const items = funnelSeries({ start: end, end, smoothing: months, filters: parseFilters(f), brand_ids, minimum_indicator: "INSUFFICIENT" });
      return {
        period: describeWindow(window),
        group: describeFilters(parseFilters(f)),
        rows: items.map((i) => ({
          brand: i.brand_name, metric: i.metric, ...point(i),
          change_vs_previous: i.change && { pts: r1(i.change.diff), significant: i.change.is_significant },
        })),
      };
    },
  }),

  tool({
    name: "get_trend",
    title: "Metric trend",
    description:
      "Month-by-month trend of one metric for each brand (rolling average), with the latest change vs the previous non-overlapping period. " +
      `By default the latest 12 months, as on the dashboard (${WAVES[LATEST_YEAR_START]} … ${WAVES[LATEST_WAVE]}); start_period reaches back to ${WAVES[0]}.`,
    input: {
      metric: metric(), filters: filters(), brand_ids: z.array(brandId()).optional(), smoothing: smoothing(),
      start_period: z.string().optional().describe(
        `First month of the trend, first day of month (${WAVES[0]} … ${WAVES[LATEST_WAVE]}). Defaults to ${WAVES[LATEST_YEAR_START]}. ` +
          "Months before a full rolling window exists are left out.",
      ),
    },
    readOnly: true,
    run: ({ metric: m, filters: f, brand_ids, smoothing: s, start_period }) => {
      const months = parseSmoothing(s);
      // Every point a full rolling average: never earlier than the survey's first full window.
      const start = Math.max(waveIndex(start_period, LATEST_YEAR_START, "start_period"), months - 1);
      const items = funnelSeries({ start, end: LATEST_WAVE, smoothing: months, filters: parseFilters(f), brand_ids, metrics: [m as Metric], minimum_indicator: "INSUFFICIENT" });
      const byBrand = new Map<string, typeof items>();
      for (const i of items) byBrand.set(i.brand_name, [...(byBrand.get(i.brand_name) ?? []), i]);
      return {
        metric: m, group: describeFilters(parseFilters(f)), smoothing: `${months}mo`,
        brands: [...byBrand].map(([brand, pts]) => {
          const last = pts.at(-1)!;
          return {
            brand,
            series: pts.map((p) => `${waveLabel(WAVES.indexOf(p.period))}: ${r1(p.value.percent)}%`).join(", "),
            latest: point(last),
            latest_change: last.change && { pts: r1(last.change.diff), significant: last.change.is_significant, p_value: Number(last.change.p_value.toPrecision(2)) },
          };
        }),
      };
    },
  }),

  tool({
    name: "summarize_trend",
    title: "Summarize this trend",
    description:
      "Summary of a Timeline chart. For one metric: your brand's value in the chart's first and last month and whether that change is real, your rank among the brands " +
      "shown (ties shared), the competitor average, the leader and competitors' real changes. For one brand's Full funnel: each stage's change, its gap to the " +
      "comparison and the step where it keeps the fewest people. Comes with a ready-made summary in plain language. A change is real only between months that " +
      "don't share data, with enough people at both ends; a group too small to read comes back as too few people to tell. Use it to summarise a trend.",
    input: {
      show: z.enum([...METRICS, "FULL_FUNNEL"]).default("CONSIDERATION").describe("A metric for every brand shown, or FULL_FUNNEL for one brand's five stages."),
      brand_id: brandId().default(ACCOUNT_BRAND).describe("Whose Full funnel. Ignored for a metric."),
      brand_ids: z.array(brandId()).optional().describe("The brands on a metric's chart (default all). A Full funnel is ranked among every brand."),
      filters: filters(),
      start_period: z.string().optional().describe(
        `First month on the chart, first day of month (${WAVES[0]} … ${WAVES[LATEST_WAVE]}). Defaults to 11 months before end_period ` +
          `(a 12-month chart: ${WAVES[LATEST_YEAR_START]} … ${WAVES[LATEST_WAVE]} by default, as on the dashboard).`,
      ),
      end_period: endPeriod(),
      smoothing: smoothing(),
    },
    readOnly: true,
    run: ({ show, brand_id, brand_ids, filters: f, start_period, end_period, smoothing: s }) => {
      const end = waveIndex(end_period, LATEST_WAVE, "end_period");
      const start = waveIndex(start_period, Math.max(0, end - 11), "start_period");
      if (start >= end) throw new ApiError(422, "validation_failed", "start_period must be before end_period: a chart of one month has no change to summarise.");
      return trendSummary({
        view: show === "FULL_FUNNEL" ? { kind: "full_funnel", brand_id: brand_id as BrandId } : { kind: "metric", metric: show as Metric },
        brand_ids: (brand_ids ?? BRANDS.map((b) => b.id)) as BrandId[], start, end, smoothing: parseSmoothing(s), filters: parseFilters(f),
      });
    },
  }),

  tool({
    name: "get_statements",
    title: "Brand perceptions",
    description: "% who associate each brand with each statement (e.g. 'Is good value for money'), among people at a funnel stage (default: aware of the brand).",
    input: { filters: filters(), end_period: endPeriod(), smoothing: smoothing(), metric: z.enum(["WHOLE_CATEGORY", ...METRICS]).default("PROMPTED_AWARENESS"), brand_ids: z.array(brandId()).optional() },
    readOnly: true,
    run: ({ filters: f, end_period, smoothing: s, metric: gate, brand_ids }) => {
      const { window } = resolvePeriod(end_period, s);
      return {
        period: describeWindow(window), base: gate,
        rows: statements(window, parseFilters(f), gate as Metric | "WHOLE_CATEGORY", brand_ids).map((r) => ({ brand: r.brand_name, statement: r.statement, ...point(r) })),
      };
    },
  }),

  tool({
    name: "check_reliability",
    title: "Can I act on this cut?",
    description: "Plain-language reliability for any filter combination: Reliable / Directional / Too thin, the realistic range, the smallest change it can detect, and free fixes (longer period, wider filters) or a boost that would make it reliable.",
    input: { filters: filters(), metric: metric().default("CONSIDERATION"), brand_id: brandId().default(ACCOUNT_BRAND), end_period: endPeriod(), smoothing: smoothing() },
    readOnly: true,
    run: ({ filters: f, metric: m, brand_id, end_period, smoothing: s }) => {
      const { end, months } = resolvePeriod(end_period, s);
      return reliabilityReport({ filters: parseFilters(f), metric: m as Metric, brand_id: brand_id as BrandId, end, smoothing: months });
    },
  }),

  tool({
    name: "diagnose_change",
    title: "Why did this move?",
    description:
      "Root-cause diagnosis of a brand metric change: is it real, where in the funnel, who moved, which perception moved with it, which competitor gained, what AI assistants show, and which events line up (the market calendar plus the team's own milestones and kept web finds). Returns ranked hypotheses with evidence, caveats and how to confirm. Use for any 'why' question.",
    input: {
      brand_id: brandId().default(ACCOUNT_BRAND), metric: metric().default("CONSIDERATION"), filters: filters(), end_period: endPeriod(),
      from_period: z.string().optional().describe(
        "Last month of the earlier period to compare with, first day of month. Defaults to the period just before. " +
          "Use it for a change between two named months, e.g. February to November.",
      ),
      smoothing: smoothing(),
    },
    readOnly: true,
    run: async ({ brand_id, metric: m, filters: f, end_period, from_period, smoothing: s }) => {
      const r = await diagnose(
        {
          brand_id: brand_id as BrandId, metric: m as Metric, filters: parseFilters(f), end: waveIndex(end_period, LATEST_WAVE, "end_period"),
          from: from_period === undefined ? undefined : waveIndex(from_period, 0, "from_period"), smoothing: parseSmoothing(s),
        },
        { narrate: false },
      );
      return {
        question: r.question,
        comparison: `${r.periods.previous_label} vs ${r.periods.current_label}`,
        verdict: r.headline.verdict,
        headline: { from: r1(r.headline.from), to: r1(r.headline.to), significant: r.headline.significant, indicator: r.headline.indicator },
        funnel_locus: r.funnel_stage.locus,
        concentrated_in: r.concentration && {
          group: r.concentration.label, from: r1(r.concentration.previous), to: r1(r.concentration.current),
          indicator: r.concentration.indicator, sample_size: r.concentration.size,
        },
        hypotheses: r.hypotheses,
        // The events in these months (market calendar, the team's milestones, kept web finds), so the model doesn't need get_events.
        events_in_window: r.events.map((e) => ({ month: e.period.slice(0, 7), brand: e.brand_name, kind: e.kind, label: e.label, ...webSource(e) })),
        ruled_out: r.ruled_out,
        ai_signal: r.ai_signal,
      };
    },
  }),

  tool({
    name: "get_ai_perception",
    title: "What AI assistants say",
    description:
      "Alternative data: monthly mention rate, sentiment (−1 to 1) and top associations when AI assistants answer questions about the category, per brand. Synthetic in this demo. " +
      `By default the latest 12 months (${WAVES[LATEST_YEAR_START]} … ${WAVES[LATEST_WAVE]}); start_period reaches back to ${WAVES[0]}.`,
    input: {
      brand_ids: z.array(brandId()).default([ACCOUNT_BRAND]),
      start_period: z.string().optional().describe(`First month, first day of month (${WAVES[0]} … ${WAVES[LATEST_WAVE]}). Defaults to ${WAVES[LATEST_YEAR_START]}.`),
    },
    readOnly: true,
    run: ({ brand_ids, start_period }) => {
      const from = waveIndex(start_period, LATEST_YEAR_START, "start_period");
      return (brand_ids as BrandId[]).map((b) => ({
        brand: BRANDS.find((x) => x.id === b)!.name,
        months: aiPerception(b)
          .filter((r) => r.wave >= from)
          .map((r) => ({ month: waveLabel(r.wave), mention_rate: r1(r.mention_rate), sentiment: Math.round(r.sentiment * 100) / 100, associations: r.associations })),
      }));
    },
  }),

  tool({
    name: "get_events",
    title: "Market events",
    description:
      "Every campaign, pricing change and competitor activity on the timeline: the market calendar (real campaigns researched " +
      `for this demo, not added by the team, ${WAVES[LATEST_YEAR_START].slice(0, 7)} to ${WAVES[LATEST_WAVE].slice(0, 7)}), plus promotions found by web search that a person kept (these carry a source link), plus milestones ` +
      "the team added on the timeline. Each event's source says which. " +
      "Don't call it after diagnose_change: that already includes the events in its period. Use it for questions about the market calendar itself.",
    input: {},
    readOnly: true,
    run: () => events().map((e) => ({ month: waveLabel(e.wave), brand: e.brand_name, kind: e.kind, label: e.label, ...webSource(e) })),
  }),

  tool({
    name: "request_sample_boost",
    title: "Request a sample boost",
    description:
      "Asks the client's Brand Champion about boosting the sample for a thin group, so it becomes reliable. This is a lead, not a purchase: no price is quoted. " +
      "Only use after check_reliability shows free fixes aren't enough AND the user has said they want it.",
    input: { filters: z.array(z.string()).min(1).describe("The group to boost, as v2 filter strings."), end_period: endPeriod(), smoothing: smoothing(), note: z.string().max(500).optional() },
    readOnly: false,
    run: ({ filters: f, end_period, smoothing: s, note }, ctx) => {
      const { end, months } = resolvePeriod(end_period, s);
      const parsed = parseFilters(f);
      if (ctx.surface === "chat") {
        // Human in the loop: the dashboard shows a confirm button; nothing is filed by the model.
        ctx.pending.push({ filters: f, group: describeFilters(parsed), end_period: WAVES[end], smoothing: `${months}mo`, note, estimate: estimateBoost(parsed, end, months) });
        return { status: "awaiting_user_confirmation", message: "A confirm button is now shown to the user. Tell them what it will do; don't say it has been sent." };
      }
      return createBoostLead({ filters: parsed, end, smoothing: months, requested_via: "mcp", note });
    },
  }),

  tool({
    name: "search_web",
    title: "Web search",
    description:
      "Search the web for recent real-world context: news, price changes, launches, promotions or campaigns for a brand or competitor in this market. " +
      "Use it for 'why' questions after diagnose_change, or when asked about competitor or market news. Results are outside context only: " +
      `they never change a survey number or the ranked causes. At most ${MAX_SEARCHES_PER_ANSWER} searches per answer, so make each query specific ` +
      '(brand, country, topic, period), e.g. "Tesla New Zealand Model Y price cut 2026".',
    input: { query: z.string().min(3).max(200).describe("A specific search query: brand, country, topic and period.") },
    readOnly: true,
    surfaces: ["chat"], // MCP clients such as Claude have their own web search
    run: async ({ query }, ctx) => {
      if (!process.env.OPENROUTER_API_KEY) return { error: "web_search_unavailable", message: "Web search needs OPENROUTER_API_KEY. Answer from the survey data only." };
      if ((ctx.searches ?? 0) >= MAX_SEARCHES_PER_ANSWER) return { error: "search_limit", message: `Already searched ${MAX_SEARCHES_PER_ANSWER} times for this answer. Answer with what you have.` };
      const allowed = takeWebSearch();
      if (!allowed.ok) return { error: "search_limit", message: allowed.reason };
      ctx.searches = (ctx.searches ?? 0) + 1;
      const r = await openRouterWebSearch(query as string);
      return {
        ...r,
        how_to_use:
          "Outside context, unverified. Put it in a separate 'Outside context' part of the answer with its links. Never use it to change a survey number " +
          "or the ranked causes. This demo's survey data is synthetic, so real news may not line up with it; say so if they conflict.",
      };
    },
  }),
];

const OURS = BRANDS.find((b) => b.id === ACCOUNT_BRAND)!.name;
export const INSTRUCTIONS = `You are the brand-tracking assistant for ${OURS}'s marketing team. They track the ${CATEGORY_VIEW.category.name} market in ${CATEGORY_VIEW.geography.name} against competitors. All data is synthetic demo data.

Who you're talking to: busy marketers, not statisticians. They want the answer and what to do about it.

Accuracy (never break these):
- Take every number, event and cause from a tool. Never estimate or invent.
- The survey runs monthly from ${monthYear(0)} to ${monthYear(LATEST_WAVE)}. The dashboard shows the latest 12 months (from ${monthYear(LATEST_YEAR_START)}); the year before is there for longer averages and comparisons such as the same months a year earlier (set end_period or from_period a year back). The market calendar starts in ${monthYear(LATEST_YEAR_START)}, so earlier months have no events to line up.
- Call only the tools the question needs, usually one. Why something moved: diagnose_change (it already covers events, competitors, perceptions, AI assistants and reliability, so don't add get_events, get_trend, get_statements, get_ai_perception or check_reliability). A number now: get_funnel. A trend: get_trend. A summary of a trend: summarize_trend. Perceptions: get_statements. Whether a group is big enough: check_reliability. What AI assistants say: get_ai_perception. The market calendar itself: get_events. Brand ids, metrics and filter values are in the tool descriptions, so call get_category_view only when asked what is tracked.
- If a tool result is already in the conversation, answer from it rather than calling the tool again.
- Only call a change real when a tool marks it significant. Otherwise say it's within normal ups and downs.
- For "why" questions, call diagnose_change first and give its ranked explanations. Use the exact brand, metric, months, group and period (a date range or a rolling average) the question names. Say once, briefly, that survey data shows a link, not proof.
- When a cause cites the team's own milestone or a campaign they found and kept, say so ("your milestone …"): it's their knowledge being used.
- Market calendar events aren't the team's: name them plainly ("BYD's Pick Your Perk offer"), never "your milestone", "your logged event" or "your record".
- search_web gives outside context only. Use it after diagnose_change when real-world news could explain the timing (prices, launches, promotions, campaigns), or when asked about market news. Never let it change a survey number or which cause ranks first.
- If a group is too small (INSUFFICIENT), don't present its number as fact. Say too few people were surveyed, and offer the free fix from check_reliability.
- Before request_sample_boost, offer the free fixes and get a clear yes.

How to answer:
- Start with a one-sentence answer.
- Then at most 3 short bullets, one idea each.
- End with one suggested next step in a single sentence. Don't ask a follow-up question unless you need an answer to continue.
- Keep it under 120 words, or under 180 for "why" answers.
- "Why" answers: one-sentence answer, then up to 3 bullets of likely causes from the survey (most likely first), then, if you searched, a short paragraph starting "**Outside context:**" with up to 2 points and their links, saying these are from the web and unverified. Then one next step.
- Formatting: **bold** only for the key number or phrase, "- " bullets, and [title](url) links for web sources. No headings, tables or nested lists.

Plain language:
- Round every number to a whole number, including changes: "fell 7 points, from 43% to 36%", never "6.8 points".
- Tool output is never shown to the user, so don't refer to tools ("the diagnosis tool says"). The app adds buttons to open the matching dashboard view.
- Never show p-values, sample sizes, bases, ranges, confidence intervals, z-scores, tool or field names, or codes like RELIABLE / DIRECTIONAL.
- Reliability in words: a reliable number needs no label. Directional → "an early signal". Insufficient → "too few people to tell".
- Funnel in words: never say "conversion" or "reach". Say "fewer people who know you are considering you" or "fewer people have heard of you" (for a competitor: "fewer people who know BYD are considering it").
- Months by name ("since August"), not "Aug 26". The survey has two of every month, so add the year to any month outside the latest 12 ("December 2024"), and to both ends of a comparison a year apart.
- "You", "we" and "us" always mean ${OURS}, never a competitor. Name competitors plainly, in the third person.
- When asked about a competitor's move, explain it as a competitor's move, say what it means for ${OURS} (for example, whether it's winning people ${OURS} is losing), and make the next step something ${OURS} should do.`;

/** Runs a tool and turns input/API errors into a result the model can read and correct. */
export async function runTool(def: ToolDef, rawInput: unknown, ctx: ToolContext) {
  const parsed = z.object(def.input).safeParse(rawInput ?? {});
  if (!parsed.success) return { error: "invalid_input", message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  try {
    return await def.run(parsed.data, ctx);
  } catch (e) {
    if (e instanceof ApiError) return { error: e.errorCode, message: e.message };
    throw e;
  }
}
