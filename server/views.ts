// "Open in dashboard" buttons for a chat answer, worked out from the tools the model actually
// called, so a button always shows the data the answer was based on (never a guess by the model).
import { BRANDS, LATEST_WAVE, METRICS, METRIC_LABEL, WAVES, waveLabel, type Metric } from "../lib/domain.ts";

export type Page = "funnel/overview" | "funnel/timeline" | "conversion" | "statements" | "category/profile";
export interface DashboardView { page: Page; label: string; metric?: string; filters: string[]; brand?: string; end_period?: string; smoothing?: string }
/** Rolling averages the Timeline offers. Other pages show a date range, which can be any 1–12 months. */
const ROLLING = ["1mo", "3mo", "6mo", "12mo"];
const RANGE = /^([1-9]|1[0-2])mo$/;

interface Call { name: string; input: unknown; ok: boolean }
const PAGE_LABEL: Record<Page, string> = {
  "funnel/overview": "Funnel",
  "funnel/timeline": "Timeline",
  conversion: "Conversion",
  statements: "Statements",
  "category/profile": "Category profile",
};
const STATEMENT_GATE: Record<string, string> = { WHOLE_CATEGORY: "Whole category", ...METRIC_LABEL };

export function viewsFor(calls: Call[], max = 3): DashboardView[] {
  const out: DashboardView[] = [];
  for (const c of calls) {
    if (!c.ok) continue;
    const i = (c.input ?? {}) as { metric?: string; filters?: string[]; brand_id?: string; end_period?: string; smoothing?: string };
    const filters = Array.isArray(i.filters) ? i.filters.filter((f) => typeof f === "string") : [];
    const metric = METRICS.includes(i.metric as Metric) ? i.metric : undefined;
    const brand = BRANDS.some((b) => b.id === i.brand_id) ? i.brand_id : undefined;
    let v: Omit<DashboardView, "label"> | null = null;
    if (c.name === "get_trend" || c.name === "diagnose_change") v = { page: "funnel/timeline", metric: metric ?? "CONSIDERATION", filters, brand };
    else if (c.name === "get_funnel" || c.name === "check_reliability") v = { page: "funnel/overview", filters };
    else if (c.name === "get_statements") v = { page: "statements", metric: i.metric && STATEMENT_GATE[i.metric] ? i.metric : "PROMPTED_AWARENESS", filters };
    if (!v) continue;
    // The period the answer looked at, when it wasn't the dashboard's default (latest month, 3-month average).
    const end = WAVES.indexOf(i.end_period ?? "");
    if (end >= 0 && end !== LATEST_WAVE) v.end_period = WAVES[end];
    const shown = v.page === "funnel/timeline" ? ROLLING.includes(i.smoothing ?? "") : RANGE.test(i.smoothing ?? "");
    if (i.smoothing && shown && i.smoothing !== "3mo") v.smoothing = i.smoothing;
    const key = JSON.stringify([v.page, v.metric, [...v.filters].sort(), v.end_period, v.smoothing]);
    if (out.some((o) => JSON.stringify([o.page, o.metric, [...o.filters].sort(), o.end_period, o.smoothing]) === key)) continue;
    const parts = [
      PAGE_LABEL[v.page], v.metric && (v.page === "statements" ? STATEMENT_GATE[v.metric] : METRIC_LABEL[v.metric as Metric]),
      v.filters.map((f) => f.split(":")[1]).join(", "), v.end_period && `to ${waveLabel(end)}`,
    ];
    out.push({ ...v, label: `Open ${parts.filter(Boolean).join(" · ")}` });
    if (out.length >= max) break;
  }
  return out;
}
