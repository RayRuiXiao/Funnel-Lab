// The facts behind the Timeline's Summarize button, as the summarize_trend tool (server/tools.ts): the
// button asks Ask AI to summarise the view on screen, with this tool's call already made, and the model
// answers from its result like any other Ask AI answer. MCP clients get the same tool.
//
// The numbers decide what's true. This file computes the facts from the same rolling averages the chart
// draws (each line's value in the chart's first and last month, whether that change is real, the rank
// among the brands, the competitor average, and for a Full funnel the step between stages where the
// brand keeps the fewest people), and writes a ready-made summary from them, each sentence complete and
// naming its subject: "From December 2025 to November 2026, among all category buyers, your
// consideration fell 7 points, from 27% to 20%: a real change." A change is real only between windows
// that don't share months, with neither end resting on too few people; a thin group comes back as
// "too few people to tell", with no values at all.

import { ACCOUNT_BRAND, BRANDS, INDICATOR_RANK, METRICS, METRIC_LABEL, brandName, monthYear, plainGroup, type BrandId, type Filters, type Indicator, type Metric } from "../lib/domain.ts";
import { twoProportionTest } from "../lib/stats.ts";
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

// ---------- the sentences ----------
const b = (x: string | number) => `**${x}**`;
const pc = (n: number) => b(`${n}%`);
const pts = (n: number) => b(`${Math.abs(n)} point${Math.abs(n) === 1 ? "" : "s"}`);
const lower = (s: string) => s.toLowerCase();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
const place = (r: Rank) => `${r.tied ? "joint " : ""}${b(ordinal(r.rank))}`;
const rolling = (m: number) => (m === 3 ? "" : m === 1 ? " (single months)" : ` (${m}-month averages)`);
const outOf = (f: Common, shown: string) => (f.brands.all ? `of all ${f.brands.count} brands` : `of the ${f.brands.count} brands ${shown}`);

/**
 * Every sentence a summary can have, written from the facts, by id. Each is complete and names its own
 * subject, and a change always shares its sentence with whether it's real ("your consideration fell 9
 * points, from 25% to 16%: a real change"), so a model quoting one can't move a verdict onto another
 * subject.
 */
export function sentences(f: SummaryFacts): Record<string, string> {
  const intro = `From ${b(f.period.from)} to ${b(f.period.to)}${rolling(f.period.rolling_average_months)}, among ${f.group},`;
  if (f.no_data.length) return { no_data: `${intro} nobody was surveyed in ${list(f.no_data)}, so there's nothing to summarise yet.` };
  const subject = f.view === "metric" ? `your ${lower(f.metric)}` : f.is_your_brand ? "your funnel" : `${b(f.brand)}'s funnel`;
  if (f.reliability === "too few people") {
    // When only the chart's first month is thin (near the survey's start a point averages fewer months),
    // a shorter period helps, and the reliability chip (which reads the last month) may well say Reliable.
    const startOnly = f.thin_months.length === 1 && f.thin_months[0] === f.period.from && f.period.from !== f.period.to;
    return {
      thin: `${intro} too few people were surveyed in ${list(f.thin_months.map(b))} to tell how ${subject} moved.`,
      thin_fix: startOnly
        ? "To compare, show a shorter period that starts later, or widen the group."
        : "To read this group, widen it or use a longer rolling average: the reliability chip by the chart shows how.",
    };
  }
  const s: Record<string, string> = f.view === "metric" ? metricSentences(f, intro) : funnelSentences(f, intro);
  if (f.reliability === "early signal") s.early_signal = "This group is small, so treat it as an early signal.";
  return s;
}

const UNTESTABLE = "the first and last points share months of data, so no change can be called real yet";

function metricSentences(f: MetricFacts, intro: string): Record<string, string> {
  const y = f.yours;
  const m = lower(f.metric);
  const s: Record<string, string> = {
    yours: y.real
      ? `${intro} your ${m} ${y.change > 0 ? "rose" : "fell"} ${pts(y.change)}, from ${pc(y.from)} to ${pc(y.to)}: a real change.`
      : `${intro} your ${m} ${y.from === y.to ? `held at ${pc(y.to)}` : `went from ${pc(y.from)} to ${pc(y.to)}`}: ${f.changes_testable ? "within normal ups and downs" : UNTESTABLE}.`,
  };
  if (f.brands.count > 1) {
    const of = outOf(f, "shown");
    // A move in rank only alongside a real change; otherwise just where you are now.
    s.rank = y.real && y.rank_from.rank !== y.rank_to.rank
      ? `You ${y.rank_to.rank < y.rank_from.rank ? "moved up" : "slipped"} from ${place(y.rank_from)} to ${place(y.rank_to)} ${of}.`
      : `You're ${place(y.rank_to)} ${of}.`;
  }
  const ca = f.competitor_average;
  if (ca) {
    const moved = ca.change === 0 ? `held at ${pc(ca.to)}` : `went from ${pc(ca.from)} to ${pc(ca.to)}`;
    const gap = ca.your_lead === 0 ? "you're level with it" : `you're ${pts(ca.your_lead)} ${ca.your_lead > 0 ? "above" : "below"} it`;
    s.average = `The competitor average ${moved}, so ${gap}.`;
  }
  if (f.leader) s.leader = `${b(f.leader.brand)} leads on ${pc(f.leader.value)}.`;
  const moves = f.competitor_moves;
  if (f.changes_testable && f.brands.count > 1) {
    s.rivals = moves.length
      ? `Among competitors, ${list(moves.map((c) => `${b(c.brand)} ${c.change > 0 ? "rose" : "fell"} ${pts(c.change)} (to ${pc(c.to)})`))}: ${moves.length === 1 ? "a real change" : "all real changes"}.`
      : "No competitor's change is real: theirs are all within normal ups and downs.";
  }
  if (!f.changes_testable) {
    s.suggestion = "To test these changes, show a longer period or pick a shorter rolling average.";
  } else if (y.real) {
    const up = y.change > 0;
    const why = "Use Why? in the legend to look for the cause.";
    // With a competitor average, compare with it. Without one (fewer than two competitors shown), only
    // the competitors' own real moves count as evidence; with no competitor shown, claim nothing.
    const marketToo = ca
      ? Math.sign(ca.change) === Math.sign(y.change) && Math.abs(ca.change) * 2 >= Math.abs(y.change)
      : moves.some((c) => Math.sign(c.change) === Math.sign(y.change));
    s.suggestion = marketToo
      ? up ? "Competitors rose too, so part of your rise may be the whole market growing." : `Competitors fell too, so part of your fall may be the whole market cooling. ${why}`
      : f.brands.count <= 1 ? why
      : up ? `This suggests your gain is your own: ${ca ? "the competitor average didn't rise as much" : "the competitors shown didn't rise with you"}.`
      : `This suggests your fall is specific to you: ${ca ? "the competitor average held up better" : "the competitors shown didn't fall with you"}. ${why}`;
  } else {
    const gainer = moves.find((c) => c.change > 0);
    s.suggestion = gainer ? `Your position is steady, but keep an eye on ${b(gainer.brand)}, which is gaining.` : "Your position is steady, and nothing here needs a reaction yet.";
  }
  return s;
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

function funnelSentences(f: FunnelFacts, intro: string): Record<string, string> {
  const mine = f.is_your_brand;
  const name = b(f.brand);
  const whose = mine ? "your" : `${name}'s`;
  const real = f.stages.filter((x) => x.real);
  const steady = f.stages.filter((x) => !x.real).map((x) => lower(x.stage));
  const s: Record<string, string> = {
    funnel: !f.changes_testable
      ? `${intro} ${whose} funnel runs from ${pc(f.stages[0].to)} awareness to ${pc(f.stages.at(-1)!.to)} preference, but ${UNTESTABLE}.`
      : real.length
        ? `${intro} ${whose} ${list(real.map((x) => `${lower(x.stage)} ${x.change > 0 ? "rose" : "fell"} ${pts(x.change)} (to ${pc(x.to)})`))}: ${real.length === 1 ? "a real change" : "real changes"}.`
        : `${intro} every stage of ${whose} funnel held steady: no change is bigger than normal ups and downs.`,
  };
  if (f.changes_testable && real.length && steady.length) s.steady = `${cap(whose)} ${list(steady)} held steady.`;

  const against = mine ? f.compared_with : "you";
  const who = mine ? "you're" : `${name} is`;
  const ahead = f.stages.filter((x) => x.gap > 0);
  const behind = f.stages.filter((x) => x.gap < 0);
  // Stages in funnel order, then the biggest gap with its numbers.
  const most = (xs: typeof ahead) => {
    const x = [...xs].sort((p, q) => Math.abs(q.gap) - Math.abs(p.gap))[0];
    return `${lower(x.stage)} (${pc(x.to)} vs ${pc(x.compared)})`;
  };
  const side = (xs: typeof ahead, word: string) =>
    xs.length === f.stages.length ? `${word} at every stage, most of all on ${most(xs)}`
    : xs.length === 1 ? `${word} on ${most(xs)}`
    : `${word} on ${list(xs.map((x) => lower(x.stage)))}, most of all on ${most(xs)}`;
  const parts = [ahead.length && side(ahead, "ahead"), behind.length && side(behind, "behind")].filter(Boolean);
  s.versus = parts.length ? `Against ${against}, ${who} ${parts.join(", but ")}.` : `${cap(who)} level with ${against} at every stage.`;

  const ranked = [...f.stages].sort((p, q) => p.rank - q.rank);
  const [best, worst] = [ranked[0], ranked.at(-1)!];
  const ranks = mine ? "You rank" : `${name} ranks`;
  const of = outOf(f, "selected");
  s.rank = best.rank === worst.rank && best.tied === worst.tied
    ? `${ranks} ${place(best)} at every stage ${of}.`
    : `${ranks} ${place(best)} on ${lower(best.stage)} and ${place(worst)} on ${lower(worst.stage)} ${of}.`;

  const st = f.step;
  if (st) {
    const words = stepWords(st.from_stage, mine, name, st.rate);
    const span = `from ${lower(st.from_stage)} to ${lower(st.to_stage)}`;
    s.step = mine
      ? st.kind === "weakest"
        ? `Your weakest step is ${span}: ${words}, against ${pc(st.compared_rate)} for ${f.compared_with}. That's the step to work on first.`
        : `Your strongest step is ${span}: ${words}, against ${pc(st.compared_rate)} for ${f.compared_with}.`
      : st.kind === "strongest"
        ? `${name}'s strongest step against you is ${span}: ${words}, against ${pc(st.compared_rate)} for you. That's where it's winning people.`
        : `${name}'s weakest step against you is ${span}: ${words}, against ${pc(st.compared_rate)} for you.`;
  }
  return s;
}

// ---------- the ready-made summary ----------
/** How the sentences are arranged into paragraphs, by id. Ids a summary doesn't have are left out. */
const LAYOUT: string[][] = [
  ["no_data"],
  ["thin", "thin_fix"],
  ["yours", "funnel", "steady", "rank", "early_signal"],
  ["average", "leader"],
  ["versus"],
  ["rivals"],
  ["step", "suggestion"],
];

/** The summary in plain language, from the facts alone: whole numbers, and only real changes called real. */
export function templateSummary(f: SummaryFacts): string[] {
  const s = sentences(f);
  return LAYOUT.map((ids) => ids.filter((id) => id in s)).filter((ids) => ids.length).map((ids) => ids.map((id) => s[id]).join(" "));
}

// ---------- the summarize_trend tool ----------
const HOW_TO_USE =
  "These are the facts behind the chart the user is looking at. Answer from them and the ready-made summary: quote the numbers as given, " +
  "call a change real only where the facts say real, say \"joint\" for a tied rank, and keep the early-signal caveat when there is one. " +
  "Changes that aren't real are within normal ups and downs.";
const HOW_TO_USE_THIN =
  "Too few people were surveyed to tell how this moved, so no number here is reliable and no change can be called real. " +
  "Say \"too few people to tell\", with the period and group, and give the fix from the summary. Don't quote values for this group.";

/**
 * What summarize_trend returns: the facts and the ready-made summary. A thin group or one with no data
 * comes back without any values, so nothing can be quoted as a finding.
 */
export function trendSummary(q: SummaryQuery) {
  const f = summaryFacts(q);
  const summary = templateSummary(f).join("\n\n").replace(/\*\*/g, "");
  if (f.no_data.length || f.reliability === "too few people") {
    const { view, period, group, reliability, thin_months, no_data } = f;
    const subject = f.view === "metric" ? { metric: f.metric } : { brand: f.brand };
    return { view, ...subject, period, group, reliability, thin_months, no_data, summary, how_to_use: HOW_TO_USE_THIN };
  }
  return { ...f, summary, how_to_use: HOW_TO_USE };
}
