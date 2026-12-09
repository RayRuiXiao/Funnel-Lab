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
// perception, the market calendar and the team's milestones)? → ranked, falsifiable hypotheses + how to confirm.

import Anthropic from "@anthropic-ai/sdk";
import {
  ACCOUNT_BRAND, BRANDS, DIMENSIONS, WAVES, DIMENSION_NAMES, LATEST_WAVE, METRIC_LABEL, STATEMENTS, brandName, plainGroup, waveLabel,
  type BrandId, type Dimension, type Filters, type Indicator, type Metric,
} from "../lib/domain.ts";
import { minimumDetectableChange, type ChangeTest } from "../lib/stats.ts";
import { cached } from "./cache.ts";
import { getDb } from "./db.ts";
import { ApiError } from "./errors.ts";
export { incomeRange, plainGroup } from "../lib/domain.ts";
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

export interface DiagnoseInput {
  brand_id?: BrandId;
  metric?: Metric;
  /** Last month of the later period (default: the latest). */
  end?: number;
  /** Last month of the earlier period to compare with (default: the period just before). */
  from?: number;
  /** Months in each period: a date range's length, or the Timeline's rolling average (default 3). */
  smoothing?: number;
  filters?: Filters;
}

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

/**
 * The evidence for a question is deterministic until the events table changes, so it's cached
 * (server/cache.ts) and only the summary is added per request. Copies are returned so a caller
 * can't change the cached report.
 */
export async function diagnose(input: DiagnoseInput, opts: { narrate?: boolean } = {}): Promise<Diagnosis> {
  const key = JSON.stringify(["diagnose", input.brand_id ?? ACCOUNT_BRAND, input.metric ?? "CONSIDERATION", input.filters ?? {}, input.smoothing ?? 3, input.end ?? LATEST_WAVE, input.from ?? null]);
  const base = await cached(key, () => computeDiagnosis(input));
  const report: Diagnosis = structuredClone(base);
  report.narrative = opts.narrate === false ? { text: templateNarrative(report), source: "template" } : await narrate(report);
  return report;
}

async function computeDiagnosis(input: DiagnoseInput): Promise<Diagnosis> {
  const brand = input.brand_id ?? ACCOUNT_BRAND;
  const metric = input.metric ?? "CONSIDERATION";
  const filters = input.filters ?? {};
  const size = input.smoothing ?? 3;
  const current = windowEnding(input.end ?? LATEST_WAVE, size);
  // The Timeline compares any month with the last one; the significance test needs the two periods apart.
  const previous = input.from === undefined ? previousWindow(current) : windowEnding(input.from, size);
  if (previous.end >= current.start) {
    throw new ApiError(400, "overlapping_periods", `The two periods overlap. Compare with a month at least ${size} months before the end month.`);
  }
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

  // 7. External signals: what AI assistants say (alternative data) + events (market calendar, the team's milestones, kept web finds).
  const ai = aiPerception(brand);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1);
  const inWin = (w: Window) => ai.filter((r) => r.wave >= w.start && r.wave <= w.end);
  // Baseline: the months before the earlier period, or the earlier period itself when it starts at the first month.
  const before = ai.filter((r) => r.wave < previous.start);
  const [baselineRows, watchFrom] = before.length ? [before, previous.start] : [inWin(previous), previous.end + 1];
  const baseline = mean(baselineRows.map((r) => r.sentiment));
  const seenBefore = new Set(baselineRows.flatMap((r) => r.associations));
  const watched = ai.filter((r) => r.wave >= watchFrom && r.wave <= current.end);
  const new_associations = [...new Set(watched.flatMap((r) => r.associations))].filter((a) => !seenBefore.has(a));
  const firstMove = watched.find((r) => Math.abs(r.sentiment - baseline) > 0.1);
  const ai_signal = {
    sentiment_before: mean(inWin(previous).map((r) => r.sentiment)),
    sentiment_after: mean(inWin(current).map((r) => r.sentiment)),
    new_associations,
    first_move: firstMove ? waveLabel(firstMove.wave) : null,
    sample_answer: ai.filter((r) => r.wave <= current.end).reverse().find((r) => r.sample_answer)?.sample_answer ?? null,
  };
  const evts = events(previous.start, current.end);
  const cited = new Set<number>(); // events a hypothesis cites: cited once, never listed as decoys

  // 8. Hypotheses, scored by the number of INDEPENDENT evidence lines that support them. Each reads the
  // right way round for a rise or a fall, and the next steps are for the client brand: when the brand
  // asked about is a competitor, the next step is what the client should do about it.
  const hypotheses: Hypothesis[] = [];
  const own = brand === ACCOUNT_BRAND;
  const ours = brandName(ACCOUNT_BRAND);
  const up = dir > 0;
  const boostStep =
    concentration && concentration.indicator !== "RELIABLE"
      ? `Make the segment reliable: ${concentration.label} is ${concentration.indicator} (${concentration.size} respondents) — see the reliability fixer.`
      : null;
  const cite = (e: Event) => {
    cited.add(e.id);
    return { evidence: `Timing lines up with ${SOURCE_WORDS[e.source]}: ${eventName(e)} (${waveLabel(e.wave)}).`, plain: linesUp(e) };
  };

  const top = statement_drivers[0];
  if (top && top.test.significant && Math.sign(top.test.diff) === dir && top.lift > 0.05) {
    const belief = top.statement.replace(/^Is /, "").toLowerCase();
    const isValue = belief.includes("value");
    const keyword = isValue ? /price|pric|value|premium|cost|cheap/i : new RegExp(top.statement.split(" ").pop()!, "i");
    const matching = ai_signal.new_associations.filter((a) => keyword.test(a));
    const evidence = [
      `Belief that ${name} "${top.statement.toLowerCase()}" moved ${pts(top.test.diff)} among people aware of it (${pct(top.previous)} → ${pct(top.current)}, ${fmtP(top.test.pValue)}).`,
      `It's a driver, not a bystander: people who hold that belief are ${(top.lift * 100).toFixed(0)} pts more likely to be at ${label.toLowerCase()}.`,
    ];
    const plainPoints = [
      `${up ? "Up" : "Down"} ${points(top.test.diff)} (${whole(top.previous)} → ${whole(top.current)}) among people who know ${name}.`,
      `People who agree are ${points(top.lift)} more likely to ${VERB[metric]} ${name}, so this belief matters.`,
    ];
    let score = 2;
    const aiMoved = up ? ai_signal.sentiment_after > ai_signal.sentiment_before + 0.08 : ai_signal.sentiment_after < ai_signal.sentiment_before - 0.08;
    if (matching.length || aiMoved) {
      plainPoints.push(
        `AI assistants started describing ${name} as ${(matching.length ? matching : ai_signal.new_associations).slice(0, 2).map((a) => `"${a}"`).join(" and ")}${ai_signal.first_move ? ` from ${monthName(ai_signal.first_move)}` : ""}, before the survey moved.`,
      );
      score++;
      evidence.push(
        `AI assistants changed their description first${ai_signal.first_move ? ` (from ${ai_signal.first_move})` : ""}: new associations ${(matching.length ? matching : ai_signal.new_associations).slice(0, 3).map((a) => `"${a}"`).join(", ")}; sentiment ${ai_signal.sentiment_before.toFixed(2)} → ${ai_signal.sentiment_after.toFixed(2)}.`,
      );
    }
    // Which event does the timing line up with? A value belief that fell: a competitor gaining at the same
    // time with offers or price cuts (a price war). One that rose: the brand's own offers or price cuts.
    // Any other belief: the brand's own launch, campaign or price change.
    const gainer = competitors.find((c) => c.test.significant && Math.sign(c.test.diff) === -dir);
    const ev = isValue
      ? up ? pickEvent(evts, brand, ["promotion", "pricing"], cited) : gainer && pickEvent(evts, gainer.brand_id, ["promotion", "pricing"], cited)
      : pickEvent(evts, brand, ["product", "campaign", "pricing"], cited);
    if (ev) {
      const c = cite(ev);
      score++;
      evidence.push(c.evidence);
      plainPoints.push(c.plain);
    }
    hypotheses.push({
      id: "perception",
      title: `${up ? "Stronger" : "Weaker"} "${top.statement.toLowerCase()}" perception is pulling ${label.toLowerCase()} ${up ? "up" : "down"}`,
      confidence: score >= 4 ? "high" : score === 3 ? "medium" : "low",
      score, evidence,
      caveats: ["Survey data shows association, not proof — the statement and the metric could both be reacting to something else."],
      confirm_with: own
        ? [`Add a one-wave diagnostic question next survey, e.g. "Why wouldn't you consider ${name}?"`, ...(boostStep ? [boostStep] : [])]
        : [`Track ${name} and ${ours} on "${top.statement}" next wave.`],
      plain: {
        title: `${up ? "More" : "Fewer"} people see ${name} as "${belief}"`,
        points: plainPoints,
        next_step: own
          ? `Strengthen the "${belief}" message, and ask "Why wouldn't you ${VERB[metric]} ${name}?" in the next survey to confirm the reason.`
          : up
            ? `Compare ${ours} with ${name} on "${belief}" on the Statements page, and decide how ${ours} answers it.`
            : `${name} is losing ground on "${belief}": see whether ${ours} can win those people with its own "${belief}" message.`,
      },
    });
  }

  // A competitor moving the opposite way: who the brand is winning people from, or losing them to.
  const rival = competitors[0];
  if (rival && rival.test.significant && Math.sign(rival.test.diff) === -dir) {
    const [winner, loser] = up ? [name, rival.brand_name] : [rival.brand_name, name];
    const evidence = [`${rival.brand_name} ${label.toLowerCase()} moved ${pts(rival.test.diff)} over the same period (${fmtP(rival.test.pValue)}).`];
    const plainPoints = [`${rival.brand_name}'s ${label.toLowerCase()} ${rival.test.diff > 0 ? "rose" : "fell"} ${points(rival.test.diff)} over the same months.`];
    let score = 2;
    if (rival.segment_test && concentration && Math.sign(rival.segment_test.diff) === -dir) {
      const where = `${up ? "gained" : "lost"} most`;
      plainPoints.push(
        `Among ${plainGroup(concentration.filters)}, where ${name} ${where}, ${rival.brand_name} ${rival.segment_test.diff > 0 ? "rose" : "fell"} ${points(rival.segment_test.diff)}${rival.segment_test.significant ? "" : " (an early signal)"}.`,
      );
      score++;
      evidence.push(`Among ${concentration.label} — where ${name} ${where} — ${rival.brand_name} moved ${pts(rival.segment_test.diff)}${rival.segment_test.significant ? "" : " (directional)"}.`);
    }
    // When the brand fell: the gaining competitor's most telling move (an offer, then a launch, a campaign,
    // a price change). When it rose, its own moves are the perception and campaign causes instead.
    const ev = up ? undefined : pickEvent(evts, rival.brand_id, ["promotion", "product", "campaign", "pricing"], cited);
    if (ev) {
      const c = cite(ev);
      score++;
      evidence.push(c.evidence);
      plainPoints.push(c.plain);
    }
    hypotheses.push({
      id: "competitor",
      title: `${winner} is picking up the people ${loser} is losing`,
      confidence: score >= 4 ? "high" : score === 3 ? "medium" : "low",
      score, evidence,
      caveats: ["Inferred from aggregate movement — the survey doesn't follow the same people over time."],
      confirm_with: [`Check whether ${winner} now leads on "${top?.statement ?? "key statements"}".`],
      plain: {
        title: `${winner} is winning the people ${loser} is losing`,
        points: plainPoints,
        next_step:
          winner === ours ? `Find out what's winning these people from ${loser}, and keep doing it.`
          : loser === ours ? `Compare ${ours} with ${winner} on the Statements page to see where ${winner} now beats you.`
          : `Check whether ${winner} is also taking people from ${ours}: compare them on the Statements page.`,
      },
    });
  }

  if (metric !== "PROMPTED_AWARENESS" && aw.test.significant && Math.sign(aw.test.diff) === dir) {
    hypotheses.push({
      id: "reach", title: `Reach changed: ${aw.test.diff < 0 ? "fewer" : "more"} people know ${name}`, confidence: "medium", score: 2,
      evidence: [`Awareness moved ${pts(aw.test.diff)} (${fmtP(aw.test.pValue)}).`], caveats: [],
      confirm_with: ["Compare media weight and share of voice for the period."],
      plain: {
        title: `${aw.test.diff < 0 ? "Fewer" : "More"} people have heard of ${name}`,
        points: [`Awareness ${aw.test.diff < 0 ? "fell" : "rose"} ${points(aw.test.diff)} over the same months.`],
        next_step: own ? "Check media spend and share of voice for those months." : `Check ${name}'s advertising in those months against ${ours}'s share of voice.`,
      },
    });
  }

  // The season: buying, and the showroom visits and test drives before it, peak with end-of-year deals
  // (Dec–Jan) and the March financial year-end. When the two periods hold different numbers of those months
  // and the move goes the season's way, the season is a cause in its own right, ranked ahead of a campaign,
  // and the same months a year earlier show how much of the move is more than the season.
  const peaksNow = peakMonths(current);
  const peaksBefore = peakMonths(previous);
  if (head.test.significant && (metric === "USAGE" || metric === "INVESTIGATION") && peaksNow !== peaksBefore && Math.sign(peaksNow - peaksBefore) === dir) {
    const yearEarlier = { start: current.start - 12, end: current.end - 12 };
    const yoy = yearEarlier.start >= 0 ? compare(brand, metric, current, yearEarlier, filters) : null;
    const beyond = yoy?.test.significant && Math.sign(yoy.test.diff) === dir; // more than the season: something else too
    const count = (n: number) => (n === 0 ? "none" : `${n}`);
    const when = `The later months include ${count(peaksNow)} of the peak buying months (December, January, March); the earlier ones ${count(peaksBefore)}.`;
    const evidence = [when];
    const plainPoints = [when];
    if (yoy) {
      evidence.push(`Against the same months a year earlier (${months(yearEarlier)}), ${label.toLowerCase()} moved ${pts(yoy.test.diff)} (${yoy.test.significant ? fmtP(yoy.test.pValue) : "within normal variation"}).`);
      plainPoints.push(
        yoy.test.significant
          ? `Against the same months a year earlier, it ${yoy.test.diff > 0 ? "rose" : "fell"} ${points(yoy.test.diff)}: ${beyond ? "more than the season alone" : "the other way"}.`
          : `Against the same months a year earlier, it's about the same: the season explains it.`,
      );
    }
    hypotheses.push({
      id: "seasonality",
      title: `Seasonal: ${up ? "the peak buying months lift" : "the peak buying months are behind it, lowering"} ${label.toLowerCase()}`,
      confidence: beyond ? "medium" : "high", score: beyond ? 2 : 3,
      evidence,
      caveats: beyond ? ["The same months a year earlier moved too, so the season isn't the whole story."] : [],
      confirm_with: ["Compare the same months a year earlier (Comparison › Same period last year)."],
      plain: {
        title: up ? "The buying season lifts it" : "The buying season is over",
        points: plainPoints,
        next_step: beyond
          ? `Compare the same months a year earlier before crediting a ${own ? "campaign" : "competitor's campaign"}: part of this is the season.`
          : "Compare the same months a year earlier (Comparison › Same period last year) before crediting a campaign.",
      },
    });
  }

  // A rise the brand's own campaign, offer or launch lines up with (once nothing above already cites one).
  // This is where the team's own milestones and kept web finds matter most: e.g. a giveaway they found.
  const ownCited = [...cited].some((id) => evts.find((e) => e.id === id)?.brand_id === brand);
  const campaign = up && !ownCited ? pickEvent(evts.filter((e) => e.wave >= previous.end), brand, ["campaign", "promotion", "product"], cited) : undefined;
  if (campaign && head.test.significant) {
    const c = cite(campaign);
    const what = KIND_WORD[campaign.kind] ?? "campaign";
    const evidence = [c.evidence];
    const plainPoints = [c.plain];
    let score = 2;
    if (concentration?.test.significant) {
      score++;
      evidence.push(`The rise is concentrated among ${concentration.label} (${pts(concentration.test.diff)}).`);
      plainPoints.push(`The rise is biggest among ${plainGroup(concentration.filters)}: check that's who the ${what} was aimed at.`);
    }
    hypotheses.push({
      id: "campaign",
      title: `${name}'s own ${what} lines up with the rise`,
      confidence: score >= 3 ? "medium" : "low",
      score, evidence,
      caveats: ["Timing alone doesn't prove the campaign caused it."],
      confirm_with: [own ? "Compare with the campaign's own results (test drives, enquiries, sales) for those months." : `Look at what ${name}'s ${what} offered and who it targeted.`],
      plain: {
        title: `${name}'s ${what} lines up with the rise`,
        points: plainPoints,
        next_step: own
          ? `Check the ${what}'s own results (test drives, enquiries) for those months, and plan the next one.`
          : `${name}'s ${what} is working: decide whether ${ours} needs a response for these buyers.`,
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
  } else if (!hypotheses.length) {
    // A real move nothing explains yet: say so, and point at where the missing cause could come from.
    hypotheses.push({
      id: "unexplained", title: "A real change with no matching cause in the data yet", confidence: "low", score: 1,
      evidence: [`No perception, competitor or awareness move lines up, and no ${name} campaign is on the timeline for ${months({ start: previous.start, end: current.end })}.`],
      caveats: ["Something not on the timeline (a campaign, an offer, news) may explain it."],
      confirm_with: [`Use Find campaigns on the Timeline to look for ${name}'s campaigns in those months.`],
      plain: {
        title: "Nothing on the timeline explains it yet",
        points: [`${name}'s perceptions, competitors and awareness didn't move with it, and no ${name} campaign is on the timeline for those months.`],
        next_step: `Use Find campaigns on the Timeline to look for ${name}'s campaigns in those months, or add a milestone if you know what happened.`,
      },
    });
  }

  // Decoys: events in the window that don't fit the pattern are named and ruled out. Only events from
  // brands whose own metric didn't move (a campaign that moved nothing can't explain this), and none a
  // cause cites, at most four: with a full market calendar, listing every event would bury the answer.
  const moved = new Set(competitors.filter((c) => c.test.significant).map((c) => c.brand_id));
  const plausibleOwn = (e: Event) => (up ? ["campaign", "promotion", "product", "pricing"] : ["pricing", "product"]).includes(e.kind);
  const ruled_out = evts
    .filter((e) => !cited.has(e.id) && (e.brand_id === brand ? !plausibleOwn(e) : !moved.has(e.brand_id as BrandId)))
    .slice(-4)
    .map((e) => `${eventName(e)} (${monthName(waveLabel(e.wave))}): the timing and the people affected don't match.`);
  if (metric === "USAGE" && !hypotheses.some((h) => h.id === "seasonality")) {
    ruled_out.push("Seasonality: car buying peaks with end-of-year deals (Dec–Jan) and the March financial year-end, so compare the same season year on year before crediting a campaign.");
  }

  // Most evidence first; on a tie, the brand's own story (its perception, then the season, then its campaign) before rivals and reach.
  const ORDER = ["noise", "perception", "seasonality", "campaign", "competitor", "reach", "unexplained"];
  hypotheses.sort((a, b) => b.score - a.score || ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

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
            : `Just as many people know ${name}, but ${head.test.diff > 0 ? "more" : "fewer"} of them ${VERB[metric]} it.`,
      group: concentration && head.test.significant
        ? `${plainGroup(concentration.filters)}: ${whole(concentration.previous)} → ${whole(concentration.current)}${concentration.indicator === "DIRECTIONAL" ? " (an early signal)" : ""}`
        : null,
    },
    ruled_out, hypotheses,
    narrative: { text: "", source: "template" },
  };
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
/** "Jun–Aug 2026", "Nov 2025–Jan 2026" across a year end, or "Dec 2025" for one month. */
const months = (w: { start: number; end: number }) => {
  const [y1, y2] = [WAVES[w.start].slice(0, 4), WAVES[w.end].slice(0, 4)];
  if (w.start === w.end) return `${waveLabel(w.end, false)} ${y2}`;
  return y1 === y2 ? `${waveLabel(w.start, false)}–${waveLabel(w.end, false)} ${y2}` : `${waveLabel(w.start, false)} ${y1}–${waveLabel(w.end, false)} ${y2}`;
};
/** Lower-cases the first letter to continue a sentence, but never a brand name ("BYD …"). */
const continueWith = (t: string) => (BRANDS.some((b) => t.startsWith(b.name)) ? t : t.charAt(0).toLowerCase() + t.slice(1));

/** An event in a sentence: its label, led by the brand when the label doesn't name it (real campaign labels often don't). */
const eventName = (e: { label: string; brand_id: string }) => {
  const label = e.label.replace(/\s*\(fictional\)\s*$/i, "");
  const name = brandName(e.brand_id);
  return label.toLowerCase().includes(name.toLowerCase()) ? label : `${name} – ${label}`;
};
type Event = ReturnType<typeof events>[number];
/** Ranks the team's own entries first: a milestone they added, then a web find they kept, then the market calendar. */
const SOURCE_RANK: Record<EventSource, number> = { manual: 0, web: 1, logged: 2 };
/** How a cause names where its event came from, so the team sees their own milestones being used. */
const SOURCE_WORDS: Record<EventSource, string> = { manual: "your team's milestone", web: "a campaign your team found and kept", logged: "a campaign on the market calendar" };
/** Car buying peaks with end-of-year deals (Dec–Jan) and the March financial year-end: how many of those months a period holds. */
const PEAK_MONTHS = new Set(["12", "01", "03"]);
const peakMonths = (w: Window) => WAVES.slice(w.start, w.end + 1).filter((d) => PEAK_MONTHS.has(d.slice(5, 7))).length;

const KIND_WORD: Record<string, string> = { campaign: "campaign", promotion: "offer", product: "launch", pricing: "price change", seasonality: "season" };
/**
 * The event that best explains a move for `brand`: the team's own entries first, then the kind that
 * best fits (`kinds` in order of preference), then the latest. Skips events another cause already cites.
 */
export function pickEvent<E extends { id: number; brand_id: string; kind: string; source: EventSource; wave: number }>(
  evts: E[], brand: string, kinds: string[], skip: Set<number>,
): E | undefined {
  return evts
    .filter((e) => e.brand_id === brand && kinds.includes(e.kind) && !skip.has(e.id))
    .sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || b.wave - a.wave)[0];
}
const linesUp = (e: Event) =>
  `It lines up with${e.source === "logged" ? "" : ` ${SOURCE_WORDS[e.source]}`}: ${eventName(e)} (${monthName(waveLabel(e.wave))}).`;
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
