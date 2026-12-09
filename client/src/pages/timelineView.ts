// What the Timeline's "Show trends for" shows, as in Tracksuit: one metric for all brands (a line per
// brand), or "Full funnel" for one brand (a line per funnel stage). The chart, legend, badges and
// hover cards work on "lines" either way; this file says which lines a view has, and how it links.
import { ACCOUNT_BRAND, BRANDS, METRICS, METRIC_LABEL, WAVES, brandName, type BrandId, type Metric } from "../../../lib/domain.ts";
import type { FunnelItem } from "../api.ts";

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
 * BYD's full funnel (the client brand's without `brand`). Anything unknown is ignored.
 */
export function parseTrendLink(q: { show?: string | null; metric?: string | null; brand?: string | null }): { show?: ShowValue; brand?: BrandId } {
  const brand = isBrand(q.brand) ? q.brand : undefined;
  if (q.show === "full-funnel") return { show: FULL_FUNNEL, brand: brand ?? ACCOUNT_BRAND };
  return { ...(isMetric(q.metric) ? { show: q.metric } : {}), ...(brand ? { brand } : {}) };
}
