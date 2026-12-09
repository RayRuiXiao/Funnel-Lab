// Timeline "Summarize": a few short paragraphs about the trend on screen, like Tracksuit's Summary panel.
//
// Same rule as the diagnosis, held more strictly: the numbers decide what's true, and a model only
// arranges the words. This file computes the facts from the same rolling averages the chart draws
// (each line's value in the chart's first and last month, whether that change is real, the rank among
// the brands, the competitor average, and for a Full funnel the step between stages where the brand
// keeps the fewest people), then writes every factual phrase itself: "your consideration fell 9 points,
// from 25% to 16%", "a real change", "you're 8th of all 11 brands". The template arranges those phrases.
// A model may rearrange them and add connecting words, but it refers to each phrase by a placeholder
// and can't type a number, a rank, a brand or "real" itself (see fillWriting), so it can't state a wrong
// fact. The template is used when no model is set up, the visitor is over their limit, or the model's
// text breaks those rules.

import { ACCOUNT_BRAND, BRANDS, INDICATOR_RANK, METRICS, METRIC_LABEL, brandName, monthYear, plainGroup, type BrandId, type Filters, type Indicator, type Metric } from "../lib/domain.ts";
import { twoProportionTest } from "../lib/stats.ts";
import { writeUp } from "./llm.ts";
import { metricPoint, toFilterStrings, windowEnding, type Window } from "./metrics.ts";

export type SummaryView = { kind: "metric"; metric: Metric } | { kind: "full_funnel"; brand_id: BrandId };
export interface SummaryQuery {
  view: SummaryView;
  /** The Brands filter: the lines on a metric's chart. A Full funnel is ranked among every brand. */
  brand_ids: BrandId[];
  /** The chart's first and last month (indexes into WAVES) and its rolling average, in months. */
  start: number;
  end: number;
  smoothing: number;
  filters: Filters;
}

/**
 * A line's value in the chart's first and last month (whole percentages) and its change: the exact
 * difference, rounded, as the chart's badges and the diagnosis show it. `real` only when the change is
 * significant between windows that don't share months, and neither month rests on too few people.
 */
export interface Move { from: number; to: number; change: number; real: boolean }
/** A rank among the brands, shared when values (as shown, in whole percentages) tie. */
export interface Rank { rank: number; tied: boolean }

interface Common {
  your_brand: string;
  period: { from: string; to: string; rolling_average_months: number };
  /** Who the numbers are about: "all category buyers" or the filtered group. */
  group: string;
  /** How many brands the ranks are out of, and whether that's every brand tracked. */
  brands: { count: number; all: boolean };
  /** False when the first and last points share months of data: then no change can be tested. */
  changes_testable: boolean;
  /** How many people the weaker of the two months rests on, in words. "too few people": nothing is called real. */
  reliability: "reliable" | "early signal" | "too few people";
  /** The month(s) resting on too few people (under 100). */
  thin_months: string[];
  /** Months with nobody surveyed in this group: then there's nothing to summarise. */
  no_data: string[];
}
export interface MetricFacts extends Common {
  view: "metric";
  metric: string;
  yours: Move & { rank_from: Rank; rank_to: Rank };
  /** The mean of the competitors shown (two or more); `your_lead`: your last value minus it, rounded (negative: behind). */
  competitor_average: { from: number; to: number; change: number; your_lead: number } | null;
  /** The brand on top in the last month, when it isn't yours. */
  leader: { brand: string; value: number } | null;
  /** Competitors whose change is real, biggest first (at most three). */
  competitor_moves: { brand: string; change: number; to: number }[];
}
export interface FunnelFacts extends Common {
  view: "full_funnel";
  brand: string;
  is_your_brand: boolean;
  /** What each stage is compared with: the competitor average (your funnel) or your brand (a competitor's). */
  compared_with: string;
  stages: (Move & Rank & { stage: string; compared: number; gap: number })[];
  /** Of the people at one stage, the share who reach the next: the step furthest from the comparison. */
  step: { kind: "weakest" | "strongest"; from_stage: string; to_stage: string; rate: number; compared_rate: number } | null;
}
export type SummaryFacts = MetricFacts | FunnelFacts;

export interface Summary {
  /** "What we know": short paragraphs, key numbers in **bold**. */
  paragraphs: string[];
  source: "llm" | "template";
  model?: string;
  /** Why the template was used: no model set up, the visitor's model limit, or the model failed or broke the rules. */
  fallback?: "no_model" | "limit" | "model_error";
  facts: SummaryFacts;
}

const OURS = brandName(ACCOUNT_BRAND);
const whole = (x: number) => Math.round(x * 100);
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(xs.length, 1);
const INDICATOR_WORDS: Record<Indicator, Common["reliability"]> = { RELIABLE: "reliable", DIRECTIONAL: "early signal", INSUFFICIENT: "too few people" };
const ALL = BRANDS.map((b) => b.id) as BrandId[];

/** The facts behind the summary, from the same rolling averages the chart draws. */
export function summaryFacts(q: SummaryQuery): SummaryFacts {
  const first = windowEnding(q.start, q.smoothing);
  const last = windowEnding(q.end, q.smoothing);
  const point = (brand: BrandId, metric: Metric, w: Window) => metricPoint(brand, metric, w, q.filters);
  const value = (brand: BrandId, metric: Metric, w: Window) => point(brand, metric, w).value.percent;
  const focus = q.view.kind === "metric" ? ACCOUNT_BRAND : q.view.brand_id;
  // Everyone surveyed answers for every brand, so one brand's sample is the group's.
  const [sa, sb] = [point(focus, "PROMPTED_AWARENESS", first).sample, point(focus, "PROMPTED_AWARENESS", last).sample];
  const weaker = INDICATOR_RANK[sa.indicator] < INDICATOR_RANK[sb.indicator] ? sa.indicator : sb.indicator;
  const thin = weaker === "INSUFFICIENT";
  // Windows that share months share people, so a test between them would be invalid (as on the chart).
  const testable = q.end - q.start >= q.smoothing;
  const move = (brand: BrandId, metric: Metric): Move => {
    const a = point(brand, metric, first);
    const b = point(brand, metric, last);
    const t = twoProportionTest(a.value.percent, a.precision.n_eff, b.value.percent, b.precision.n_eff);
    const change = Math.round((b.value.percent - a.value.percent) * 100);
    return { from: whole(a.value.percent), to: whole(b.value.percent), change, real: testable && !thin && t.significant && change !== 0 };
  };
  const rankAmong = (pool: BrandId[], brand: BrandId, metric: Metric, w: Window): Rank => {
    const mine = whole(value(brand, metric, w));
    const others = pool.filter((b) => b !== brand).map((b) => whole(value(b, metric, w)));
    return { rank: 1 + others.filter((v) => v > mine).length, tied: others.includes(mine) };
  };
  const filters = toFilterStrings(q.filters);
  const pool = q.view.kind === "metric" ? [...new Set<BrandId>([ACCOUNT_BRAND, ...q.brand_ids])] : ALL;
  const common: Common = {
    your_brand: OURS,
    period: { from: monthYear(q.start), to: monthYear(q.end), rolling_average_months: q.smoothing },
    group: filters.length ? plainGroup(filters) : "all category buyers",
    brands: { count: pool.length, all: pool.length === BRANDS.length },
    changes_testable: testable,
    reliability: INDICATOR_WORDS[weaker],
    thin_months: [...new Set([sa.indicator === "INSUFFICIENT" ? monthYear(q.start) : null, sb.indicator === "INSUFFICIENT" ? monthYear(q.end) : null].filter((m): m is string => !!m))],
    no_data: [...new Set([sa.size ? null : monthYear(q.start), sb.size ? null : monthYear(q.end)].filter((m): m is string => !!m))],
  };

  if (q.view.kind === "metric") {
    const metric = q.view.metric;
    const rivals = pool.filter((b) => b !== ACCOUNT_BRAND);
    const avgOf = (w: Window) => mean(rivals.map((r) => value(r, metric, w)));
    const avg = rivals.length >= 2 ? { from: avgOf(first), to: avgOf(last) } : null;
    const top = [...pool].sort((x, y) => value(y, metric, last) - value(x, metric, last))[0];
    const yours = move(ACCOUNT_BRAND, metric);
    return {
      ...common,
      view: "metric",
      metric: METRIC_LABEL[metric],
      yours: { ...yours, rank_from: rankAmong(pool, ACCOUNT_BRAND, metric, first), rank_to: rankAmong(pool, ACCOUNT_BRAND, metric, last) },
      competitor_average: avg && {
        from: whole(avg.from), to: whole(avg.to), change: Math.round((avg.to - avg.from) * 100),
        your_lead: Math.round((value(ACCOUNT_BRAND, metric, last) - avg.to) * 100),
      },
      leader: top !== ACCOUNT_BRAND && whole(value(top, metric, last)) > yours.to ? { brand: brandName(top), value: whole(value(top, metric, last)) } : null,
      competitor_moves: rivals
        .map((r) => ({ brand: brandName(r), ...move(r, metric) }))
        .filter((m) => m.real)
        .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
        .slice(0, 3)
        .map(({ brand, change, to }) => ({ brand, change, to })),
    };
  }

  // A Full funnel: your funnel against the competitor average, or a competitor's against yours.
  const brand = q.view.brand_id;
  const mine = brand === ACCOUNT_BRAND;
  const others = mine ? pool.filter((b) => b !== brand) : [ACCOUNT_BRAND];
  const compared = (metric: Metric) => mean(others.map((o) => value(o, metric, last)));
  const stages = METRICS.map((m) => ({
    stage: METRIC_LABEL[m], ...move(brand, m), ...rankAmong(pool, brand, m, last),
    compared: whole(compared(m)), gap: Math.round((value(brand, m, last) - compared(m)) * 100),
  }));
  // Each step's share (as the Conversion page works it out: for an average, the ratio of the averages).
  // Awareness to usage only: preference also counts people who don't own one, so it isn't a share of owners.
  const steps = METRICS.slice(0, 3).flatMap((m, i) => {
    const next = METRICS[i + 1];
    const [v0, v1, c0, c1] = [value(brand, m, last), value(brand, next, last), compared(m), compared(next)];
    if (!v0 || !c0) return [];
    const rate = whole(v1 / v0);
    const compared_rate = whole(c1 / c0);
    return rate === compared_rate || rate > 100 || compared_rate > 100 ? [] : [{ from_stage: METRIC_LABEL[m], to_stage: METRIC_LABEL[next], rate, compared_rate, gap: rate - compared_rate }];
  });
  const byGap = [...steps].sort((a, b) => a.gap - b.gap);
  const [low, high] = [byGap[0], byGap.at(-1)];
  // Your funnel: the step that trails the competitor average most (else your strongest). A competitor's:
  // the step where it beats you most (that's where it's winning people), else its weakest against you.
  const pick = !low || !high ? null
    : mine ? (low.gap < 0 ? { ...low, kind: "weakest" as const } : { ...high, kind: "strongest" as const })
    : high.gap > 0 ? { ...high, kind: "strongest" as const } : { ...low, kind: "weakest" as const };
  return {
    ...common,
    view: "full_funnel",
    brand: brandName(brand),
    is_your_brand: mine,
    compared_with: mine ? "the competitor average" : `your brand (${OURS})`,
    stages,
    step: pick ? { kind: pick.kind, from_stage: pick.from_stage, to_stage: pick.to_stage, rate: pick.rate, compared_rate: pick.compared_rate } : null,
  };
}

// ---------- the phrases ----------
const b = (x: string | number) => `**${x}**`;
const pc = (n: number) => b(`${n}%`);
const pts = (n: number) => b(`${Math.abs(n)} point${Math.abs(n) === 1 ? "" : "s"}`);
const lower = (s: string) => s.toLowerCase();
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
const place = (r: Rank) => `${r.tied ? "joint " : ""}${b(ordinal(r.rank))}`;
const rolling = (m: number) => (m === 3 ? "" : m === 1 ? " (single months)" : ` (${m}-month averages)`);
const outOf = (f: Common, shown: string) => (f.brands.all ? `of all ${f.brands.count} brands` : `of the ${f.brands.count} brands ${shown}`);

/**
 * Every factual phrase in a summary, written from the facts. The template arranges them; a model may
 * only refer to them as {placeholders}. A phrase starts lower case; sentences are capitalised once filled.
 */
export function phrases(f: SummaryFacts): Record<string, string> {
  const p: Record<string, string> = {
    period: `from ${b(f.period.from)} to ${b(f.period.to)}${rolling(f.period.rolling_average_months)}`,
    group: `among ${f.group}`,
  };
  if (f.no_data.length) {
    p.no_data = `nobody in this group was surveyed in ${list(f.no_data)}, so there's nothing to summarise yet`;
    return p;
  }
  if (f.reliability === "early signal") p.reliability = "this group is small, so treat it as an early signal";
  // Too few people: when only the chart's first month is thin (near the survey's start a point averages
  // fewer months), a shorter period helps; otherwise a wider group or a longer rolling average.
  const startOnly = f.thin_months.length === 1 && f.thin_months[0] === f.period.from && f.period.from !== f.period.to;
  const thin = {
    when: `in ${list(f.thin_months.map(b))}`,
    fix: startOnly
      ? "to compare, show a shorter period that starts later, or widen the group: the reliability chip by the chart shows how"
      : "to read this group, widen it or use a longer rolling average: the reliability chip by the chart shows how",
  };
  const untestable = "the first and last points share months of data, so no change can be called real yet";
  return { ...p, ...(f.view === "metric" ? metricPhrases(f, thin, untestable) : funnelPhrases(f, thin, untestable)) };
}

type Thin = { when: string; fix: string };

function metricPhrases(f: MetricFacts, thin: Thin, untestable: string): Record<string, string> {
  const y = f.yours;
  const m = lower(f.metric);
  if (f.reliability === "too few people") {
    return { yours_move: `too few people were surveyed ${thin.when} to tell how your ${m} moved`, suggestion: thin.fix };
  }
  const p: Record<string, string> = {
    yours_move: y.real
      ? `your ${m} ${y.change > 0 ? "rose" : "fell"} ${pts(y.change)}, from ${pc(y.from)} to ${pc(y.to)}`
      : y.from === y.to ? `your ${m} held at ${pc(y.to)}` : `your ${m} went from ${pc(y.from)} to ${pc(y.to)}`,
    yours_verdict: y.real ? "a real change" : f.changes_testable ? "within normal ups and downs" : untestable,
  };
  if (f.brands.count > 1) {
    const of = outOf(f, "shown");
    // A move in rank only alongside a real change; otherwise just where you are now.
    p.yours_rank = y.real && y.rank_from.rank !== y.rank_to.rank
      ? `you ${y.rank_to.rank < y.rank_from.rank ? "moved up" : "slipped"} from ${place(y.rank_from)} to ${place(y.rank_to)} ${of}`
      : `you're ${place(y.rank_to)} ${of}`;
  }
  const ca = f.competitor_average;
  if (ca) {
    p.average_move = ca.change === 0 ? `the competitor average held at ${pc(ca.to)}` : `the competitor average went from ${pc(ca.from)} to ${pc(ca.to)}`;
    p.average_gap = ca.your_lead === 0 ? "you're level with it" : `you're ${pts(ca.your_lead)} ${ca.your_lead > 0 ? "above" : "below"} it`;
  }
  if (f.leader) p.leader = `${b(f.leader.brand)} leads on ${pc(f.leader.value)}`;
  const moves = f.competitor_moves;
  if (f.changes_testable && f.brands.count > 1) {
    p.rivals = moves.length
      ? `among competitors, ${list(moves.map((c) => `${b(c.brand)} ${c.change > 0 ? "rose" : "fell"} ${pts(c.change)} (to ${pc(c.to)})`))}: ${moves.length === 1 ? "a real change" : "all real changes"}`
      : "no competitor's change is real: theirs are all within normal ups and downs";
  }
  if (!f.changes_testable) {
    p.suggestion = "to test these changes, show a longer period or pick a shorter rolling average";
  } else if (y.real) {
    const up = y.change > 0;
    const marketToo = ca && Math.sign(ca.change) === Math.sign(y.change) && Math.abs(ca.change) * 2 >= Math.abs(y.change);
    p.suggestion = marketToo
      ? up ? "competitors rose too, so part of this may be the whole market growing, not just you" : "competitors fell too, so part of this may be the whole market cooling, not just you"
      : up ? `this suggests the gain is your own${ca ? ": the competitor average didn't rise as much" : ""}`
      : `this suggests something specific to you${ca ? ": the competitor average held up better" : ""}. Use Why? in the legend to look for the cause`;
  } else {
    const gainer = moves.find((c) => c.change > 0);
    p.suggestion = gainer ? `your position is steady, but keep an eye on ${b(gainer.brand)}, which is gaining` : "your position is steady, and nothing here needs a reaction yet";
  }
  return p;
}

/** "of people who know you, **40%** would consider you": one step of the funnel, in words. */
function stepWords(fromStage: string, mine: boolean, brand: string, rate: number): string {
  const [who, it] = mine ? ["you", "you"] : [brand, "it"];
  const r = pc(rate);
  switch (fromStage) {
    case METRIC_LABEL.PROMPTED_AWARENESS: return `of people who know ${who}, ${r} would consider ${it}`;
    case METRIC_LABEL.CONSIDERATION: return `of people who would consider ${who}, ${r} have looked into ${it}`;
    default: return `of people who have looked into ${who}, ${r} own one or bought one recently`;
  }
}

function funnelPhrases(f: FunnelFacts, thin: Thin, untestable: string): Record<string, string> {
  const mine = f.is_your_brand;
  const whose = mine ? "your" : `${b(f.brand)}'s`;
  if (f.reliability === "too few people") {
    return { funnel_changes: `too few people were surveyed ${thin.when} to tell how ${whose} funnel moved`, suggestion: thin.fix };
  }
  const real = f.stages.filter((s) => s.real);
  const steady = f.stages.filter((s) => !s.real).map((s) => lower(s.stage));
  const p: Record<string, string> = {
    funnel_changes: !f.changes_testable
      ? `${whose} funnel runs from ${pc(f.stages[0].to)} awareness to ${pc(f.stages.at(-1)!.to)} preference, but ${untestable}`
      : real.length
        ? `${whose} ${list(real.map((s) => `${lower(s.stage)} ${s.change > 0 ? "rose" : "fell"} ${pts(s.change)} (to ${pc(s.to)})`))}: ${real.length === 1 ? "a real change" : "real changes"}`
        : `every stage of ${whose} funnel held steady: no change is bigger than normal ups and downs`,
  };
  if (f.changes_testable && real.length && steady.length) p.funnel_steady = `${list(steady)} held steady`;

  const against = mine ? f.compared_with : "you";
  const who = mine ? "you're" : `${b(f.brand)} is`;
  const ahead = f.stages.filter((s) => s.gap > 0);
  const behind = f.stages.filter((s) => s.gap < 0);
  // Stages in funnel order, then the biggest gap with its numbers.
  const most = (ss: typeof ahead) => {
    const s = [...ss].sort((x, y) => Math.abs(y.gap) - Math.abs(x.gap))[0];
    return `${lower(s.stage)} (${pc(s.to)} vs ${pc(s.compared)})`;
  };
  const side = (ss: typeof ahead, word: string) =>
    ss.length === f.stages.length ? `${word} at every stage, most of all on ${most(ss)}`
    : ss.length === 1 ? `${word} on ${most(ss)}`
    : `${word} on ${list(ss.map((s) => lower(s.stage)))}, most of all on ${most(ss)}`;
  const parts = [ahead.length && side(ahead, "ahead"), behind.length && side(behind, "behind")].filter(Boolean);
  p.funnel_versus = parts.length ? `against ${against}, ${who} ${parts.join(", but ")}` : `${who} level with ${against} at every stage`;

  const ranked = [...f.stages].sort((x, y) => x.rank - y.rank);
  const [best, worst] = [ranked[0], ranked.at(-1)!];
  const ranks = mine ? "you rank" : `${b(f.brand)} ranks`;
  const of = outOf(f, "selected");
  p.funnel_rank = best.rank === worst.rank && best.tied === worst.tied
    ? `${ranks} ${place(best)} at every stage ${of}`
    : `${ranks} ${place(best)} on ${lower(best.stage)} and ${place(worst)} on ${lower(worst.stage)} ${of}`;

  const st = f.step;
  if (st) {
    const words = stepWords(st.from_stage, mine, b(f.brand), st.rate);
    const span = `from ${lower(st.from_stage)} to ${lower(st.to_stage)}`;
    p.funnel_step = mine
      ? st.kind === "weakest"
        ? `your weakest step is ${span}: ${words}, against ${pc(st.compared_rate)} for ${f.compared_with}. That's the step to work on first`
        : `your strongest step is ${span}: ${words}, against ${pc(st.compared_rate)} for ${f.compared_with}`
      : st.kind === "strongest"
        ? `${b(f.brand)}'s strongest step against you is ${span}: ${words}, against ${pc(st.compared_rate)} for you. That's where it's winning people`
        : `${b(f.brand)}'s weakest step against you is ${span}: ${words}, against ${pc(st.compared_rate)} for you`;
  }
  return p;
}

// ---------- the template ----------
/** Capitalises the start of each sentence (after any bold marker). Only full stops end one here: "Why?" is a button name. */
const capSentences = (text: string) => text.replace(/(^|\.\s+)(\*\*)?([a-z])/g, (_m, pre, bold, ch) => `${pre}${bold ?? ""}${ch.toUpperCase()}`);

/**
 * How the template arranges the phrases: paragraphs of sentences, each a list of placeholders joined
 * as written. Sentences whose phrases are missing are left out.
 */
const LAYOUT: Record<SummaryFacts["view"], string[][]> = {
  metric: [
    ["{period}, {group}, {yours_move}: {yours_verdict}.", "{yours_rank}.", "{reliability}."],
    ["{average_move}, so {average_gap}.", "{leader}."],
    ["{rivals}."],
    ["{suggestion}."],
  ],
  full_funnel: [
    ["{period}, {group}, {funnel_changes}.", "{funnel_steady}.", "{reliability}."],
    ["{funnel_versus}."],
    ["{funnel_rank}."],
    ["{funnel_step}.", "{suggestion}."],
  ],
};
const THIN: string[][] = [["{period}, {group}, {yours_move}.", "{funnel_changes}."], ["{suggestion}."]];
const NO_DATA: string[][] = [["{period}, {group}, {no_data}."]];

const SLOT = /\{([a-z_]+)\}/g;
function arrange(layout: string[][], p: Record<string, string>): string[] {
  return layout
    .map((sentences) => sentences.filter((s) => [...s.matchAll(SLOT)].every(([, id]) => id in p)).map((s) => s.replace(SLOT, (_m, id) => p[id])).join(" "))
    .filter(Boolean)
    .map(capSentences);
}

/** "What we know" written from the facts alone (no model): plain language, whole numbers, only real changes called real. */
export function templateSummary(f: SummaryFacts): string[] {
  const p = phrases(f);
  return arrange(f.no_data.length ? NO_DATA : f.reliability === "too few people" ? THIN : LAYOUT[f.view], p);
}

// ---------- the model's write-up ----------
const SUMMARIZER =
  `You arrange the "What we know" summary beside a brand-tracking chart for ${OURS}'s marketing team: busy marketers, not statisticians. ` +
  "You get a list of PHRASES, each with an id and its text. The server writes every fact: you only choose which phrases to use, their order, " +
  "and short connecting words between them. Refer to a phrase ONLY by its placeholder, exactly as given, e.g. {yours_move}; the server puts the text in. " +
  "Rules: every sentence must contain at least one placeholder. Never type a number, a percentage, a rank, a month, a brand name or a placeholder that isn't listed. " +
  'Never write "real", "significant", "rose", "fell" or any other word that states a fact or a direction yourself: the phrases already say it. ' +
  "Use the phrases about the change and whether it's real first, and keep any phrase about the group being small. " +
  "Write 3 or 4 short paragraphs separated by a blank line. Plain text: no markdown, bold, lists, headings or links.\n\n" +
  "Example: {period}, {group}, {yours_move}: {yours_verdict}. Meanwhile {yours_rank}.";

const NUMBER_WORDS = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|percent|percentage|half|double|twice|triple|dozen|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|last|top|bottom)\b/i;
/** Words that state a fact, a direction, a judgement or advice: only the phrases may. */
const FACT_WORDS =
  /\b(real|really|genuine\w*|meaningful\w*|significan\w*|statistic\w*|confiden\w*|p-?values?|samples?|noise|ris(e|es|en|ing)|rose|f[ae]ll\w*|grew|grow\w*|drop\w*|declin\w*|increas\w*|decreas\w*|gain\w*|lost|los(s|es|ing)|climb\w*|slip\w*|slid\w*|surg\w*|soar\w*|plummet\w*|plung\w*|jump\w*|collaps\w*|crash\w*|tank\w*|boom\w*|sell\w*|buy\w*|invest\w*|crisis|disaster\w*|dramatic\w*|huge|massive|ahead|behind|leads?|leading|lag\w*|beat\w*|winning|wins?|rank\w*|steady|level|conversion|reach)\b/i;
// Month names ("May" is left out: it's also an everyday word, and a year can't be typed anyway).
const MONTHS = /\b(january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b/i;
/** Phrases a write-up must use when they exist: the change, whether it's real, and the small-group caveat. */
const REQUIRED = ["yours_move", "yours_verdict", "funnel_changes", "reliability"];
const BRAND_WORDS = new RegExp(`\\b(${BRANDS.map((x) => x.name.split(/[\s-]/)[0]).join("|")})\\b`, "i");

/**
 * The model's text with every placeholder filled from the phrases, or null when it breaks a rule: an
 * unknown placeholder, a sentence without one, a required phrase left out, or anything outside the
 * placeholders that could state a fact (a digit, a number word, a month, a brand, a direction, "real")
 * or markup. Null sends the caller to the template, so the summary can't say anything the facts don't.
 */
export function fillWriting(text: string, p: Record<string, string>): string[] | null {
  const bare = text.replace(SLOT, " ");
  if (/[#*_`|<>%${}[\]]|https?:|www\./i.test(bare)) return null;
  const paragraphs = text.split(/\n\s*\n/).map((x) => x.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
  if (!paragraphs.length || paragraphs.length > 6) return null;
  for (const para of paragraphs) {
    for (const sentence of para.split(/(?<=[.!?])\s+/)) {
      const ids = [...sentence.matchAll(SLOT)].map(([, id]) => id);
      if (!ids.length || ids.some((id) => !(id in p))) return null;
    }
  }
  const used = new Set([...text.matchAll(SLOT)].map(([, id]) => id));
  if (REQUIRED.some((id) => id in p && !used.has(id))) return null;
  if (/\d/.test(bare) || NUMBER_WORDS.test(bare) || FACT_WORDS.test(bare) || MONTHS.test(bare) || BRAND_WORDS.test(bare)) return null;
  return paragraphs.map((para) => capSentences(para.replace(SLOT, (_m, id) => p[id])));
}

// Identical facts give identical phrases, so a rerun reuses the write-up instead of another model call.
const WRITTEN_MAX = 300;
const written = new Map<string, { paragraphs: string[]; model: string }>();

/**
 * The summary. `model()` is asked only when a write-up is needed (none cached, and there's something to
 * summarise): it takes one of the visitor's model calls, or says why not.
 */
export async function summarize(q: SummaryQuery, opts: { model: () => { ok: true } | { ok: false; fallback: "no_model" | "limit" } }): Promise<Summary> {
  const facts = summaryFacts(q);
  const template = (fallback?: Summary["fallback"]): Summary => ({ paragraphs: templateSummary(facts), source: "template", ...(fallback ? { fallback } : {}), facts });
  // Nothing to write up: no data, or too few people to say anything but that.
  if (facts.no_data.length || facts.reliability === "too few people") return template();
  const p = phrases(facts);
  const key = JSON.stringify(p);
  const hit = written.get(key);
  if (hit) return { ...hit, source: "llm", facts };
  const allowed = opts.model();
  if (!allowed.ok) return template(allowed.fallback);
  const list = Object.entries(p).map(([id, t]) => `{${id}}: ${t.replace(/\*\*/g, "")}`).join("\n");
  const out = await writeUp({ system: SUMMARIZER, user: `PHRASES:\n${list}`, label: "summary" });
  const paragraphs = out && fillWriting(out.text, p);
  if (out && !paragraphs) console.error(`[summary] ${out.model}'s write-up broke the rules; using the template`);
  if (!out || !paragraphs) return template("model_error");
  if (written.size >= WRITTEN_MAX) written.delete(written.keys().next().value!);
  written.set(key, { paragraphs, model: out.model });
  return { paragraphs, source: "llm", model: out.model, facts };
}

/** Tests only. */
export const clearWritten = () => written.clear();
