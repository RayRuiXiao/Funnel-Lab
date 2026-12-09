// "Open in dashboard" buttons for a chat answer, worked out from the tools the model actually
// called, so a button always shows the data the answer was based on (never a guess by the model).
import { ACCOUNT_BRAND, BRANDS, LATEST_WAVE, METRICS, METRIC_LABEL, WAVES, brandName, monthLabel, rangeLabel, type BrandId, type Metric } from "../lib/domain.ts";

export type Page = "funnel/overview" | "funnel/timeline" | "funnel/comparison" | "conversion" | "statements" | "category/profile";
/**
 * `months`: only for the Comparison page, its own period (the last N months against the N before). It
 * travels in the link, not as `smoothing`, so opening it leaves the dashboard's Date range alone.
 */
export interface DashboardView {
  page: Page; label: string; metric?: string; filters: string[]; brand?: string; end_period?: string; smoothing?: string; months?: number;
  /** "full-funnel": the Timeline shows `brand`'s five stages instead of one metric. */
  show?: "full-funnel";
}
/** Rolling averages the Timeline offers. Other pages show a date range, which can be any 1–12 months. */
const ROLLING = [1, 3, 6, 12];
/** Periods the Comparison page offers; its later period is always the latest months. */
const COMPARISON_MONTHS = [3, 6, 12];

/** "3mo" → 3 and "1y" → 12, as the tools read them; anything else → undefined (never throws). */
export function monthsOf(smoothing: string | undefined): number | undefined {
  const m = /^(\d{1,2})mo$/.exec(smoothing ?? "");
  const n = smoothing === "1y" ? 12 : m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : undefined;
}

interface Call { name: string; input: unknown; ok: boolean }
interface Input { metric?: string; filters?: string[]; brand_id?: string; end_period?: string; from_period?: string; smoothing?: string; show?: string }
const PAGE_LABEL: Record<Page, string> = {
  "funnel/overview": "Funnel",
  "funnel/timeline": "Timeline",
  "funnel/comparison": "Comparison",
  conversion: "Conversion",
  statements: "Statements",
  "category/profile": "Category profile",
};
const STATEMENT_GATE: Record<string, string> = { WHOLE_CATEGORY: "Whole category", ...METRIC_LABEL };

/**
 * A diagnosis of the latest N months against the N months just before them (N = 3, 6 or 12, all
 * inside the survey) is exactly a comparison on the Comparison page: returns N, else null.
 */
export function comparisonMonths(i: Input): number | null {
  const end = i.end_period === undefined ? LATEST_WAVE : WAVES.indexOf(i.end_period);
  const months = i.smoothing === undefined ? 3 : monthsOf(i.smoothing);
  if (end !== LATEST_WAVE || months === undefined || !COMPARISON_MONTHS.includes(months)) return null;
  const from = i.from_period === undefined ? end - months : WAVES.indexOf(i.from_period);
  return from === end - months && from - months + 1 >= 0 ? months : null;
}

export function viewsFor(calls: Call[], max = 3): DashboardView[] {
  const out: DashboardView[] = [];
  for (const c of calls) {
    if (!c.ok) continue;
    const i = (c.input ?? {}) as Input;
    const filters = Array.isArray(i.filters) ? i.filters.filter((f) => typeof f === "string") : [];
    const metric = METRICS.includes(i.metric as Metric) ? i.metric : undefined;
    const brand = BRANDS.some((b) => b.id === i.brand_id) ? i.brand_id : undefined;
    const months = monthsOf(i.smoothing);
    const views: Omit<DashboardView, "label">[] = [];
    // A trend or a "why" opens the Timeline, unless it used a length the Timeline doesn't average over
    // (a Why? from a 5-month date range, say): that opens as the same date range on the Funnel overview.
    if (c.name === "get_trend" || c.name === "diagnose_change") {
      views.push(months === undefined || ROLLING.includes(months)
        ? { page: "funnel/timeline", metric: metric ?? "CONSIDERATION", filters, brand }
        : { page: "funnel/overview", filters });
    } else if (c.name === "summarize_trend") {
      // The Timeline it summarised: one metric (highlighting no extra brand), or a brand's Full funnel.
      const show = i.show ?? "CONSIDERATION";
      if (show === "FULL_FUNNEL") views.push({ page: "funnel/timeline", show: "full-funnel", brand: brand ?? ACCOUNT_BRAND, filters });
      else if (METRICS.includes(show as Metric)) views.push({ page: "funnel/timeline", metric: show, filters });
    } else if (c.name === "get_funnel" || c.name === "check_reliability") views.push({ page: "funnel/overview", filters });
    else if (c.name === "get_statements") views.push({ page: "statements", metric: i.metric && STATEMENT_GATE[i.metric] ? i.metric : "PROMPTED_AWARENESS", filters });
    // A "Why?" from the Comparison page (or any diagnosis of the latest months against the months before) also opens there.
    const compared = c.name === "diagnose_change" ? comparisonMonths(i) : null;
    if (compared) views.push({ page: "funnel/comparison", metric: metric ?? "CONSIDERATION", filters, brand, months: compared });
    for (const v of views) {
      if (v.page !== "funnel/comparison") {
        // The period the answer looked at, when it wasn't the dashboard's default (latest month, 3 months).
        const end = WAVES.indexOf(i.end_period ?? "");
        if (end >= 0 && end !== LATEST_WAVE) v.end_period = WAVES[end];
        if (months !== undefined && months !== 3) v.smoothing = `${months}mo`;
      }
      const keyOf = (o: typeof v) => JSON.stringify([o.page, o.show ? `${o.show}:${o.brand}` : o.metric, [...o.filters].sort(), o.end_period, o.smoothing, o.months]);
      const key = keyOf(v);
      if (out.some((o) => keyOf(o) === key)) continue;
      // The period in the dashboard's own words: the Timeline's last month and rolling average, a date range,
      // or Comparison's "Last N months".
      const last = v.end_period ? WAVES.indexOf(v.end_period) : LATEST_WAVE;
      const n = months ?? 3;
      const period =
        v.page === "funnel/comparison"
          ? [`Last ${v.months} months`]
          : v.page === "funnel/timeline"
            ? [v.end_period && `to ${monthLabel(last)}`, v.smoothing && (n === 1 ? "no average" : `${n}-month averages`)]
            : [(v.end_period || v.smoothing) && rangeLabel(Math.max(0, last - n + 1), last)];
      const parts = [
        PAGE_LABEL[v.page], v.show ? `Full funnel · ${brandName(v.brand as BrandId)}` : v.metric && (v.page === "statements" ? STATEMENT_GATE[v.metric] : METRIC_LABEL[v.metric as Metric]),
        v.filters.map((f) => f.split(":")[1]).join(", "), ...period,
      ];
      out.push({ ...v, label: `Open ${parts.filter(Boolean).join(" · ")}` });
      if (out.length >= max) return out;
    }
  }
  return out;
}
