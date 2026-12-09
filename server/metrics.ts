// Query layer. Every number is computed from respondent-level rows at request
// time, so any filter combination gets an honest base, weighted estimate,
// confidence interval and significance test. (At Tracksuit scale the common
// cuts would be pre-aggregated by a monthly batch job; see docs/ARCHITECTURE.md.)
//
// Output shapes follow Tracksuit API v2 naming (docs/RESEARCH.md S5–S10).

import type { SQLInputValue } from "node:sqlite";
import {
  BRANDS, CATEGORY_VIEW, CONVERSION_METRICS, DIMENSIONS, DIMENSION_COLUMN, DIMENSION_NAMES, LATEST_WAVE, LATEST_YEAR_START, METRICS, STATEMENTS, WAVES,
  brandName, waveLabel,
  type BrandId, type ConversionMetric, type Dimension, type Filters, type Indicator, type Metric, type MetricPoint, type Sample,
} from "../lib/domain.ts";
import { indicatorFor, kishNeff, marginOfError, twoProportionTest, wilson, type ChangeTest } from "../lib/stats.ts";
import { getDb } from "./db.ts";
import { ApiError } from "./errors.ts";

export { LATEST_WAVE };
const METRIC_COL: Record<Metric, "aware" | "consider" | "investigate" | "usage" | "prefer"> = {
  PROMPTED_AWARENESS: "aware", CONSIDERATION: "consider", INVESTIGATION: "investigate", USAGE: "usage", PREFERENCE: "prefer",
};

// ---------- periods & smoothing ----------
export interface Window { start: number; end: number }
export const windowEnding = (end: number, size = 3): Window => ({ start: Math.max(0, end - size + 1), end });
/** The previous non-overlapping window of the same size (needed for an independent-samples test). */
export const previousWindow = (w: Window): Window => {
  const size = w.end - w.start + 1;
  return { start: Math.max(0, w.start - size), end: Math.max(0, w.start - 1) };
};
export const windowSize = (w: Window) => w.end - w.start + 1;

export function parseSmoothing(s: string | undefined): number {
  if (!s) return 3;
  const m = /^(\d{1,2})mo$/.exec(s);
  const n = s === "1y" ? 12 : m ? Number(m[1]) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 12) throw new ApiError(400, "invalid_smoothing_value", `smoothing must be 1mo–12mo or 1y, got "${s}"`);
  return n;
}

export function waveIndex(period: string | undefined, fallback: number, field: string): number {
  if (!period) return fallback;
  if (!/^\d{4}-\d{2}-01$/.test(period)) throw new ApiError(400, "bad_request", `${field} must be the first day of a month (YYYY-MM-01)`);
  const i = WAVES.indexOf(period);
  if (i < 0) throw new ApiError(422, "validation_failed", `${field} ${period} is outside the available waves (${WAVES[0]} – ${WAVES[LATEST_WAVE]})`);
  return i;
}

export function describeWindow(w: Window): string {
  return w.start === w.end ? waveLabel(w.end) : `${waveLabel(w.start)} – ${waveLabel(w.end)}`;
}

// ---------- filters ----------
/** Parse v2-style filters: ["Age:18 to 24 years","Gender:Female"] or [{name,value}]. Same name = OR, different names = AND. */
export function parseFilters(raw: unknown): Filters {
  if (raw === undefined || raw === null || raw === "") return {};
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try { arr = JSON.parse(raw); } catch { throw new ApiError(400, "invalid_filter_string", "filters must be a JSON array, e.g. [\"Age:18 to 24 years\"]"); }
  }
  if (!Array.isArray(arr)) throw new ApiError(400, "invalid_filter_string", "filters must be a JSON array");
  const out: Filters = {};
  for (const item of arr) {
    let name: string, value: string;
    if (typeof item === "string") {
      const i = item.indexOf(":");
      if (i < 0) throw new ApiError(400, "invalid_filter_string", `"${item}" has no ":" separator`);
      name = item.slice(0, i).trim();
      value = item.slice(i + 1).trim();
    } else if (item && typeof item === "object" && "name" in item && "value" in item) {
      name = String((item as { name: unknown }).name);
      value = String((item as { value: unknown }).value);
    } else throw new ApiError(400, "invalid_filter_string", "each filter must be \"Name:Value\" or {name, value}");
    const dim = DIMENSION_NAMES.find((d) => d.toLowerCase() === name.toLowerCase());
    const val = dim && (DIMENSIONS[dim] as readonly string[]).find((v) => v.toLowerCase() === value.toLowerCase());
    if (!dim || !val) throw new ApiError(400, "invalid_filter_string", `"${name}:${value}" is not a dimension in this category view (see GET /v2/category-views/{id})`);
    (out[dim] ??= []).includes(val) || out[dim]!.push(val);
  }
  for (const d of DIMENSION_NAMES) if (out[d]?.length === DIMENSIONS[d].length) delete out[d]; // all values = no filter
  return out;
}

export const toFilterStrings = (f: Filters): string[] => DIMENSION_NAMES.flatMap((d) => (f[d] ?? []).map((v) => `${d}:${v}`));
export function describeFilters(f: Filters): string {
  const parts = DIMENSION_NAMES.filter((d) => f[d]?.length).map((d) => f[d]!.join(" or "));
  return parts.length ? parts.join(" · ") : "All category buyers";
}

function whereFor(w: Window, filters: Filters): { sql: string; params: SQLInputValue[] } {
  const clauses = ["r.wave BETWEEN ? AND ?"];
  const params: SQLInputValue[] = [w.start, w.end];
  for (const d of DIMENSION_NAMES) {
    const vals = filters[d];
    if (!vals?.length) continue;
    clauses.push(`r.${DIMENSION_COLUMN[d]} IN (${vals.map(() => "?").join(",")})`); // column from whitelist; values bound
    params.push(...vals);
  }
  return { sql: clauses.join(" AND "), params };
}

// ---------- core aggregation ----------
interface Agg {
  n: number; w: number; w2: number; aware: number; consider: number; investigate: number; usage: number; prefer: number;
  /** Per-stage respondent counts and squared weights: the base of a conversion rate is the people at the earlier stage. */
  n_aware: number; n_consider: number; n_investigate: number; n_usage: number;
  w2_aware: number; w2_consider: number; w2_investigate: number; w2_usage: number;
}

export function sampleOf(agg: Pick<Agg, "n" | "w" | "w2">): Sample & { n_eff: number } {
  return { indicator: indicatorFor(agg.n), size: agg.n, n_eff: kishNeff(agg.w, agg.w2) };
}

export function pointFrom(weight: number, agg: Pick<Agg, "n" | "w" | "w2">): MetricPoint {
  const s = sampleOf(agg);
  const p = agg.w > 0 ? weight / agg.w : 0;
  return {
    value: { percent: p, weight, base_weight: agg.w },
    sample: { indicator: s.indicator, size: s.size },
    precision: { n_eff: s.n_eff, ci: wilson(p, s.n_eff), moe: marginOfError(s.n_eff, p) },
  };
}

/** Category base for a window + filters (every qualified respondent answers every brand). */
export function sampleFor(w: Window, filters: Filters) {
  const { sql, params } = whereFor(w, filters);
  const row = getDb()
    .prepare(`SELECT COUNT(*) n, COALESCE(SUM(weight),0) w, COALESCE(SUM(weight*weight),0) w2 FROM respondents r WHERE ${sql}`)
    .get(...params) as unknown as Agg;
  return { ...sampleOf(row), base_weight: row.w };
}

type BrandAgg = Agg & { brand_id: BrandId; grp?: string };

// Survey answers never change while the server runs (`npm run seed` rewrites the database in a
// separate process, before start-up), so aggregates are cached by query. Repeated views and the
// diagnosis engine's overlapping cuts then skip the database. Bounded, oldest entry evicted first.
const AGG_CACHE_MAX = 500;
const aggCache = new Map<string, BrandAgg[]>();
/** Tests and tools that rewrite the data in-process call this. */
export const clearAggregateCache = () => aggCache.clear();
export const aggregateCacheSize = () => aggCache.size;

/**
 * The aggregates the default pages ask for, as separate steps so a caller can run them a few at
 * a time: for every 3-month window ending in the latest 12 months, or in the months their changes
 * compare with, the all-respondents total (funnel, timeline, conversion) and one breakdown per
 * demographic (category profile, diagnosis segments). The earlier year is read on demand.
 */
export function warmupSteps(size = 3): (() => void)[] {
  const steps: (() => void)[] = [];
  for (let end = Math.max(0, LATEST_YEAR_START - size); end <= LATEST_WAVE; end++) {
    const w = windowEnding(end, size);
    steps.push(() => void brandAggs(w, {}));
    for (const d of DIMENSION_NAMES) steps.push(() => void brandAggs(w, {}, d));
  }
  return steps;
}

/**
 * The Timeline's 6- and 12-month averages over the latest 12 months, with the windows their changes compare
 * with: all-respondents totals only. Each reads up to a year of rows, so warm-up runs them one at a time.
 */
export function longWindowSteps(): (() => void)[] {
  const steps: (() => void)[] = [];
  for (const size of [6, 12]) {
    for (let end = Math.max(size - 1, LATEST_YEAR_START - size); end <= LATEST_WAVE; end++) {
      const w = windowEnding(end, size);
      steps.push(() => void brandAggs(w, {}));
    }
  }
  return steps;
}

function brandAggs(w: Window, filters: Filters, groupBy?: Dimension): BrandAgg[] {
  const { sql, params } = whereFor(w, filters);
  const key = JSON.stringify([sql, params, groupBy ?? null]);
  const hit = aggCache.get(key);
  if (hit) return hit;
  const rows = queryBrandAggs(sql, params, groupBy);
  if (aggCache.size >= AGG_CACHE_MAX) aggCache.delete(aggCache.keys().next().value!);
  aggCache.set(key, rows);
  return rows;
}

function queryBrandAggs(sql: string, params: SQLInputValue[], groupBy?: Dimension): BrandAgg[] {
  const grp = groupBy ? `, r.${DIMENSION_COLUMN[groupBy]} AS grp` : "";
  const grpBy = groupBy ? `, r.${DIMENSION_COLUMN[groupBy]}` : "";
  return getDb()
    .prepare(
      `SELECT b.brand_id${grp}, COUNT(*) n, SUM(r.weight) w, SUM(r.weight*r.weight) w2,
              SUM(r.weight*b.aware) aware, SUM(r.weight*b.consider) consider, SUM(r.weight*b.investigate) investigate,
              SUM(r.weight*b.usage) usage, SUM(r.weight*b.prefer) prefer,
              SUM(b.aware) n_aware, SUM(b.consider) n_consider, SUM(b.investigate) n_investigate, SUM(b.usage) n_usage,
              SUM(r.weight*r.weight*b.aware) w2_aware, SUM(r.weight*r.weight*b.consider) w2_consider,
              SUM(r.weight*r.weight*b.investigate) w2_investigate, SUM(r.weight*r.weight*b.usage) w2_usage
       FROM brand_responses b JOIN respondents r ON r.id = b.respondent_id
       WHERE ${sql} GROUP BY b.brand_id${grpBy}`,
    )
    .all(...params) as unknown as BrandAgg[];
}

export function funnelAt(w: Window, filters: Filters): { brand_id: BrandId; metrics: Record<Metric, MetricPoint> }[] {
  return brandAggs(w, filters).map((a) => ({
    brand_id: a.brand_id,
    metrics: Object.fromEntries(METRICS.map((m) => [m, pointFrom(a[METRIC_COL[m]], a)])) as Record<Metric, MetricPoint>,
  }));
}

export function metricPoint(brand: BrandId, metric: Metric, w: Window, filters: Filters): MetricPoint {
  return funnelAt(w, filters).find((r) => r.brand_id === brand)?.metrics[metric] ?? pointFrom(0, { n: 0, w: 0, w2: 0 });
}

export function compare(brand: BrandId, metric: Metric, current: Window, previous: Window, filters: Filters) {
  const a = metricPoint(brand, metric, previous, filters);
  const b = metricPoint(brand, metric, current, filters);
  return { previous: a, current: b, test: twoProportionTest(a.value.percent, a.precision.n_eff, b.value.percent, b.precision.n_eff) };
}

// ---------- v2-shaped resources ----------
export function categoryViewSummary() {
  return {
    id: CATEGORY_VIEW.id,
    brand: { id: CATEGORY_VIEW.account_brand_id, name: brandName(CATEGORY_VIEW.account_brand_id) },
    category: CATEGORY_VIEW.category,
    geography: CATEGORY_VIEW.geography,
  };
}

export function categoryViewMetadata() {
  return {
    ...categoryViewSummary(),
    brands: BRANDS.map((b) => ({ id: b.id, name: b.name, is_account_brand: "is_account_brand" in b })),
    metrics: METRICS,
    conversion_metrics: CONVERSION_METRICS,
    statement_metrics: STATEMENTS,
    statement_funnel_metrics: ["WHOLE_CATEGORY", "PROMPTED_AWARENESS", "CONSIDERATION", "USAGE", "PREFERENCE"],
    dimensions: DIMENSION_NAMES.flatMap((name) => DIMENSIONS[name].map((value) => ({ name, value }))),
    wave_dates: WAVES,
  };
}

const INDICATOR_RANK: Record<Indicator, number> = { INSUFFICIENT: 0, DIRECTIONAL: 1, RELIABLE: 2 };

export interface FunnelQuery {
  start: number; end: number; smoothing: number; filters: Filters;
  brand_ids?: BrandId[]; metrics?: Metric[]; minimum_indicator?: Indicator;
}

/** GET /category-views/{id}/funnel — one item per period × brand × metric. */
export function funnelSeries(q: FunnelQuery) {
  const items = [];
  const brands = new Set(q.brand_ids?.length ? q.brand_ids : BRANDS.map((b) => b.id));
  const metrics = q.metrics?.length ? q.metrics : [...METRICS];
  for (let end = q.start; end <= q.end; end++) {
    const w = windowEnding(end, q.smoothing);
    const prev = previousWindow(w);
    const hasPrev = w.start - windowSize(w) >= 0;
    const prevRows = hasPrev ? funnelAt(prev, q.filters) : [];
    for (const row of funnelAt(w, q.filters)) {
      if (!brands.has(row.brand_id)) continue;
      for (const m of metrics) {
        const pt = row.metrics[m];
        if (q.minimum_indicator && INDICATOR_RANK[pt.sample.indicator] < INDICATOR_RANK[q.minimum_indicator]) continue;
        const before = prevRows.find((r) => r.brand_id === row.brand_id)?.metrics[m];
        const test = before ? twoProportionTest(before.value.percent, before.precision.n_eff, pt.value.percent, pt.precision.n_eff) : null;
        items.push({
          period: WAVES[end],
          brand_id: row.brand_id,
          brand_name: brandName(row.brand_id),
          is_account_brand: row.brand_id === CATEGORY_VIEW.account_brand_id,
          metric: m,
          ...pt,
          change: test && { vs_period: WAVES[prev.end], diff: test.diff, p_value: test.pValue, is_significant: test.significant },
        });
      }
    }
  }
  return items;
}

// ---------- competitor average (Funnel Lab extension) ----------
interface AverageRow { w: number; aware: number; consider: number; investigate: number; usage: number; prefer: number }

/** Each respondent in the window and group, with the share of the competitors they're at each stage for. */
function competitorRows(w: Window, filters: Filters, competitors: BrandId[]): AverageRow[] {
  const { sql, params } = whereFor(w, filters);
  return getDb()
    .prepare(
      `SELECT r.weight w, AVG(b.aware) aware, AVG(b.consider) consider, AVG(b.investigate) investigate, AVG(b.usage) usage, AVG(b.prefer) prefer
       FROM brand_responses b JOIN respondents r ON r.id = b.respondent_id
       WHERE ${sql} AND b.brand_id IN (${competitors.map(() => "?").join(",")}) GROUP BY r.id`,
    )
    .all(...params, ...competitors) as unknown as AverageRow[];
}

/**
 * The competitor average as one point: each respondent's share of the competitors (aware of 7 of 10
 * is 0.7), averaged with the survey weights. That equals the mean of the competitors' percentages.
 * Its spread comes from the same rows, so it counts that each person answers for every brand: the
 * linearised variance of a weighted mean, Σw²(x − x̄)² / (Σw)². `n_eff` is the sample size a simple
 * random sample would need for that precision, so the usual two-proportion test and Wilson interval
 * apply to it as to any brand.
 */
export function averagePoint(rows: AverageRow[], metric: Metric): MetricPoint {
  const col = METRIC_COL[metric];
  let w = 0, w2 = 0, wx = 0;
  for (const r of rows) { w += r.w; w2 += r.w * r.w; wx += r.w * r[col]; }
  const p = w > 0 ? wx / w : 0;
  let ss = 0;
  for (const r of rows) ss += r.w * r.w * (r[col] - p) ** 2;
  const variance = w > 0 ? ss / (w * w) : 0;
  const n_eff = variance > 0 ? (p * (1 - p)) / variance : kishNeff(w, w2);
  return {
    value: { percent: p, weight: wx, base_weight: w },
    sample: { indicator: indicatorFor(rows.length), size: rows.length },
    precision: { n_eff, ci: wilson(p, n_eff), moe: marginOfError(n_eff, p) },
  };
}

/**
 * GET /labs/category-views/{id}/competitor-average — the competitors' average, one item per period ×
 * metric, with a `change` against the previous window that doesn't overlap (as on /funnel). Competitors
 * are `brand_ids` without the account brand (default: every competitor); two or more are needed.
 */
export function competitorAverageSeries(q: FunnelQuery) {
  const competitors = [...new Set(q.brand_ids?.length ? q.brand_ids : BRANDS.map((b) => b.id))].filter((id) => id !== CATEGORY_VIEW.account_brand_id);
  if (competitors.length < 2) throw new ApiError(422, "validation_failed", "brand_ids must include at least two competitors (the account brand isn't one)");
  const metrics = q.metrics?.length ? q.metrics : [...METRICS];
  const items = [];
  for (let end = q.start; end <= q.end; end++) {
    const w = windowEnding(end, q.smoothing);
    const prev = previousWindow(w);
    const rows = competitorRows(w, q.filters, competitors);
    const prevRows = w.start - windowSize(w) >= 0 ? competitorRows(prev, q.filters, competitors) : null;
    for (const m of metrics) {
      const pt = averagePoint(rows, m);
      if (q.minimum_indicator && INDICATOR_RANK[pt.sample.indicator] < INDICATOR_RANK[q.minimum_indicator]) continue;
      const before = prevRows && averagePoint(prevRows, m);
      const test = before && twoProportionTest(before.value.percent, before.precision.n_eff, pt.value.percent, pt.precision.n_eff);
      items.push({
        period: WAVES[end], metric: m, competitors, ...pt,
        change: test ? { vs_period: WAVES[prev.end], diff: test.diff, p_value: test.pValue, is_significant: test.significant } : null,
      });
    }
  }
  return items;
}

/** GET /category-views/{id}/conversion — stage-to-stage rates within the aware base. */
export function conversion(w: Window, filters: Filters, brand_ids?: BrandId[]) {
  type Stage = "aware" | "consider" | "investigate" | "usage";
  const pairs: Record<ConversionMetric, [Stage, keyof Agg]> = {
    "PROMPTED_AWARENESS-CONSIDERATION": ["aware", "consider"],
    "CONSIDERATION-INVESTIGATION": ["consider", "investigate"],
    "INVESTIGATION-USAGE": ["investigate", "usage"],
    "USAGE-PREFERENCE": ["usage", "prefer"],
    "CONSIDERATION-USAGE": ["consider", "usage"],
  };
  return brandAggs(w, filters)
    .filter((a) => !brand_ids?.length || brand_ids.includes(a.brand_id))
    .flatMap((a) =>
      CONVERSION_METRICS.map((metric) => {
        const [from, to] = pairs[metric];
        const fw = a[from] as number;
        const tw = a[to] as number;
        const rate = fw > 0 ? tw / fw : 0;
        // The rate's base is the people at the earlier stage, so its range uses their count, not the whole sample.
        const base = sampleOf({ n: a[`n_${from}`], w: fw, w2: a[`w2_${from}`] });
        const p = Math.min(1, rate); // a later stage isn't always a strict subset; keep the interval maths in 0..1
        return {
          period: WAVES[w.end], brand_id: a.brand_id, brand_name: brandName(a.brand_id), metric,
          value: { from_weight: fw, to_weight: tw, base_weight: a.w, conversion_rate: rate },
          sample: sampleOf(a),
          base_sample: { indicator: base.indicator, size: base.size },
          precision: { n_eff: base.n_eff, ci: wilson(p, base.n_eff), moe: marginOfError(base.n_eff, p) },
        };
      }),
    );
}

/** GET /category-views/{id}/statements — % agreeing, gated by funnel stage; aggregated over the full range (no smoothing). */
export function statements(w: Window, filters: Filters, gate: Metric | "WHOLE_CATEGORY" = "PROMPTED_AWARENESS", brand_ids?: BrandId[]) {
  const { sql, params } = whereFor(w, filters);
  const gateSql = gate === "WHOLE_CATEGORY" ? "" : ` AND b.${METRIC_COL[gate]} = 1`;
  const db = getDb();
  const bases = db
    .prepare(`SELECT b.brand_id, COUNT(*) n, SUM(r.weight) w, SUM(r.weight*r.weight) w2 FROM brand_responses b JOIN respondents r ON r.id=b.respondent_id WHERE ${sql}${gateSql} GROUP BY b.brand_id`)
    .all(...params) as unknown as (Agg & { brand_id: BrandId })[];
  const agree = db
    .prepare(
      `SELECT s.brand_id, s.statement, SUM(r.weight) w FROM statement_responses s
       JOIN respondents r ON r.id=s.respondent_id JOIN brand_responses b ON b.respondent_id=s.respondent_id AND b.brand_id=s.brand_id
       WHERE ${sql}${gateSql} GROUP BY s.brand_id, s.statement`,
    )
    .all(...params) as unknown as { brand_id: BrandId; statement: string; w: number }[];
  return bases
    .filter((b) => !brand_ids?.length || brand_ids.includes(b.brand_id))
    .flatMap((base) =>
      STATEMENTS.map((st) => ({
        start_period: WAVES[w.start], end_period: WAVES[w.end],
        brand_id: base.brand_id, brand_name: brandName(base.brand_id), statement: st, metric: gate,
        ...pointFrom(agree.find((a) => a.brand_id === base.brand_id && a.statement === st)?.w ?? 0, base),
      })),
    );
}

export function statementChange(brand: BrandId, statement: string, current: Window, previous: Window, filters: Filters) {
  const get = (w: Window) => statements(w, filters, "PROMPTED_AWARENESS", [brand]).find((s) => s.statement === statement);
  const a = get(previous);
  const b = get(current);
  if (!a || !b) return null;
  return { previous: a, current: b, test: twoProportionTest(a.value.percent, a.precision.n_eff, b.value.percent, b.precision.n_eff) };
}

/**
 * GET /category-views/{id}/profile — for one metric, every demographic slice at once.
 * `value` = % of that slice at the stage (as in the API); `category` = same slice, category average.
 * `composition` (Funnel Lab extension) = who the brand's people are vs the category, as drawn in the dashboard.
 */
/**
 * GET /category-views/{id}/profile for several brands. The per-dimension aggregate covers every
 * brand at once, so it runs once per dimension (4 queries) and is shared, instead of once per
 * brand per dimension (44 queries for 11 brands).
 */
export function profile(brands: BrandId[], metric: Metric, w: Window) {
  const col = METRIC_COL[metric];
  const byDim = new Map(DIMENSION_NAMES.map((d) => [d, brandAggs(w, {}, d)] as const));
  return brands.flatMap((brand) =>
    DIMENSION_NAMES.flatMap((d) => {
      const rows = byDim.get(d)!;
      const mine = rows.filter((r) => r.brand_id === brand);
      const catTotal = mine.reduce((s, r) => s + r.w, 0);
      const brandTotal = mine.reduce((s, r) => s + r[col], 0);
      return (DIMENSIONS[d] as readonly string[]).map((v) => {
        const r = mine.find((x) => x.grp === v)!;
        const all = rows.filter((x) => x.grp === v);
        const catSum = all.reduce((s, x) => s + x[col], 0) / all.length;
        const pt = pointFrom(r[col], r);
        const cat = pointFrom(catSum, r);
        const t = twoProportionTest(cat.value.percent, cat.precision.n_eff, pt.value.percent, pt.precision.n_eff);
        return {
          period: WAVES[w.end], brand_id: brand, metric,
          demographic: { name: d, value: v },
          ...pt,
          is_significant: t.significant,
          category: { value: cat.value, sample: cat.sample },
          composition: { brand_share: brandTotal ? r[col] / brandTotal : 0, category_share: catTotal ? r.w / catTotal : 0 },
        };
      });
    }),
  );
}

// ---------- segment decomposition (used by the diagnostic engine) ----------
export interface SegmentChange {
  dimension: Dimension; segment: string; share: number; previous: number; current: number;
  test: ChangeTest; contribution: number; sample: Sample & { n_eff: number };
}

export function segmentChanges(brand: BrandId, metric: Metric, current: Window, previous: Window, filters: Filters, dim: Dimension): SegmentChange[] {
  const col = METRIC_COL[metric];
  const prevRows = brandAggs(previous, filters, dim).filter((r) => r.brand_id === brand);
  const curRows = brandAggs(current, filters, dim).filter((r) => r.brand_id === brand);
  const prevTotal = prevRows.reduce((s, r) => s + r.w, 0);
  const curTotal = curRows.reduce((s, r) => s + r.w, 0);
  return (DIMENSIONS[dim] as readonly string[]).flatMap((v) => {
    const a = prevRows.find((r) => r.grp === v);
    const b = curRows.find((r) => r.grp === v);
    if (!a || !b) return [];
    const pa = a[col] / a.w;
    const pb = b[col] / b.w;
    const sa = sampleOf(a);
    const sb = sampleOf(b);
    // Shift-share: the segment's rate change × its average share of the category.
    const contribution = ((a.w / prevTotal + b.w / curTotal) / 2) * (pb - pa);
    return [{ dimension: dim, segment: v, share: b.w / curTotal, previous: pa, current: pb, test: twoProportionTest(pa, sa.n_eff, pb, sb.n_eff), contribution, sample: sb }];
  });
}

// ---------- alternative data + context (Funnel Lab extensions) ----------
export function aiPerception(brand: BrandId) {
  const rows = getDb()
    .prepare(
      `SELECT wave, AVG(mention_rate) mention_rate, AVG(sentiment) sentiment, GROUP_CONCAT(associations, '|') assoc, MAX(sample_answer) sample_answer
       FROM ai_perception WHERE brand_id = ? GROUP BY wave ORDER BY wave`,
    )
    .all(brand) as unknown as { wave: number; mention_rate: number; sentiment: number; assoc: string; sample_answer: string | null }[];
  return rows.map((r) => {
    const counts = new Map<string, number>();
    r.assoc.split("|").forEach((j) => (JSON.parse(j) as string[]).forEach((a) => counts.set(a, (counts.get(a) ?? 0) + 1)));
    return {
      period: WAVES[r.wave], wave: r.wave, mention_rate: r.mention_rate, sentiment: r.sentiment,
      associations: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a]) => a),
      sample_answer: r.sample_answer,
    };
  });
}

/** logged: the market calendar (real campaigns researched for the demo). web: found by web search, kept by a person. manual: a milestone someone added on the Timeline. */
export type EventSource = "logged" | "web" | "manual";
type EventRow = { id: number; wave: number; brand_id: BrandId; kind: string; label: string; source: EventSource; url: string | null; sources: string | null; retailer: string | null; detail: string | null; dates: string | null; hidden: number };
const EVENT_COLS = "id, wave, brand_id, kind, label, source, url, sources, retailer, detail, dates, hidden";
const toEvent = ({ hidden, ...e }: EventRow) => ({
  hidden: !!hidden,
  ...e, sources: e.sources ? (JSON.parse(e.sources) as string[]) : e.url ? [e.url] : [], period: WAVES[e.wave], brand_name: brandName(e.brand_id),
});

/**
 * Events on the timeline, oldest first. Ones taken off the timeline (hidden) are left out, so
 * diagnosis and Ask AI ignore them too; `includeHidden` lists them for Find campaigns › All campaigns.
 */
export function events(from = 0, to = LATEST_WAVE, { includeHidden = false } = {}) {
  const sql = `SELECT ${EVENT_COLS} FROM events WHERE wave BETWEEN ? AND ? ${includeHidden ? "" : "AND hidden = 0"} ORDER BY wave, id`;
  return (getDb().prepare(sql).all(from, to) as unknown as EventRow[]).map(toEvent);
}

export function eventById(id: number) {
  const row = getDb().prepare(`SELECT ${EVENT_COLS} FROM events WHERE id = ?`).get(id) as unknown as EventRow | undefined;
  return row ? toEvent(row) : undefined;
}
