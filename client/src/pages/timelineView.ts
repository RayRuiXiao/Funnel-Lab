// What the Timeline's "Show trends for" shows, as in Tracksuit: one metric for all brands (a line per
// brand), or "Full funnel" for one brand (a line per funnel stage). The chart, legend, badges and
// hover cards work on "lines" either way; this file says which lines a view has, and how it links.
import { ACCOUNT_BRAND, BRANDS, METRICS, METRIC_LABEL, WAVES, brandName, rangeLabel, type AskCall, type BrandId, type Metric } from "../../../lib/domain.ts";
import type { FunnelItem } from "../api.ts";
import { monthsBehind } from "../state.ts";

export type TrendView = { kind: "metric"; metric: Metric } | { kind: "funnel"; brand: BrandId };

/** The dropdown's value for Full funnel (the other values are the metrics). */
export const FULL_FUNNEL = "FULL_FUNNEL";
export type ShowValue = Metric | typeof FULL_FUNNEL;

/** The change badges' fall and rise colours (the app's red-ok and mint-600). */
export const CHANGE_COLOR = { down: "#c8473d", up: "#3f8f5b" } as const;
/** The app's lavender accents (the pinned month, Unpin, the highlighted legend row). */
export const ACCENT_COLORS = ["#5e4a9c", "#8f7fd0"] as const;

/**
 * One colour per funnel stage, top of the funnel to the bottom: blue, pink, cyan, ochre, plum. Every
 * pair stays far apart (CIELAB ΔE over 30, and over 15 for colour-blind readers), and each is far from
 * the badges' red and green and from the lavender accents, so a line never reads as a change or a pin.
 * Usage and Preference, which often cross, are the most different pair. White pill text reads on all.
 */
export const STAGE_COLOR: Record<Metric, string> = {
  PROMPTED_AWARENESS: "#2b6cb0",
  CONSIDERATION: "#d53f8c",
  INVESTIGATION: "#0f9fb0",
  USAGE: "#b7791f",
  PREFERENCE: "#702459",
};
/** In Full funnel every milestone is the one brand's, so markers take a neutral colour, not a stage's. */
export const FUNNEL_MARK_COLOR = "#6b6185";

export const brandColor = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";
export const isBrand = (id: string | null | undefined): id is BrandId => !!id && BRANDS.some((b) => b.id === id);
const isMetric = (m: string | null | undefined): m is Metric => !!m && (METRICS as readonly string[]).includes(m);

/** A line on the chart: a brand (one metric) or a funnel stage (one brand), with its points in month order. */
export interface Line { id: string; name: string; color: string; points: FunnelItem[] }

/** What the funnel endpoint is asked for: one metric for the brands in the Brands filter, or every stage for one brand. */
export function seriesQuery(view: TrendView, brands: BrandId[]): { brand_ids: BrandId[]; metrics: Metric[] } {
  return view.kind === "funnel" ? { brand_ids: [view.brand], metrics: [...METRICS] } : { brand_ids: brands, metrics: [view.metric] };
}

/** The chart's lines: one per brand in the data's order, or one per funnel stage in funnel order. */
export function trendLines(view: TrendView, items: FunnelItem[]): Line[] {
  const byMonth = (pts: FunnelItem[]) => [...pts].sort((a, b) => WAVES.indexOf(a.period) - WAVES.indexOf(b.period));
  if (view.kind === "funnel") {
    return METRICS.map((m) => ({
      id: m, name: METRIC_LABEL[m], color: STAGE_COLOR[m],
      points: byMonth(items.filter((i) => i.metric === m && i.brand_id === view.brand)),
    })).filter((l) => l.points.length > 0);
  }
  const ids = [...new Set(items.filter((i) => i.metric === view.metric).map((i) => i.brand_id))];
  return ids.map((id) => ({ id, name: brandName(id), color: brandColor(id), points: byMonth(items.filter((i) => i.brand_id === id && i.metric === view.metric)) }));
}

/**
 * The legend's rows: each line's value in the chart's last month. Brands are ranked by it (as in
 * Tracksuit); funnel stages keep the funnel's order, top to bottom.
 */
export function legendRows(view: TrendView, lines: Line[], endWave: number): { line: Line; point: FunnelItem }[] {
  const rows = lines.flatMap((line) => {
    const point = line.points.find((p) => p.period === WAVES[endWave]);
    return point ? [{ line, point }] : [];
  });
  return view.kind === "funnel" ? rows : rows.sort((a, b) => b.point.value.percent - a.point.value.percent);
}

/** "Awareness over time", or "Full funnel over time for Tesla". */
export const chartTitle = (view: TrendView) =>
  view.kind === "funnel" ? `Full funnel over time for ${brandName(view.brand)}` : `${METRIC_LABEL[view.metric]} over time`;

/**
 * Reads a Timeline link (the hash's query): `?metric=CONSIDERATION&brand=byd` (Ask AI's "Open …"
 * buttons) opens that metric for all brands with BYD highlighted; `?show=full-funnel&brand=byd` opens
 * BYD's full funnel (the client brand's without `brand`). A share link adds `lines`: exactly the
 * highlighted lines (brand ids, or stages in Full funnel). Anything unknown is ignored.
 */
export function parseTrendLink(q: { show?: string | null; metric?: string | null; brand?: string | null; lines?: string | null }): {
  show?: ShowValue; brand?: BrandId; lines?: string[];
} {
  const brand = isBrand(q.brand) ? q.brand : undefined;
  const funnel = q.show === "full-funnel";
  const lines = q.lines === null || q.lines === undefined ? undefined : q.lines.split(",").filter((id) => (funnel ? isMetric(id) : isBrand(id)));
  const extra = lines ? { lines } : {};
  if (funnel) return { show: FULL_FUNNEL, brand: brand ?? ACCOUNT_BRAND, ...extra };
  return { ...(isMetric(q.metric) ? { show: q.metric } : {}), ...(brand ? { brand } : {}), ...extra };
}

/** The Timeline's own part of a share link: what it shows (as parseTrendLink reads it) and the highlighted lines. */
export function trendLinkParams(view: TrendView, highlighted: string[]): Record<string, string> {
  return view.kind === "funnel"
    ? { show: "full-funnel", brand: view.brand, lines: highlighted.join(",") }
    : { metric: view.metric, lines: highlighted.join(",") };
}

const RELIABILITY_WORD: Record<FunnelItem["sample"]["indicator"], string> = { RELIABLE: "Reliable", DIRECTIONAL: "Directional", INSUFFICIENT: "Too thin" };

/**
 * The chart's data for a CSV file: a row per line and month, with the likely range, how many people
 * it rests on and how many months each rolling average covers (fewer near the survey's start).
 */
export function trendCsvRows(view: TrendView, lines: Line[], rolling: number, demographics: string): (string | number)[][] {
  const header = ["Month", "Brand", "Metric", "Value (%)", "Likely low (%)", "Likely high (%)", "People", "Reliability", "Months averaged", "Demographics"];
  const pct1 = (x: number) => (x * 100).toFixed(1);
  return [
    header,
    ...lines.flatMap((l) =>
      l.points.map((p) => {
        const wave = WAVES.indexOf(p.period);
        return [
          p.period.slice(0, 7),
          view.kind === "funnel" ? brandName(view.brand) : l.name,
          view.kind === "funnel" ? l.name : METRIC_LABEL[view.metric],
          pct1(p.value.percent), pct1(p.precision.ci[0]), pct1(p.precision.ci[1]),
          p.sample.size, RELIABILITY_WORD[p.sample.indicator], monthsBehind(wave, rolling), demographics,
        ];
      }),
    ),
  ];
}

/**
 * Summarize: the question it asks Ask AI and the exact summarize_trend call it needs, from the controls
 * (what the chart shows, its first and last month, the rolling average, the group and the brands). As
 * with a Why? button, the question names the view so it reads right in the chat, and the call carries
 * it, so the answer is about exactly what's on screen. A Full funnel is ranked among every brand.
 */
export function summaryAsk(o: { view: TrendView; from: number; to: number; rolling: number; filters: string[]; brands: BrandId[] }): { question: string; call: AskCall } {
  const v = o.view;
  const parts = [
    v.kind === "funnel" ? `Full funnel for ${brandName(v.brand)}` : METRIC_LABEL[v.metric],
    rangeLabel(o.from, o.to),
    o.rolling === 1 ? "no rolling average" : `${o.rolling}-month average`,
    o.filters.length ? o.filters.map((f) => f.split(":")[1]).join(", ") : "all demographics",
    ...(v.kind === "funnel" ? [] : [`${o.brands.length} brand${o.brands.length === 1 ? "" : "s"}`]),
  ];
  return {
    question: `Summarize this view: ${parts.join(", ")}.`,
    call: {
      name: "summarize_trend",
      input: {
        ...(v.kind === "funnel" ? { show: FULL_FUNNEL, brand_id: v.brand } : { show: v.metric, brand_ids: o.brands }),
        filters: o.filters, start_period: WAVES[o.from], end_period: WAVES[o.to], smoothing: `${o.rolling}mo`,
      },
    },
  };
}
