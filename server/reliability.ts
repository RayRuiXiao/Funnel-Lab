// Reliability fixer: "how much can I trust this cut, and what would make it reliable?"
//
// Tracksuit's indicator (RELIABLE / DIRECTIONAL / INSUFFICIENT) says THAT a cut
// is weak. This module says WHY, in plain language, and tries the fixes for you:
//   1. use more months of data: a longer date range or rolling average (free, instant)
//   2. widen or drop a filter (free, instant)
//   3. boost the sample for this niche (paid, ~3 months) → a lead for the
//      account team, never a self-serve checkout
// It deliberately avoids a "% confident" score: confidence is fixed at 95%;
// what changes with the base is PRECISION, so we show a range and the smallest
// change the base can detect.

import { DIMENSIONS, INDICATOR_RANK, LATEST_WAVE, METRIC_LABEL, type BrandId, type Dimension, type Filters, type Indicator, type Metric } from "../lib/domain.ts";
import { RELIABLE_MIN_N, minimumDetectableChange } from "../lib/stats.ts";
import { getDb } from "./db.ts";
import { describeFilters, describeWindow, metricPoint, sampleFor, toFilterStrings, windowEnding } from "./metrics.ts";

export const STATUS: Record<Indicator, { label: string; tone: "green" | "amber" | "red"; meaning: string }> = {
  RELIABLE: { label: "Reliable", tone: "green", meaning: "Safe to report and act on." },
  DIRECTIONAL: { label: "Directional", tone: "amber", meaning: "Good for spotting a trend — don't make a big call on it alone." },
  INSUFFICIENT: { label: "Too thin to act on", tone: "red", meaning: "Too few people to read reliably." },
};

export interface Fix {
  kind: "extend_period" | "widen_filter" | "remove_filter" | "boost";
  title: string;
  detail: string;
  cost: "free" | "paid";
  result: { indicator: Indicator; size: number } | null;
  apply?: { smoothing?: number; filters?: string[] };
  boost?: BoostEstimate;
}

export interface BoostEstimate {
  target_indicator: Indicator;
  extra_completes_per_month: [number, number];
  months_until_readable: number;
  incidence: number; // share of the category sample this niche represents
  feasibility: "standard" | "hard-to-reach";
  notes: string[];
}

/** `max_smoothing`: the longest period the page can show; longer-period fixes past it aren't offered. */
export interface ReliabilityQuery { filters: Filters; metric: Metric; brand_id: BrandId; end?: number; smoothing?: number; max_smoothing?: number }

const pctTxt = (x: number) => `${Math.round(x * 100)}%`;

export function estimateBoost(filters: Filters, end: number, smoothing: number): BoostEstimate {
  const w = windowEnding(end, smoothing);
  const s = sampleFor(w, filters);
  const total = sampleFor(w, {});
  const incidence = total.size ? s.size / total.size : 0;
  const gap = Math.max(0, RELIABLE_MIN_N - s.size);
  const months = w.end - w.start + 1;
  const low = Math.ceil(gap / months);
  // Upper bound allows for responses removed by quality checks and for boosted
  // respondents being weighted back to the population (less precision per complete).
  const high = Math.ceil(low * 1.35);
  // Three short notes: timing, the one thing that matters most about this group, and cost.
  const hard = incidence < 0.03;
  const notes = [
    months > 1 ? `Runs monthly. The first full read lands after ${months} months.` : "Runs monthly. The first read lands next month.",
    hard
      ? `Hard to reach (${(incidence * 100).toFixed(1)}% of buyers), so each extra person costs more.`
      : Object.keys(filters).length >= 3
        ? "Several groups stacked: a broader group may answer the same question for less."
        : "A standard group to reach.",
    "A request, not an order: no cost until you agree a quote with your Brand Champion.",
  ];
  return { target_indicator: "RELIABLE", extra_completes_per_month: [low, high], months_until_readable: months, incidence, feasibility: hard ? "hard-to-reach" : "standard", notes };
}

export function reliabilityReport(q: ReliabilityQuery) {
  const end = q.end ?? LATEST_WAVE;
  const smoothing = q.smoothing ?? 3;
  const w = windowEnding(end, smoothing);
  const pt = metricPoint(q.brand_id, q.metric, w, q.filters);
  const ind = pt.sample.indicator;
  const [lo, hi] = pt.precision.ci;
  const mde = minimumDetectableChange(pt.value.percent, pt.precision.n_eff);
  const status = STATUS[ind];

  const plain =
    pt.sample.size === 0
      ? "No respondents match this combination."
      : `${METRIC_LABEL[q.metric]} reads ${pctTxt(pt.value.percent)}, but realistically anywhere from ${pctTxt(lo)} to ${pctTxt(hi)}. ` +
        `Changes smaller than ~${Math.max(1, Math.round(mde * 100))} pts can't be told apart from noise.`;

  // ---- try the free fixes ----
  const candidates: (Fix & { disruption: number })[] = [];
  const tryCut = (filters: Filters, sm: number) => {
    const s = sampleFor(windowEnding(end, sm), filters);
    return { indicator: s.indicator, size: s.size };
  };

  if (ind !== "RELIABLE") {
    for (const sm of [6, 12].filter((m) => m > smoothing && m <= end + 1 && m <= (q.max_smoothing ?? 12))) {
      const r = tryCut(q.filters, sm);
      candidates.push({
        // Neutral words: the dashboard shows this as a longer date range or a longer rolling average.
        kind: "extend_period", title: `Use ${sm} months of data`,
        detail: "A longer date range or rolling average: more people, but slower to show change.",
        cost: "free", result: r, apply: { smoothing: sm }, disruption: sm === 6 ? 1 : 2,
      });
    }
    for (const d of Object.keys(q.filters) as Dimension[]) {
      const vals = q.filters[d]!;
      // widen: add the neighbouring band(s) on an ordered dimension
      if (d === "Age" || d === "Household income") {
        const all = DIMENSIONS[d] as readonly string[];
        const idx = vals.map((v) => all.indexOf(v)).sort((a, b) => a - b);
        const neighbours = [idx[0] - 1, idx.at(-1)! + 1].filter((i) => i >= 0 && i < all.length).map((i) => all[i]);
        for (const n of neighbours) {
          const f = { ...q.filters, [d]: [...vals, n] };
          candidates.push({
            kind: "widen_filter", title: d === "Household income" ? "Add the next income band" : `Add ${n}`,
            detail: "Stays close to your group, with more people.",
            cost: "free", result: tryCut(f, smoothing), apply: { filters: toFilterStrings(f) }, disruption: 1.5,
          });
        }
      }
      const { [d]: _drop, ...rest } = q.filters;
      candidates.push({
        kind: "remove_filter", title: `Remove the ${d === "Household income" ? "income" : d.toLowerCase()} filter`,
        detail: `Includes all ${d === "Gender" ? "genders" : d === "Region" ? "regions" : d === "Age" ? "ages" : "incomes"}.`,
        cost: "free", result: tryCut(rest, smoothing), apply: { filters: toFilterStrings(rest) }, disruption: 3,
      });
    }
  }

  // Best fixes first: reaches a better indicator, then least disruptive, then bigger base.
  const free = candidates
    .filter((c) => c.result && INDICATOR_RANK[c.result.indicator] > INDICATOR_RANK[ind])
    .sort((a, b) => INDICATOR_RANK[b.result!.indicator] - INDICATOR_RANK[a.result!.indicator] || a.disruption - b.disruption || b.result!.size - a.result!.size)
    .slice(0, 3)
    .map(({ disruption: _d, ...fix }) => fix);

  const fixes: Fix[] = [...free];
  if (ind !== "RELIABLE" && pt.sample.size > 0) {
    const est = estimateBoost(q.filters, end, smoothing);
    fixes.push({
      kind: "boost",
      title: "Boost this group",
      detail: `${est.extra_completes_per_month[0]}–${est.extra_completes_per_month[1]} extra people a month for ${est.months_until_readable} months.`,
      cost: "paid", result: { indicator: "RELIABLE", size: RELIABLE_MIN_N }, boost: est,
    });
  }

  return {
    filters: toFilterStrings(q.filters),
    group: describeFilters(q.filters),
    period: describeWindow(w),
    metric: q.metric,
    brand_id: q.brand_id,
    sample: pt.sample,
    status: { ...status, indicator: ind },
    value: pt.value.percent,
    range: [lo, hi] as [number, number],
    smallest_detectable_change: mde,
    plain_language: plain,
    fixes,
  };
}

// ---------- boost leads (handed to the account team) ----------
export function createBoostLead(input: { filters: Filters; end?: number; smoothing?: number; requested_via: "dashboard" | "chat" | "mcp"; note?: string }) {
  const est = estimateBoost(input.filters, input.end ?? LATEST_WAVE, input.smoothing ?? 3);
  const res = getDb()
    .prepare(
      `INSERT INTO boost_leads (created_at, filters, target_indicator, extra_completes_low, extra_completes_high, months, incidence, requested_via, note)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      new Date().toISOString(), JSON.stringify(toFilterStrings(input.filters)), est.target_indicator,
      est.extra_completes_per_month[0], est.extra_completes_per_month[1], est.months_until_readable, est.incidence, input.requested_via, input.note ?? null,
    );
  return { id: Number(res.lastInsertRowid), status: "new" as const, group: describeFilters(input.filters), estimate: est, next_step: "Your Brand Champion will be in touch to confirm feasibility and pricing." };
}

export function listBoostLeads() {
  return (getDb().prepare("SELECT * FROM boost_leads ORDER BY id DESC").all() as unknown as Record<string, unknown>[]).map((r) => ({
    ...r,
    filters: JSON.parse(String(r.filters)) as string[],
  }));
}
