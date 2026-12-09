// Share: a link that reopens exactly the view on screen, and the chart's data as a CSV file.
//
// A share link is the hash route the app already reads (#/funnel/timeline?metric=CONSIDERATION&brand=byd,
// as Ask AI's "Open …" buttons use), with the view state added: the period, the filters and the
// brands. The app reads those on load (App.tsx); a link without a period (an Ask AI link, a plain
// page) leaves the view state alone, so those links work as before. Pages add their own choices
// (the Timeline's metric or Full funnel, highlighted lines and Display options).
import { ACCOUNT_BRAND, BRANDS, DIMENSIONS, WAVES, type BrandId, type Dimension } from "../../lib/domain.ts";
import { ROLLING, TREND_SPANS, fromFilterStrings, toFilterStrings, type PeriodKind, type ViewState } from "./state.ts";

/** A survey month in a link: "2026-11". */
const monthParam = (i: number) => WAVES[i].slice(0, 7);
const waveOf = (m: string | null) => (m && /^\d{4}-\d{2}$/.test(m) ? WAVES.indexOf(`${m}-01`) : -1);
const isBrand = (id: string): id is BrandId => BRANDS.some((b) => b.id === id);
const isFilter = (f: string) => {
  const i = f.indexOf(":");
  const d = f.slice(0, i) as Dimension;
  return i > 0 && d in DIMENSIONS && (DIMENSIONS[d] as readonly string[]).includes(f.slice(i + 1));
};

/**
 * The link's query: the page's own choices first, then the period as the page shows it (a Date range,
 * or the Timeline's span, last month and rolling average), each filter, and the brands when not all
 * (`brands: false` for a page that always shows every brand).
 */
export function shareQuery(s: ViewState, kind: PeriodKind, page: Record<string, string | undefined> = {}, opts: { brands?: boolean } = {}): URLSearchParams {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(page)) if (v !== undefined) q.set(k, v);
  if (kind === "trend") {
    q.set("months", String(s.trend.months));
    q.set("to", monthParam(s.trend.to));
    q.set("rolling", String(s.trend.rolling));
  } else {
    q.set("from", monthParam(s.range.from));
    q.set("to", monthParam(s.range.to));
  }
  for (const f of toFilterStrings(s.filters)) q.append("filter", f);
  if (opts.brands !== false && s.brands.length < BRANDS.length) q.set("brands", BRANDS.filter((b) => s.brands.includes(b.id)).map((b) => b.id).join(","));
  return q;
}

/** The params shareQuery writes for the view state, by kind of period; anything else is the page's own. */
export const VIEW_PARAMS: Record<PeriodKind, string[]> = {
  trend: ["months", "to", "rolling", "filter", "brands"],
  range: ["from", "to", "filter", "brands"],
};

/** The full link to a page with that query, on this site. */
export const shareUrl = (path: string, q: URLSearchParams, base = `${window.location.origin}${window.location.pathname}`) => `${base}#/${path}?${q}`;

/**
 * The view state a share link holds, on top of `base`, or null when the link holds none (no period:
 * an Ask AI link or a plain page). Anything unknown or out of range is ignored; a share link without
 * filters or brands means none and all.
 */
export function viewFromLink(q: URLSearchParams, kind: PeriodKind, base: ViewState): ViewState | null {
  const to = waveOf(q.get("to"));
  if (to < 0) return null;
  const s: ViewState = { ...base, filters: fromFilterStrings(q.getAll("filter").filter(isFilter)) };
  if (kind === "trend") {
    const months = Number(q.get("months"));
    const rolling = Number(q.get("rolling"));
    s.trend = {
      months: TREND_SPANS.includes(months) ? months : base.trend.months,
      to,
      rolling: ROLLING.includes(rolling) ? rolling : base.trend.rolling,
    };
  } else {
    const from = waveOf(q.get("from"));
    s.range = { from: from >= 0 && from <= to ? from : to, to };
  }
  const brands = q.get("brands")?.split(",").filter(isBrand);
  s.brands = brands?.length ? BRANDS.map((b) => b.id).filter((id) => id === ACCOUNT_BRAND || brands.includes(id)) : BRANDS.map((b) => b.id);
  return s;
}

/** The query on the current hash route (#/page?…). */
export const hashQuery = () => new URLSearchParams(window.location.hash.split("?")[1] ?? "");

// ---------- CSV ----------
export type CsvRow = (string | number)[];

/** Rows as CSV (RFC 4180): a field with a comma, quote or line break is quoted, quotes doubled. */
export function toCsv(rows: CsvRow[]): string {
  const field = (v: string | number) => {
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(field).join(",")).join("\r\n");
}

/** "Awareness over time", "Dec 2025 — Nov 2026" → "awareness-over-time-dec-2025-nov-2026" (a file name). */
export const fileName = (...parts: string[]) =>
  parts.join(" ").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A percentage for a CSV cell: 0.4567 → "45.7". */
export const csvPct = (x: number) => (x * 100).toFixed(1);
