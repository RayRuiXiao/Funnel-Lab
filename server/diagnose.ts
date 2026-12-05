// Root-cause diagnostic engine ("why did this metric move?").
//
// Design rule: the STATISTICS decide what's true; the LLM only writes it up.
// Every claim comes from a deterministic, testable computation with its sample
// and significance attached. The optional LLM narrative is constrained to
// that evidence, so it can't invent a cause.
//
// Pipeline: is the move real? → where in the funnel? → who moved (shift-share)?
// → where is it concentrated? → which perception moved with it (statement
// drivers)? → who benefited (competitors)? → what external signals line up (AI
// perception, logged events)? → ranked, falsifiable hypotheses + how to confirm.

import Anthropic from "@anthropic-ai/sdk";
import {
  ACCOUNT_BRAND, BRANDS, DIMENSIONS, WAVES, DIMENSION_NAMES, LATEST_WAVE, METRIC_LABEL, STATEMENTS, brandName, waveLabel,
  type BrandId, type Dimension, type Filters, type Indicator, type Metric,
} from "../lib/domain.ts";
import { minimumDetectableChange, type ChangeTest } from "../lib/stats.ts";
import { getDb } from "./db.ts";
import { ANTHROPIC_MODEL, llmProvider, openRouterComplete } from "./llm.ts";
import {
  aiPerception, compare, describeFilters, describeWindow, events, previousWindow, segmentChanges, statementChange,
  toFilterStrings, windowEnding, type EventSource, type SegmentChange, type Window,
} from "./metrics.ts";

const pts = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)} pts`;
const VERB: Record<Metric, string> = { PROMPTED_AWARENESS: "know", CONSIDERATION: "consider", INVESTIGATION: "look into", USAGE: "use", PREFERENCE: "prefer" };
const points = (x: number) => `${Math.round(Math.abs(x) * 100)} points`;
const fmtP = (p: number) => (p < 0.001 ? "p < 0.001" : `p = ${p.toPrecision(2)}`);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const COL: Record<Metric, string> = { PROMPTED_AWARENESS: "aware", CONSIDERATION: "consider", INVESTIGATION: "investigate", USAGE: "usage", PREFERENCE: "prefer" };

export interface DiagnoseInput { brand_id?: BrandId; metric?: Metric; end?: number; filters?: Filters }

export interface Hypothesis {
  id: string;
  title: string;
  confidence: "high" | "medium" | "low";
  score: number;
  evidence: string[];
  caveats: string[];
  confirm_with: string[];
  /** The same finding for marketers: whole numbers, month names, no statistics terms. */
  plain: { title: string; points: string[]; next_step: string };
}

export interface Diagnosis {
  question: string;
  brand_id: BrandId;
  metric: Metric;
  periods: { current: Window; previous: Window; current_label: string; previous_label: string };
  filters: string[];
  filters_label: string;
  headline: ChangeTest & { mde: number; indicator: Indicator; verdict: string };
  funnel_stage: { awareness: ChangeTest; conversion: { previous: number; current: number }; locus: string };
  segments: (SegmentChange & { indicator: Indicator })[];
  concentration: { label: string; filters: string[]; previous: number; current: number; test: ChangeTest; size: number; indicator: Indicator } | null;
  statement_drivers: { statement: string; previous: number; current: number; test: ChangeTest; lift: number; score: number }[];
  competitors: { brand_id: BrandId; brand_name: string; test: ChangeTest; segment_test: ChangeTest | null }[];
  ai_signal: { sentiment_before: number; sentiment_after: number; new_associations: string[]; first_move: string | null; sample_answer: string | null };
  events: { period: string; brand_name: string; kind: string; label: string; source: EventSource; url: string | null; retailer: string | null; detail: string | null }[];
  ruled_out: string[];
  hypotheses: Hypothesis[];
  narrative: { text: string; source: "llm" | "template"; model?: string };
  /** Headline facts for marketers (see Hypothesis.plain). */
  plain: { verdict: string; real: boolean; period: string; stage: string | null; group: string | null };
}

/** Among people aware of the brand: metric rate for those who agree with a statement minus those who don't. */
function statementLift(brand: BrandId, statement: string, metric: Metric, w: Window): number {
  const col = COL[metric];
  const row = getDb()
    .prepare(
      `SELECT
         SUM(CASE WHEN s.statement IS NOT NULL THEN r.weight*b.${col} END) / SUM(CASE WHEN s.statement IS NOT NULL THEN r.weight END) AS agree_rate,
         SUM(CASE WHEN s.statement IS NULL THEN r.weight*b.${col} END) / SUM(CASE WHEN s.statement IS NULL THEN r.weight END) AS other_rate
       FROM brand_responses b
       JOIN respondents r ON r.id = b.respondent_id
       LEFT JOIN statement_responses s ON s.respondent_id = b.respondent_id AND s.brand_id = b.brand_id AND s.statement = ?
       WHERE b.brand_id = ? AND b.aware = 1 AND r.wave BETWEEN ? AND ?`,
    )
    .get(statement, brand, w.start, w.end) as { agree_rate: number | null; other_rate: number | null };
  return (row.agree_rate ?? 0) - (row.other_rate ?? 0);
}

export async function diagnose(input: DiagnoseInput, opts: { narrate?: boolean } = {}): Promise<Diagnosis> {
  const brand = input.brand_id ?? ACCOUNT_BRAND;
  const metric = input.metric ?? "CONSIDERATION";
  const filters = input.filters ?? {};
  const current = windowEnding(input.end ?? LATEST_WAVE);
  const previous = previousWindow(current);
  const label = METRIC_LABEL[metric];
  const name = brandName(brand);

  // 1. Is the move real?
  const head = compare(brand, metric, current, previous, filters);
  const nEff = Math.min(head.previous.precision.n_eff, head.current.precision.n_eff);
  const mde = minimumDetectableChange(head.previous.value.percent, nEff);
  const verdict = head.test.significant
    ? `${label} ${head.test.diff < 0 ? "fell" : "rose"} ${Math.abs(head.test.diff * 100).toFixed(1)} pts — a real change, not noise (${fmtP(head.test.pValue)}).`
    : `${label} moved ${pts(head.test.diff)}, which is within normal variation here (the smallest change this base can reliably detect is ≈${(mde * 100).toFixed(0)} pts).`;

  // 2. Where in the funnel? Reach (awareness) vs conversion from awareness.
  const aw = compare(brand, "PROMPTED_AWARENESS", current, previous, filters);
  const convPrev = aw.previous.value.percent ? head.previous.value.percent / aw.previous.value.percent : 0;
  const convCur = aw.current.value.percent ? head.current.value.percent / aw.current.value.percent : 0;
  const locus =
    metric === "PROMPTED_AWARENESS"
      ? "the top of the funnel (reach)"
      : aw.test.significant && Math.sign(aw.test.diff) === Math.sign(head.test.diff) && Math.abs(convCur - convPrev) < 0.03
        ? "the top of the funnel — fewer people know the brand"
        : `conversion, not reach: awareness is ${aw.test.significant ? "also moving" : "steady"}, but ${pct(convPrev)} → ${pct(convCur)} of aware people now ${label.toLowerCase() === "consideration" ? "consider" : "reach " + label.toLowerCase()}`;

  // 3. Who moved? Shift-share contribution of every demographic slice.
  const dir = Math.sign(head.test.diff) || -1;
  const segs = DIMENSION_NAMES.flatMap((d) => segmentChanges(brand, metric, current, previous, filters, d))
    .map((s) => ({ ...s, indicator: s.sample.indicator }))
    .sort((a, b) => -dir * (a.contribution - b.contribution)); // biggest move in the headline direction first
  const segments = segs.slice(0, 6);

  // 4. Where is it concentrated? Intersect the top driver from the two strongest dimensions.
  let concentration: Diagnosis["concentration"] = null;
  const best = new Map<Dimension, SegmentChange>();
  for (const s of segs) if (!best.has(s.dimension) && Math.sign(s.contribution) === dir) best.set(s.dimension, s);
  const ranked = [...best.values()].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  // Values per dimension that moved the same way; a dimension where every value moved doesn't narrow anything.
  const narrowing = ranked
    .map((s) => {
      const sameDir = segs.filter((x) => x.dimension === s.dimension && x.test.significant && Math.sign(x.test.diff) === dir).map((x) => x.segment);
      const order = DIMENSIONS[s.dimension] as readonly string[];
      const values = (sameDir.length > 1 ? sameDir : [s.segment]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
      return { dimension: s.dimension, values }; // e.g. widen to 18–34 when both age bands moved
    })
    .filter((d) => d.values.length < DIMENSIONS[d.dimension].length && !filters[d.dimension])
    .slice(0, 2);
  if (narrowing.length) {
    const f: Filters = { ...filters };
    for (const d of narrowing) f[d.dimension] = d.values;
    const c = compare(brand, metric, current, previous, f);
    concentration = {
      label: describeFilters(f), filters: toFilterStrings(f), previous: c.previous.value.percent, current: c.current.value.percent,
      test: c.test, size: c.current.sample.size, indicator: c.current.sample.indicator,
    };
  }

  // 5. Which perception moved with it? Statement change × how strongly the statement relates to the metric.
  const statement_drivers = STATEMENTS.flatMap((st) => {
    const ch = statementChange(brand, st, current, previous, filters);
    if (!ch) return [];
    const lift = statementLift(brand, st, metric, previous);
    return [{ statement: st, previous: ch.previous.value.percent, current: ch.current.value.percent, test: ch.test, lift, score: ch.test.diff * lift }];
  }).sort((a, b) => -dir * (a.score - b.score));

  // 6. Who benefited? Competitors on the same metric, overall and inside the concentrated segment.
  const competitors = BRANDS.filter((b) => b.id !== brand)
    .map((b) => ({
      brand_id: b.id as BrandId, brand_name: b.name,
      test: compare(b.id, metric, current, previous, filters).test,
      segment_test: concentration ? compare(b.id, metric, current, previous, parseConc(concentration.filters)).test : null,
    }))
    .sort((a, b) => dir * (b.test.diff - a.test.diff) * -1);

  // 7. External signals: what AI assistants say (alternative data) + logged events.
  const ai = aiPerception(brand);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1);
  const inWin = (w: Window) => ai.filter((r) => r.wave >= w.start && r.wave <= w.end);
  const baselineRows = ai.filter((r) => r.wave < previous.start);
  const baseline = mean(baselineRows.map((r) => r.sentiment));
  const seenBefore = new Set(baselineRows.flatMap((r) => r.associations));
  const new_associations = [...new Set(ai.filter((r) => r.wave >= previous.start && r.wave <= current.end).flatMap((r) => r.associations))].filter((a) => !seenBefore.has(a));
  const firstMove = ai.find((r) => r.wave >= previous.start && Math.abs(r.sentiment - baseline) > 0.1);
  const ai_signal = {
    sentiment_before: mean(inWin(previous).map((r) => r.sentiment)),
    sentiment_after: mean(inWin(current).map((r) => r.sentiment)),
    new_associations,
    first_move: firstMove ? waveLabel(firstMove.wave) : null,
    sample_answer: ai.filter((r) => r.wave <= current.end).reverse().find((r) => r.sample_answer)?.sample_answer ?? null,
  };
  const evts = events(previous.start, current.end);
  // When matching timing, prefer what the team entered (logged, or added by hand on the Timeline) over web finds.
  const teamFirst = [...evts].sort((a, b) => Number(a.source === "web") - Number(b.source === "web"));

  // 8. Hypotheses, scored by the number of INDEPENDENT evidence lines that support them.
  const hypotheses: Hypothesis[] = [];
  let usedEvent: (typeof evts)[number] | undefined; // the event the perception hypothesis cites, so the competitor one cites another
  const boostStep =
    concentration && concentration.indicator !== "RELIABLE"
      ? `Make the segment read solid: ${concentration.label} is ${concentration.indicator} (${concentration.size} respondents) — see the reliability fixer.`
      : null;

  const top = statement_drivers[0];
  if (top && top.test.significant && Math.sign(top.test.diff) === dir && top.lift > 0.05) {
    const keyword = top.statement.toLowerCase().includes("value") ? /price|pric|value|premium|cost|cheap/i : new RegExp(top.statement.split(" ").pop()!, "i");
    const matching = ai_signal.new_associations.filter((a) => keyword.test(a));
    const evidence = [
      `Belief that ${name} "${top.statement.toLowerCase()}" moved ${pts(top.test.diff)} among people aware of it (${pct(top.previous)} → ${pct(top.current)}, ${fmtP(top.test.pValue)}).`,
      `It's a driver, not a bystander: people who hold that belief are ${(top.lift * 100).toFixed(0)} pts more likely to be at ${label.toLowerCase()}.`,
    ];
    const plainPoints = [
      `${dir < 0 ? "Down" : "Up"} ${points(top.test.diff)} (${whole(top.previous)} → ${whole(top.current)}) among people who know ${name}.`,
      `People who agree are ${points(top.lift)} more likely to ${VERB[metric]} ${name}, so this belief matters.`,
    ];
    let score = 2;
    if (matching.length || ai_signal.sentiment_after < ai_signal.sentiment_before - 0.08) {
      plainPoints.push(
        `AI assistants started describing ${name} as ${(matching.length ? matching : ai_signal.new_associations).slice(0, 2).map((a) => `"${a}"`).join(" and ")}${ai_signal.first_move ? ` from ${monthName(ai_signal.first_move)}` : ""}, before the survey moved.`,
      );
      score++;
      evidence.push(
        `AI assistants changed their description first${ai_signal.first_move ? ` (from ${ai_signal.first_move})` : ""}: new associations ${(matching.length ? matching : ai_signal.new_associations).slice(0, 3).map((a) => `"${a}"`).join(", ")}; sentiment ${ai_signal.sentiment_before.toFixed(2)} → ${ai_signal.sentiment_after.toFixed(2)}.`,
      );
    }
    // Which event does the timing line up with? For a value belief, a competitor that gained at the
    // same time cutting its prices or running offers (a price war); otherwise the brand's own price
    // change or launch. A brand's own price cut would read as the cause of a value drop, so it isn't
    // used for a value belief.
    const gainer = competitors.find((c) => c.test.significant && Math.sign(c.test.diff) === -dir);
    const own = top.statement.toLowerCase().includes("value") && gainer
      ? lastOfKinds(teamFirst.filter((e) => e.brand_id === gainer.brand_id), ["promotion", "pricing"])
      : teamFirst.find((e) => e.brand_id === brand && (e.kind === "pricing" || e.kind === "product"));
    if (own) usedEvent = own;
    if (own) {
      score++;
      evidence.push(`Timing lines up with a logged event: ${eventName(own)} (${waveLabel(own.wave)}).`);
      plainPoints.push(`It lines up with: ${eventName(own)} (${monthName(waveLabel(own.wave))}).`);
    }
    hypotheses.push({
      id: "perception",
      title: `Weaker "${top.statement.toLowerCase()}" perception is pulling ${label.toLowerCase()} ${dir < 0 ? "down" : "up"}`,
      confidence: score >= 4 ? "high" : score === 3 ? "medium" : "low",
      score, evidence,
      caveats: ["Survey data shows association, not proof — the statement and the metric could both be reacting to something else."],
      confirm_with: [`Add a one-wave diagnostic question next survey, e.g. "Why wouldn't you consider ${name}?"`, ...(boostStep ? [boostStep] : [])],
      plain: {
        title: `${dir < 0 ? "Fewer" : "More"} people see ${name} as "${top.statement.replace(/^Is /, "").toLowerCase()}"`,
        points: plainPoints,
        next_step: `Strengthen the "${top.statement.replace(/^Is /, "").toLowerCase()}" message, and ask "Why wouldn't you ${VERB[metric]} ${name}?" in the next survey to confirm the reason.`,
      },
    });
  }

  const winner = competitors[0];
  if (winner && winner.test.significant && Math.sign(winner.test.diff) === -dir) {
    const evidence = [`${winner.brand_name} ${label.toLowerCase()} moved ${pts(winner.test.diff)} over the same period (${fmtP(winner.test.pValue)}).`];
    const plainPoints = [`${winner.brand_name}'s ${label.toLowerCase()} ${winner.test.diff > 0 ? "rose" : "fell"} ${points(winner.test.diff)} over the same months.`];
    let score = 2;
    if (winner.segment_test && concentration && Math.sign(winner.segment_test.diff) === -dir) {
      plainPoints.push(
        `Among ${plainGroup(concentration.filters)}, where ${name} lost most, ${winner.brand_name} ${winner.segment_test.diff > 0 ? "rose" : "fell"} ${points(winner.segment_test.diff)}${winner.segment_test.significant ? "" : " (an early signal)"}.`,
      );
      score++;
      evidence.push(`Among ${concentration.label} — where ${name} lost most — ${winner.brand_name} moved ${pts(winner.segment_test.diff)}${winner.segment_test.significant ? "" : " (directional)"}.`);
    }
    // The winner's most telling move in the window: an offer, then a launch, then a campaign, then a price change.
    const ev = lastOfKinds(teamFirst.filter((e) => e.brand_id === winner.brand_id && e !== usedEvent), ["promotion", "product", "campaign", "pricing"]);
    if (ev) {
      score++;
      evidence.push(`${waveLabel(ev.wave)}: ${eventName(ev)}.`);
      plainPoints.push(`It lines up with: ${eventName(ev)} (${monthName(waveLabel(ev.wave))}).`);
    }
    hypotheses.push({
      id: "competitor",
      title: `${winner.brand_name} is picking up the people ${name} is losing`,
      confidence: score >= 4 ? "high" : score === 3 ? "medium" : "low",
      score, evidence,
      caveats: ["Inferred from aggregate movement — the survey doesn't follow the same people over time."],
      confirm_with: [`Check whether ${winner.brand_name} now leads on "${top?.statement ?? "key statements"}".`],
      plain: {
        title: `${winner.brand_name} is winning the people ${name} is losing`,
        points: plainPoints,
        next_step: `Compare ${name} with ${winner.brand_name} on the Statements page to see where ${winner.brand_name} now beats you.`,
      },
    });
  }

  if (metric !== "PROMPTED_AWARENESS" && aw.test.significant && Math.sign(aw.test.diff) === dir) {
    hypotheses.push({
      id: "reach", title: "Reach changed: fewer (or more) people know the brand", confidence: "medium", score: 2,
      evidence: [`Awareness moved ${pts(aw.test.diff)} (${fmtP(aw.test.pValue)}).`], caveats: [],
      confirm_with: ["Compare media weight and share of voice for the period."],
      plain: {
        title: `${aw.test.diff < 0 ? "Fewer" : "More"} people have heard of ${name}`,
        points: [`Awareness ${aw.test.diff < 0 ? "fell" : "rose"} ${points(aw.test.diff)} over the same months.`],
        next_step: "Check media spend and share of voice for those months.",
      },
    });
  }

  if (!head.test.significant) {
    // Don't explain noise: a cause for a change that isn't there is exactly the false story we must not tell.
    hypotheses.length = 0;
    hypotheses.push({
      id: "noise", title: "This is most likely noise", confidence: "high", score: 9, evidence: [verdict], caveats: [],
      confirm_with: ["Wait for the next wave, or widen the period / remove filters to get a bigger base."],
      plain: {
        title: "No real change: this is normal ups and downs",
        points: [`${label} went from ${whole(head.previous.value.percent)} to ${whole(head.current.value.percent)}. A move this size happens by chance in survey data.`],
        next_step: "Check again after the next survey, or look at a wider group or a longer period.",
      },
    });
  }

  // Decoys: events in the window that don't fit the pattern are named and ruled out. Only events from
  // brands whose own metric didn't move (a campaign that moved nothing can't explain this), at most four:
  // with a full market calendar, listing every event in six months would bury the answer.
  const moved = new Set(competitors.filter((c) => c.test.significant).map((c) => c.brand_id));
  const ruled_out = evts
    .filter((e) => (e.brand_id === brand ? !(e.kind === "pricing" || e.kind === "product") : !moved.has(e.brand_id as BrandId)))
    .slice(-4)
    .map((e) => `${eventName(e)} (${monthName(waveLabel(e.wave))}): the timing and the people affected don't match.`);
  if (metric === "USAGE") ruled_out.push("Seasonality: car buying peaks with end-of-year deals (Dec–Jan) and the March financial year-end, so compare the same season year on year before crediting a campaign.");

  hypotheses.sort((a, b) => b.score - a.score);

  const report: Diagnosis = {
    question: `Why did ${name}'s ${label.toLowerCase()} change?`,
    brand_id: brand, metric,
    periods: { current, previous, current_label: describeWindow(current), previous_label: describeWindow(previous) },
    filters: toFilterStrings(filters), filters_label: describeFilters(filters),
    headline: { ...head.test, mde, indicator: head.current.sample.indicator, verdict },
    funnel_stage: { awareness: aw.test, conversion: { previous: convPrev, current: convCur }, locus },
    segments, concentration, statement_drivers, competitors, ai_signal,
    events: evts.map((e) => ({ period: e.period, brand_name: e.brand_name, kind: e.kind, label: e.label, source: e.source, url: e.url, retailer: e.retailer, detail: e.detail })),
    plain: {
      real: head.test.significant,
      verdict: head.test.significant
        ? `${label} ${head.test.diff < 0 ? "fell" : "rose"} ${points(head.test.diff)}, from ${whole(head.previous.value.percent)} to ${whole(head.current.value.percent)}`
        : `${label} is steady at about ${whole(head.current.value.percent)}`,
      period: `${months(current)} vs ${months(previous)}`,
      stage:
        metric === "PROMPTED_AWARENESS" || !head.test.significant
          ? null
          : aw.test.significant
            ? `Awareness moved too, so part of it is how many people know ${name}.`
            : `Just as many people know ${name}, but fewer of them ${VERB[metric]} it.`,
      group: concentration && head.test.significant
        ? `${plainGroup(concentration.filters)}: ${whole(concentration.previous)} → ${whole(concentration.current)}${concentration.indicator === "DIRECTIONAL" ? " (an early signal)" : ""}`
        : null,
    },
    ruled_out, hypotheses,
    narrative: { text: "", source: "template" },
  };
  report.narrative = opts.narrate === false ? { text: templateNarrative(report), source: "template" } : await narrate(report);
  return report;
}

function parseConc(filters: string[]): Filters {
  const f: Filters = {};
  for (const s of filters) {
    const i = s.indexOf(":");
    const d = s.slice(0, i) as Dimension;
    (f[d] ??= []).push(s.slice(i + 1));
  }
  return f;
}

const whole = (x: number) => `${Math.round(x * 100)}%`;
/** "Jun–Aug 2026", or "Nov 2025–Jan 2026" across a year end. */
const months = (w: { start: number; end: number }) => {
  const [y1, y2] = [WAVES[w.start].slice(0, 4), WAVES[w.end].slice(0, 4)];
  return y1 === y2 ? `${waveLabel(w.start, false)}–${waveLabel(w.end, false)} ${y2}` : `${waveLabel(w.start, false)} ${y1}–${waveLabel(w.end, false)} ${y2}`;
};
/** Lower-cases the first letter to continue a sentence, but never a brand name ("BYD …"). */
const continueWith = (t: string) => (BRANDS.some((b) => t.startsWith(b.name)) ? t : t.charAt(0).toLowerCase() + t.slice(1));

/** "Age:18 to 24 years", "Age:25 to 34 years", "Region:Auckland" → "18–34-year-olds in Auckland". */
export function plainGroup(filters: string[]): string {
  const by = (d: string) => filters.filter((f) => f.startsWith(`${d}:`)).map((f) => f.slice(d.length + 1));
  const ages = by("Age").flatMap((a) => a.match(/\d+/g)?.map(Number) ?? []);
  const plus = by("Age").some((a) => a.includes("+"));
  const gender = by("Gender").map((g) => (g === "Female" ? "women" : g === "Male" ? "men" : g));
  const who = ages.length
    ? `${Math.min(...ages)}${plus ? "+" : `–${Math.max(...ages)}`}-year-old${gender.length === 1 ? ` ${gender[0]}` : "s"}`
    : gender.length === 1 ? gender[0] : "people";
  const where = by("Region");
  const income = incomeRange(by("Household income"));
  return [who, where.length ? `in ${where.join(" or ")}` : "", income ? `earning ${income}` : ""].filter(Boolean).join(" ");
}

/**
 * Adjacent income bands read as one range: "$50,000 - $99,999" + "$100,000 - $149,999" → "$50,000–$149,999";
 * a range from the lowest band reads "under $150,000", one up to the top band "$100,000 or more".
 */
export function incomeRange(bands: string[]): string {
  const order = DIMENSIONS["Household income"] as readonly string[];
  const idx = bands.map((b) => order.indexOf(b)).filter((i) => i >= 0).sort((x, y) => x - y);
  if (!idx.length) return "";
  const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  if (!contiguous || idx.length === 1) return idx.map((i) => order[i]).join(" or ");
  const amounts = (s: string) => s.match(/\$[\d,]+/g) ?? [];
  const lo = order[idx[0]];
  const hi = order[idx[idx.length - 1]];
  const top = amounts(hi).at(-1) ?? "";
  if (/and above/i.test(hi)) return `${amounts(lo)[0]} or more`;
  if (/less than/i.test(lo)) return `under $${(Number(top.replace(/[$,]/g, "")) + 1).toLocaleString("en-NZ")}`;
  return `${amounts(lo)[0]}–${top}`;
}

/** An event in a sentence: its label, led by the brand when the label doesn't name it (real campaign labels often don't). */
const eventName = (e: { label: string; brand_id: string }) => {
  const label = e.label.replace(/\s*\(fictional\)\s*$/i, "");
  const name = brandName(e.brand_id);
  return label.toLowerCase().includes(name.toLowerCase()) ? label : `${name} – ${label}`;
};
/** The latest event of the first kind in `kinds` that has one (events arrive in date order). */
function lastOfKinds<E extends { kind: string }>(evts: E[], kinds: string[]): E | undefined {
  for (const k of kinds) {
    const hit = evts.filter((e) => e.kind === k).at(-1);
    if (hit) return hit;
  }
  return undefined;
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "Aug 26" (a wave label) → "August 2026". */
export function monthName(label: string): string {
  const [mon, yy] = label.split(" ");
  const full = MONTHS.find((m) => m.toLowerCase().startsWith(mon.toLowerCase().slice(0, 3)));
  return full && yy ? `${full} 20${yy}` : label;
}

/** The summary used when no model is configured or the call fails: plain language, computed facts only. */
export function templateNarrative(r: Diagnosis): string {
  const name = brandName(r.brand_id);
  const p = r.plain;
  const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
  if (!p.real) return `${name}'s ${lower(p.verdict)} (${p.period}): normal ups and downs, so there's no real change to explain yet.`;
  const [h, h2] = r.hypotheses;
  const why = h ? ` Most likely because ${continueWith(h.plain.title)}${h2 ? `, and ${continueWith(h2.plain.title)}` : ""}.` : "";
  return `${name}'s ${lower(p.verdict)} (${p.period}), a real change${p.group ? `, biggest among ${p.group.split(":")[0]}` : ""}.${why}`;
}

const NARRATOR =
  "You write for a busy marketing lead, not a statistician. In 2 short plain-English sentences (under 50 words), say whether the change is real " +
  "and who it's concentrated among, then the most likely reason. The page shows the details and next steps, so don't repeat them. Use ONLY facts in the evidence JSON; never add causes, events or figures. " +
  "Whole-number percentages and points. Never mention p-values, sample sizes, bases, ranges or codes like RELIABLE/DIRECTIONAL. " +
  "Call a directional result 'an early signal'. Don't say 'conversion' or 'reach': say fewer people who know the brand are considering it.  Say once that survey data shows a link, not proof. Months by name, not 'Aug 26'. Plain text, no markdown.";

/** Optional: a model writes the summary, strictly from the computed evidence. Falls back to a template. */
async function narrate(r: Diagnosis): Promise<Diagnosis["narrative"]> {
  const template = { text: templateNarrative(r), source: "template" as const };
  if (process.env.FUNNEL_LAB_DISABLE_LLM === "1") return template;
  const evidence = `Evidence JSON:\n${JSON.stringify({ ...r, narrative: undefined })}`;
  try {
    if (llmProvider() === "openrouter") {
      const res = await openRouterComplete(
        // Reasoning models (DeepSeek included) spend part of max_tokens thinking, so leave room.
        { messages: [{ role: "system", content: NARRATOR }, { role: "user", content: evidence }], max_tokens: 4000 },
        60_000,
      );
      const c = res.choices[0];
      if (c?.finish_reason === "length") console.error(`[narrate] ${res.model} hit max_tokens; using the template summary`);
      const text = c?.finish_reason === "content_filter" || c?.finish_reason === "length" ? "" : c?.message.content?.trim();
      return text ? { text, source: "llm", model: res.model } : template;
    }
    const client = new Anthropic({ timeout: 45_000, maxRetries: 1 });
    const response = await client.beta.messages.create({
      model: ANTHROPIC_MODEL,
      max_tokens: 2000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      system: NARRATOR,
      messages: [{ role: "user", content: evidence }],
    });
    if (response.stop_reason === "refusal") return template;
    const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
    return text ? { text, source: "llm", model: response.model } : template;
  } catch (e) {
    console.error(`[narrate] model call failed; using the template summary: ${e instanceof Error ? e.message : e}`);
    return template;
  }
}
