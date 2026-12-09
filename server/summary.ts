// Timeline "Summarize": a few short paragraphs about the trend on screen, like Tracksuit's Summary panel.
//
// Same rule as the diagnosis: the numbers decide what's true, and a model only writes it up. This file
// computes the facts from the same rolling averages the chart draws: each line's value in the chart's
// first and last month, whether that change is real (a significant difference between windows that
// don't overlap, as the chart's filled badges), the rank among the brands, the competitor average,
// and for a Full funnel the step between stages where the brand keeps the fewest people. A model turns
// those into "What we know". The template below is used instead when no model is set up, the visitor
// is over their limit, or the model writes a number the facts don't hold.

import { ACCOUNT_BRAND, BRANDS, METRICS, METRIC_LABEL, brandName, monthYear, plainGroup, type BrandId, type Filters, type Indicator, type Metric } from "../lib/domain.ts";
import { twoProportionTest } from "../lib/stats.ts";
import { writeUp } from "./llm.ts";
import { metricPoint, toFilterStrings, windowEnding, type Window } from "./metrics.ts";

export type SummaryView = { kind: "metric"; metric: Metric } | { kind: "full_funnel"; brand_id: BrandId };
export interface SummaryQuery {
  view: SummaryView;
  /** The Brands filter: the lines on a metric's chart; for a Full funnel, the brands it's ranked among. */
  brand_ids: BrandId[];
  /** The chart's first and last month (indexes into WAVES) and its rolling average, in months. */
  start: number;
  end: number;
  smoothing: number;
  filters: Filters;
}

/** A line's value in the chart's first and last month, in whole percentages, and whether the move is real. */
export interface Move { from: number; to: number; change: number; real: boolean }

interface Common {
  your_brand: string;
  period: { from: string; to: string; rolling_average_months: number };
  /** Who the numbers are about: "all category buyers" or the filtered group. */
  group: string;
  /** How many brands the ranks are out of, and whether that's every brand tracked. */
  brands: { count: number; all: boolean };
  /** False when the first and last points share months of data: then no change can be tested. */
  changes_testable: boolean;
  /** How many people the last month rests on, in words. */
  reliability: "reliable" | "early signal" | "too few people";
}
export interface MetricFacts extends Common {
  view: "metric";
  metric: string;
  yours: Move & { rank_from: number; rank_to: number };
  /** The mean of the competitors shown (two or more); `your_lead`: your last value minus it (negative: behind). */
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
  compared_with: string | null;
  stages: (Move & { stage: string; rank: number; compared: number | null })[];
  /** Of the people at one stage, the share who reach the next: the step furthest from the comparison. */
  step: { kind: "weakest" | "strongest"; from_stage: string; to_stage: string; rate: number; compared_rate: number } | null;
}
export type SummaryFacts = MetricFacts | FunnelFacts;

export interface Summary {
  /** "What we know": short paragraphs, key numbers in **bold**. */
  paragraphs: string[];
  source: "llm" | "template";
  model?: string;
  /** Why the template was used: no model set up, the visitor's model limit, or the model failed or strayed from the facts. */
  fallback?: "no_model" | "limit" | "model_error";
  facts: SummaryFacts;
}

const OURS = brandName(ACCOUNT_BRAND);
const whole = (x: number) => Math.round(x * 100);
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(xs.length, 1);
const INDICATOR_WORDS: Record<Indicator, Common["reliability"]> = { RELIABLE: "reliable", DIRECTIONAL: "early signal", INSUFFICIENT: "too few people" };

/** The facts behind the summary, from the same rolling averages the chart draws. */
export function summaryFacts(q: SummaryQuery): SummaryFacts {
  const first = windowEnding(q.start, q.smoothing);
  const last = windowEnding(q.end, q.smoothing);
  const point = (brand: BrandId, metric: Metric, w: Window) => metricPoint(brand, metric, w, q.filters);
  const value = (brand: BrandId, metric: Metric, w: Window) => point(brand, metric, w).value.percent;
  // Windows that share months share people, so a test between them would be invalid (as on the chart).
  const testable = q.end - q.start >= q.smoothing;
  const move = (brand: BrandId, metric: Metric): Move => {
    const a = point(brand, metric, first);
    const b = point(brand, metric, last);
    const t = twoProportionTest(a.value.percent, a.precision.n_eff, b.value.percent, b.precision.n_eff);
    const from = whole(a.value.percent);
    const to = whole(b.value.percent);
    return { from, to, change: to - from, real: testable && t.significant && to !== from };
  };
  const rankAmong = (pool: BrandId[], brand: BrandId, metric: Metric, w: Window) =>
    [...pool].sort((x, y) => value(y, metric, w) - value(x, metric, w)).indexOf(brand) + 1;
  const filters = toFilterStrings(q.filters);
  const focus = q.view.kind === "metric" ? ACCOUNT_BRAND : q.view.brand_id;
  const pool = [...new Set<BrandId>([focus, ...(q.view.kind === "metric" ? [ACCOUNT_BRAND] : []), ...q.brand_ids])];
  const common: Common = {
    your_brand: OURS,
    period: { from: monthYear(q.start), to: monthYear(q.end), rolling_average_months: q.smoothing },
    group: filters.length ? plainGroup(filters) : "all category buyers",
    brands: { count: pool.length, all: pool.length === BRANDS.length },
    changes_testable: testable,
    reliability: INDICATOR_WORDS[point(focus, q.view.kind === "metric" ? q.view.metric : "PROMPTED_AWARENESS", last).sample.indicator],
  };

  if (q.view.kind === "metric") {
    const metric = q.view.metric;
    const rivals = pool.filter((b) => b !== ACCOUNT_BRAND);
    const avg = rivals.length >= 2 ? { from: whole(mean(rivals.map((r) => value(r, metric, first)))), to: whole(mean(rivals.map((r) => value(r, metric, last)))) } : null;
    const top = [...pool].sort((x, y) => value(y, metric, last) - value(x, metric, last))[0];
    const yours = move(ACCOUNT_BRAND, metric);
    return {
      ...common,
      view: "metric",
      metric: METRIC_LABEL[metric],
      yours: { ...yours, rank_from: rankAmong(pool, ACCOUNT_BRAND, metric, first), rank_to: rankAmong(pool, ACCOUNT_BRAND, metric, last) },
      competitor_average: avg && { ...avg, change: avg.to - avg.from, your_lead: yours.to - avg.to },
      leader: top !== ACCOUNT_BRAND ? { brand: brandName(top), value: whole(value(top, metric, last)) } : null,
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
  const compared = (metric: Metric) => (others.length ? mean(others.map((o) => value(o, metric, last))) : null);
  const stages = METRICS.map((m) => {
    const c = compared(m);
    return { stage: METRIC_LABEL[m], ...move(brand, m), rank: rankAmong(pool, brand, m, last), compared: c === null ? null : whole(c) };
  });
  // Each step's share (as the Conversion page works it out: for an average, the ratio of the averages).
  // Awareness to usage only: preference also counts people who don't own one, so it isn't a share of owners.
  const steps = METRICS.slice(0, 3).flatMap((m, i) => {
    const next = METRICS[i + 1];
    const [v0, v1, c0, c1] = [value(brand, m, last), value(brand, next, last), compared(m), compared(next)];
    if (!v0 || !c0 || c1 === null) return [];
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
    compared_with: !others.length ? null : mine ? (others.length === 1 ? brandName(others[0]) : "the competitor average") : `your brand (${OURS})`,
    stages,
    step: pick ? { kind: pick.kind, from_stage: pick.from_stage, to_stage: pick.to_stage, rate: pick.rate, compared_rate: pick.compared_rate } : null,
  };
}

// ---------- the template ----------
const b = (x: string | number) => `**${x}**`;
const pc = (n: number) => b(`${n}%`);
const pts = (n: number) => b(`${Math.abs(n)} point${Math.abs(n) === 1 ? "" : "s"}`);
const lower = (s: string) => s.toLowerCase();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
const rolling = (m: number) => (m === 3 ? "" : m === 1 ? " (single months)" : ` (${m}-month averages)`);
const opening = (f: Common) => `From ${b(f.period.from)} to ${b(f.period.to)}${rolling(f.period.rolling_average_months)}, among ${f.group},`;
const reliabilityNote = (f: Common) =>
  f.reliability === "early signal" ? " This group is small, so treat it as an early signal."
  : f.reliability === "too few people" ? " Too few people in this group were surveyed to tell, so take these numbers as a rough guide only."
  : "";
const UNTESTABLE = "The first and last points share months of data, so no change can be called real yet.";

/** "What we know" written from the facts alone (no model): plain language, whole numbers, only real changes called real. */
export function templateSummary(f: SummaryFacts): string[] {
  return f.view === "metric" ? metricTemplate(f) : funnelTemplate(f);
}

function metricTemplate(f: MetricFacts): string[] {
  const y = f.yours;
  const m = lower(f.metric);
  const out: string[] = [];
  const change = !f.changes_testable
    ? `went from ${pc(y.from)} to ${pc(y.to)}. ${UNTESTABLE}`
    : y.real
      ? `${y.change > 0 ? "rose" : "fell"} ${pts(y.change)}, from ${pc(y.from)} to ${pc(y.to)}: a real change.`
      : y.change === 0
        ? `held at ${pc(y.to)}, within normal ups and downs.`
        : `went from ${pc(y.from)} to ${pc(y.to)}, which is within normal ups and downs.`;
  const of = f.brands.all ? `of all ${f.brands.count} brands` : `of the ${f.brands.count} brands shown`;
  const rank = f.brands.count < 2 ? ""
    : y.rank_from === y.rank_to ? ` You stayed ${b(ordinal(y.rank_to))} ${of}.`
    : ` You ${y.rank_to < y.rank_from ? "moved up" : "slipped"} from ${b(ordinal(y.rank_from))} to ${b(ordinal(y.rank_to))} ${of}.`;
  out.push(`${opening(f)} your ${m} ${change}${rank}${reliabilityNote(f)}`);

  const ca = f.competitor_average;
  if (ca) {
    const gap = ca.your_lead;
    const where = gap === 0 ? "level with it" : `${pts(gap)} ${gap > 0 ? "above" : "below"} it`;
    const moved = ca.change === 0 ? `held at ${pc(ca.to)}` : `went from ${pc(ca.from)} to ${pc(ca.to)}`;
    out.push(`The competitor average ${moved}, so you're ${where}.${f.leader ? ` ${b(f.leader.brand)} leads on ${pc(f.leader.value)}.` : ""}`);
  } else if (f.leader) {
    out.push(`${b(f.leader.brand)} leads on ${pc(f.leader.value)}.`);
  }

  const moves = f.competitor_moves;
  if (f.changes_testable && f.brands.count > 1) {
    out.push(
      moves.length
        ? `Among competitors, ${list(moves.map((c) => `${b(c.brand)} ${c.change > 0 ? "rose" : "fell"} ${pts(c.change)} (to ${pc(c.to)})`))}: ${moves.length === 1 ? "a real change" : "all real changes"}.`
        : "No competitor's change is real: theirs are all within normal ups and downs.",
    );
  }

  if (!f.changes_testable) {
    out.push("To test these changes, show a longer period or pick a shorter rolling average.");
  } else if (y.real) {
    const up = y.change > 0;
    const marketToo = ca && Math.sign(ca.change) === Math.sign(y.change) && Math.abs(ca.change) * 2 >= Math.abs(y.change);
    out.push(
      marketToo
        ? up ? "Competitors rose too, so part of this may be the whole market growing, not just you." : "Competitors fell too, so part of this may be the whole market cooling, not just you."
        : up ? `This suggests the gain is your own${ca ? ": the competitor average didn't rise as much" : ""}.`
        : `This suggests something specific to you${ca ? ": the competitor average held up better" : ""}. Use Why? in the legend to look for the cause.`,
    );
  } else {
    const gainer = moves.find((c) => c.change > 0);
    out.push(gainer ? `Your position is steady, but keep an eye on ${b(gainer.brand)}, which is gaining.` : "Your position is steady, and nothing here needs a reaction yet.");
  }
  return out;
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

function funnelTemplate(f: FunnelFacts): string[] {
  const mine = f.is_your_brand;
  const whose = mine ? "your" : `${f.brand}'s`;
  const out: string[] = [];

  const real = f.stages.filter((s) => s.real);
  const steady = f.stages.filter((s) => !s.real).map((s) => lower(s.stage));
  const first = !f.changes_testable
    ? `${whose} funnel runs from ${pc(f.stages[0].to)} awareness to ${pc(f.stages.at(-1)!.to)} preference. ${UNTESTABLE}`
    : real.length
      ? `${whose} ${list(real.map((s) => `${lower(s.stage)} ${s.change > 0 ? "rose" : "fell"} ${pts(s.change)} (to ${pc(s.to)})`))}: ${real.length === 1 ? "a real change" : "real changes"}.${steady.length ? ` ${cap(list(steady))} held steady.` : ""}`
      : `every stage of ${whose} funnel held steady: no change is bigger than normal ups and downs.`;
  out.push(`${opening(f)} ${first}${reliabilityNote(f)}`);

  const cmp = f.stages.filter((s): s is typeof s & { compared: number } => s.compared !== null);
  if (f.compared_with && cmp.length) {
    const against = mine ? f.compared_with : "you";
    const who = mine ? "you're" : `${f.brand} is`;
    const gaps = cmp.map((s) => ({ s, gap: s.to - s.compared }));
    const ahead = gaps.filter((g) => g.gap > 0);
    const behind = gaps.filter((g) => g.gap < 0);
    // Stages in funnel order, then the biggest gap with its numbers.
    const most = (gs: typeof gaps) => {
      const g = [...gs].sort((x, y) => Math.abs(y.gap) - Math.abs(x.gap))[0];
      return `${lower(g.s.stage)} (${pc(g.s.to)} vs ${pc(g.s.compared)})`;
    };
    const side = (gs: typeof gaps, word: string) =>
      gs.length === cmp.length ? `${word} at every stage, most of all on ${most(gs)}`
      : gs.length === 1 ? `${word} on ${most(gs)}`
      : `${word} on ${list(gs.map((g) => lower(g.s.stage)))}, most of all on ${most(gs)}`;
    const parts = [ahead.length && side(ahead, "ahead"), behind.length && side(behind, "behind")].filter(Boolean);
    out.push(parts.length ? `Against ${against}, ${who} ${parts.join(", but ")}.` : `${cap(who)} level with ${against} at every stage.`);
  }

  if (f.brands.count > 1) {
    const ranked = [...f.stages].sort((x, y) => x.rank - y.rank);
    const [best, worst] = [ranked[0], ranked.at(-1)!];
    const of = f.brands.all ? `of all ${f.brands.count} brands` : `of the ${f.brands.count} brands selected`;
    const who = mine ? "You rank" : `${f.brand} ranks`;
    out.push(
      best.rank === worst.rank
        ? `${who} ${b(ordinal(best.rank))} at every stage ${of}.`
        : `${who} ${b(ordinal(best.rank))} on ${lower(best.stage)} and ${b(ordinal(worst.rank))} on ${lower(worst.stage)} ${of}.`,
    );
  }

  const st = f.step;
  if (st) {
    const words = stepWords(st.from_stage, mine, f.brand, st.rate);
    const span = `from ${lower(st.from_stage)} to ${lower(st.to_stage)}`;
    out.push(
      mine
        ? st.kind === "weakest"
          ? `Your weakest step is ${span}: ${words}, against ${pc(st.compared_rate)} for ${f.compared_with}. That's the step to work on first.`
          : `Your strongest step is ${span}: ${words}, against ${pc(st.compared_rate)} for ${f.compared_with}.`
        : st.kind === "strongest"
          ? `${f.brand}'s strongest step against you is ${span}: ${words}, against ${pc(st.compared_rate)} for you. That's where it's winning people.`
          : `${f.brand}'s weakest step against you is ${span}: ${words}, against ${pc(st.compared_rate)} for you.`,
    );
  }
  return out.map((p) => cap(p));
}

// ---------- the model's write-up ----------
const SUMMARIZER =
  `You write the "What we know" summary beside a brand-tracking chart for ${OURS}'s marketing team: busy marketers, not statisticians. ` +
  `"You", "your" and "we" always mean ${OURS}; name competitors plainly, in the third person. ` +
  "Write 3 or 4 short paragraphs, under 130 words in all: the change over the period and whether it's real, the rank among the brands, " +
  "the competitor average (for a full funnel: how each stage compares), and what it suggests. " +
  "Use ONLY the facts JSON: never add causes, events, brands or numbers, and copy every number exactly as given (they're whole numbers). " +
  'Call a change real only when its "real" field is true; otherwise say it\'s within normal ups and downs. If changes_testable is false, say no change can be called real yet. ' +
  'If reliability is "early signal", say to treat it as an early signal; if "too few people", say too few people were surveyed to tell. ' +
  'Never mention p-values, significance, samples, bases, ranges, confidence or codes like RELIABLE. Never say "conversion" or "reach". ' +
  "Bold (**like this**) only the key numbers. No headings, bullets or other markdown; separate paragraphs with a blank line.";

/**
 * The model's text as paragraphs, or null when it strays: every number must be one the facts hold (so
 * nothing is invented or left unrounded), and no statistics jargon. Null sends the caller to the template.
 */
export function checkWriting(text: string, facts: SummaryFacts): string[] | null {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
  if (!paragraphs.length || paragraphs.length > 6) return null;
  const allowed = new Set(JSON.stringify(facts).match(/\d+/g));
  const used = text.match(/\d+(?:[.,]\d+)*/g) ?? [];
  if (used.some((n) => !allowed.has(n))) return null;
  if (/p-?values?|statistic|significan|confidence|sample size|\b(RELIABLE|DIRECTIONAL|INSUFFICIENT)\b/i.test(text)) return null;
  return paragraphs;
}

/** The summary: written by a model when `write` (a model is set up and the visitor is under their limit), else the template. */
export async function summarize(q: SummaryQuery, opts: { write: boolean; fallback?: Summary["fallback"] }): Promise<Summary> {
  const facts = summaryFacts(q);
  const template = (fallback: Summary["fallback"]): Summary => ({ paragraphs: templateSummary(facts), source: "template", fallback, facts });
  if (!opts.write) return template(opts.fallback ?? "no_model");
  const out = await writeUp({ system: SUMMARIZER, user: `Facts JSON:\n${JSON.stringify(facts)}`, label: "summary" });
  const paragraphs = out && checkWriting(out.text, facts);
  if (out && !paragraphs) console.error(`[summary] ${out.model} wrote something the facts don't hold; using the template`);
  return out && paragraphs ? { paragraphs, source: "llm", model: out.model, facts } : template("model_error");
}
