import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ACCOUNT_BRAND, BRANDS, LATEST_WAVE, METRIC_LABEL, WAVES, brandName, monthSpan, monthYear, plainGroup, type AskCall, type BrandId, type Dimension, type Metric,
} from "../../lib/domain.ts";

/**
 * Snapshot pages (Funnel overview, Conversion, Statements, Category profile) show one figure per brand
 * over a date range: these survey months, first to last (indexes into WAVES, inclusive).
 */
export interface DateRange { from: number; to: number }

/**
 * The Timeline shows `months` survey months ending with `to`, each point a `rolling`-month rolling
 * average. Near the survey's first month a point can only average the months there are.
 */
export interface Trend { months: number; to: number; rolling: number }

/**
 * Dashboard-wide view state, shared by every page (like the filter row in Tracksuit's dashboard).
 * The date range and the Timeline's period are kept apart, so switching pages never turns a 6-month
 * date range into a 6-month rolling average, or the reverse.
 */
export interface ViewState {
  viewId: string;
  range: DateRange;
  trend: Trend;
  filters: Partial<Record<Dimension, string[]>>;
  brands: BrandId[];
}

/** Which period a page shows: a date range (one figure per brand) or a trend over time. */
export type PeriodKind = "range" | "trend";
export const periodKind = (page: string): PeriodKind => (page === "funnel/timeline" ? "trend" : "range");

/** Date range presets, the Timeline's spans and its rolling averages, in months. */
export const RANGE_PRESETS = [3, 6, 12];
export const TREND_SPANS = [3, 6, 12, 24]; // 24: the whole survey, two years
export const ROLLING = [1, 3, 6, 12];

/** The last `months` survey months up to `to` (fewer when the survey hasn't run that long). */
export const lastMonths = (months: number, to = LATEST_WAVE): DateRange => ({ from: Math.max(0, to - months + 1), to });
export const rangeMonths = (r: DateRange) => r.to - r.from + 1;
/** "month" or "3 months", as in "the 3 months before". */
export const monthsText = (n: number) => (n === 1 ? "month" : `${n} months`);

/** The same number of months just before a date range (what its ▲▼ compare with), or null when the survey hasn't run that long. */
export function earlierRange(r: DateRange): DateRange | null {
  const n = rangeMonths(r);
  return r.from - n >= 0 ? { from: r.from - n, to: r.from - 1 } : null;
}

/** The preset a date range is (the last 3, 6 or 12 months), or null for a custom range. */
export const presetOf = (r: DateRange): number | null => (r.to === LATEST_WAVE && RANGE_PRESETS.includes(rangeMonths(r)) ? rangeMonths(r) : null);

/** A click in the custom range's month grid: the first sets one end, the second (before or after it) completes the range. */
export function pickMonth(anchor: number | null, month: number): { anchor: number } | { range: DateRange } {
  return anchor === null ? { anchor: month } : { range: { from: Math.min(anchor, month), to: Math.max(anchor, month) } };
}
/** What the month grid highlights: the chosen range, or while picking, from the first click to the hovered month. */
export function shownRange(value: DateRange, anchor: number | null, hover: number | null): DateRange {
  if (anchor === null) return value;
  const other = hover ?? anchor;
  return { from: Math.min(anchor, other), to: Math.max(anchor, other) };
}

/** The months on the Timeline's axis, from the span's first month (never before the survey's first) to `to`. */
export function trendWaves(t: Trend): number[] {
  const from = Math.max(0, t.to - t.months + 1);
  return Array.from({ length: t.to - from + 1 }, (_, i) => from + i);
}
/** Months of data behind a Timeline point: fewer than the rolling average near the survey's first month. */
export const monthsBehind = (wave: number, rolling: number) => Math.min(rolling, wave + 1);

export const initialState = (viewId: string): ViewState => ({
  viewId,
  range: lastMonths(3),
  trend: { months: 12, to: LATEST_WAVE, rolling: 3 },
  filters: {},
  brands: BRANDS.map((b) => b.id),
});

/**
 * The figures on screen as one period, as the API takes it (end_period + smoothing): the date range on
 * snapshot pages; on the Timeline, the rolling window behind its last point.
 */
export interface Period { end: number; months: number }
export const activePeriod = (s: ViewState, kind: PeriodKind): Period =>
  kind === "trend" ? { end: s.trend.to, months: s.trend.rolling } : { end: s.range.to, months: rangeMonths(s.range) };

/** A period's first and last months, as the API takes them. */
export const periodOf = (p: Period) => ({
  start_period: WAVES[Math.max(0, p.end - p.months + 1)],
  end_period: WAVES[p.end],
});
export const smoothingOf = (p: Period) => `${p.months}mo`;

/**
 * The change a page shows, as diagnose_change takes it (from_period's month, the end month, months in each
 * period): a date range against the same months just before it; on the Timeline, its first point against its
 * last. Null when the page has no two periods that don't share months ("Last 12 months", or 12-month averages
 * over one year), since those can't be tested.
 */
export function comparisonOf(s: ViewState, kind: PeriodKind): { from: number; end: number; months: number } | null {
  if (kind === "trend") {
    const first = trendWaves(s.trend)[0];
    return s.trend.to - first >= s.trend.rolling ? { from: first, end: s.trend.to, months: s.trend.rolling } : null;
  }
  const before = earlierRange(s.range);
  return before ? { from: before.to, end: s.range.to, months: rangeMonths(s.range) } : null;
}

/**
 * Puts a period (an end month and a number of months) on the kind of page that shows it: a date range
 * of that many months, or the Timeline's rolling average ending that month. Either part defaults to
 * what's on screen now.
 */
export function periodPatch(s: ViewState, kind: PeriodKind, end?: number, months?: number): Pick<ViewState, "range"> | Pick<ViewState, "trend"> {
  const now = activePeriod(s, kind);
  const e = end ?? now.end;
  const m = months ?? now.months;
  return kind === "trend" ? { trend: { ...s.trend, to: e, rolling: m } } : { range: lastMonths(m, e) };
}

/** "3mo" → 3, "1y" → 12; anything else (or outside 1–12 months) → undefined. */
export function parseMonths(smoothing: string | undefined): number | undefined {
  const m = /^(\d{1,2})mo$/.exec(smoothing ?? "");
  const n = smoothing === "1y" ? 12 : m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : undefined;
}

/**
 * The state an "Open …" button in Ask AI gives: the defaults, only that view's filters, and the answer's
 * period (end_period + smoothing) on the page it opens: a date range there, or the Timeline's rolling average.
 */
export function viewStateFor(viewId: string, v: { page: string; filters: string[]; end_period?: string; smoothing?: string }): ViewState {
  const s: ViewState = { ...initialState(viewId), filters: fromFilterStrings(v.filters) };
  const end = v.end_period ? WAVES.indexOf(v.end_period) : -1;
  return { ...s, ...periodPatch(s, periodKind(v.page), end >= 0 ? end : undefined, parseMonths(v.smoothing)) };
}

export const toFilterStrings = (f: ViewState["filters"]) =>
  (Object.entries(f) as [Dimension, string[]][]).flatMap(([d, vs]) => vs.map((v) => `${d}:${v}`));

/** What the dashboard shows, added to a typed question so "this group" or "this period" means something. */
export function dashboardContext(s: ViewState, kind: PeriodKind): string {
  const f = toFilterStrings(s.filters);
  const filters = `filters ${f.length ? JSON.stringify(f) : "none"}`;
  // The survey's first month, so the model never assumes earlier data exists.
  const start = `the survey starts ${WAVES[0]}, with no earlier data`;
  if (kind === "trend") {
    const { rolling, to } = s.trend;
    const w = trendWaves(s.trend);
    const short = w.filter((x) => monthsBehind(x, rolling) < rolling);
    const partial = short.length
      ? `; ${start}, so ${short.length === 1 ? `the ${WAVES[short[0]]} point averages` : `the points ${WAVES[short[0]]} to ${WAVES[short.at(-1)!]} average`} fewer than ${rolling} months`
      : "";
    const overlap = comparisonOf(s, kind) ? "" : "; every two points share months, so no change between them can be significant";
    return `(Dashboard context: timeline ${WAVES[w[0]]} to ${WAVES[to]}, each month a ${rolling}mo rolling average (smoothing ${rolling}mo)${partial}${overlap}, ${filters}.)`;
  }
  const r = s.range;
  const before = earlierRange(r);
  const changes = before
    ? `; changes compare with ${WAVES[before.from]} to ${WAVES[before.to]}`
    : `; ${start}, so there's no earlier ${monthsText(rangeMonths(r))} to compare with`;
  return `(Dashboard context: date range ${WAVES[r.from]} to ${WAVES[r.to]}, one figure over those months (end_period ${WAVES[r.to]}, smoothing ${rangeMonths(r)}mo)${changes}, ${filters}.)`;
}

export const ViewContext = createContext<{ state: ViewState; set: (patch: Partial<ViewState>) => void; kind: PeriodKind } | null>(null);
export function useView() {
  const ctx = useContext(ViewContext);
  if (!ctx) throw new Error("useView outside ViewContext");
  return ctx;
}
/** The period behind the figures on the current page (see activePeriod). */
export function usePeriod(): Period {
  const { state, kind } = useView();
  return activePeriod(state, kind);
}

/**
 * What a page with its own period shows (Comparison: the last N months against the N before), so Ask AI
 * uses it instead of the dashboard's Date range: `note` is the context added to typed questions, and
 * from/end/months the comparison its "why" suggestion asks about (as in comparisonOf). Null on other pages.
 */
export interface PagePeriod { from: number; end: number; months: number; note: string }
let pagePeriod: PagePeriod | null = null;
const pageListeners = new Set<() => void>();
const setPagePeriod = (p: PagePeriod | null) => {
  pagePeriod = p;
  pageListeners.forEach((l) => l());
};
/** The current page's own period, if it has one (read by Ask AI). */
export function usePagePeriod(): PagePeriod | null {
  return useSyncExternalStore(
    (l) => {
      pageListeners.add(l);
      return () => void pageListeners.delete(l);
    },
    () => pagePeriod,
  );
}
/** A page publishes its own period while it's on screen; it's cleared when the page goes. */
export function usePublishPagePeriod(p: PagePeriod | null) {
  const key = JSON.stringify(p);
  useEffect(() => {
    setPagePeriod(p);
    return () => setPagePeriod(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/** "Dimension:Value" strings → the dashboard's filter state. */
export const fromFilterStrings = (fs: string[]): ViewState["filters"] => {
  const out: ViewState["filters"] = {};
  for (const f of fs) {
    const [d, ...rest] = f.split(":");
    const v = rest.join(":");
    if (d && v) out[d as Dimension] = [...(out[d as Dimension] ?? []), v];
  }
  return out;
};

/** Hash param a view link sets to a new value on each click, so the page opens fresh (see App). */
export const OPEN_PARAM = "open";

/**
 * Where the app is: the hash route's page, its query (#/funnel/timeline?metric=CONSIDERATION&brand=byd)
 * and the raw hash as it was read. App reads it once per hashchange, in the same update as the route,
 * `open` and a link's view state (HashContext), so a page never renders a new link with an old view, or
 * the reverse. Each hashchange gives a new object, even for a hash seen before: the Timeline rewrites its
 * address as the view changes (without a hashchange), so following the first link again must still count.
 */
export interface HashNav { path: string; query: URLSearchParams; hash: string }
export function readNav(): HashNav {
  const hash = window.location.hash;
  const [path, query] = hash.replace(/^#\/?/, "").split("?");
  return { path: path ?? "", query: new URLSearchParams(query ?? ""), hash };
}
export const HashContext = createContext<HashNav | null>(null);

/** The current hash route (App's, or one kept here for a page rendered on its own, as in tests). */
export function useHashNav(): HashNav {
  const app = useContext(HashContext);
  const [own, setOwn] = useState(readNav);
  useEffect(() => {
    if (app) return;
    const on = () => setOwn(readNav());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, [app]);
  return app ?? own;
}
export const useHashQuery = (): URLSearchParams => useHashNav().query;
/** A query parameter on the hash route (e.g. #/funnel/timeline?metric=CONSIDERATION), kept current. */
export const useHashParam = (name: string): string | null => useHashQuery().get(name);

/**
 * Keeps the address in step with the view on screen: `#/path?query`, where the query is the view's
 * share link (or null to leave the address alone). So a reload, or Back and Forward to this page, open
 * what was on screen, not the link that first opened it. It's replaced, not pushed: no hashchange, so
 * nothing re-reads it, and Back isn't filled with every click. Ask AI's `open` stays, so following the
 * same link again still counts as new (see App). Never while a navigation not yet read is under way:
 * Ask AI sets the address before the browser says so, and writing then would turn that link back into
 * this view.
 */
export function useAddress(path: string | null, query: string, nav: HashNav) {
  const written = useRef<string | null>(null);
  useEffect(() => {
    if (path === null) return;
    const now = window.location.hash;
    if (now !== nav.hash && now !== written.current) return;
    const opened = nav.query.get(OPEN_PARAM);
    const hash = `#/${path}?${query}${opened ? `&${OPEN_PARAM}=${encodeURIComponent(opened)}` : ""}`;
    if (now !== hash) window.history.replaceState(window.history.state, "", hash);
    written.current = hash;
  }, [path, query, nav]);
}

const NUMBER = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const monthName = (i: number) => monthYear(i).slice(0, -5);
const yearOf = (i: number) => WAVES[i].slice(0, 4);
/** "June–August 2026", "December 2025–February 2026", "November 2026"; without the year when `year` is false and it's one year. */
function spanText(from: number, to: number, year: boolean): string {
  if (yearOf(from) !== yearOf(to)) return `${monthYear(from)}–${monthYear(to)}`;
  const months = from === to ? monthName(to) : `${monthName(from)}–${monthName(to)}`;
  return year ? `${months} ${yearOf(to)}` : months;
}

/**
 * A "Why?" button's question and the exact diagnosis it needs, built from the settings on screen: the
 * brand, metric, the two months being compared, the rolling window and the group. The question names
 * all of them, so it reads right in the chat; the call carries them, so the answer is about exactly that.
 * A competitor's move is asked from your side: what it means for you, and what you should do.
 * `ranges`: the two figures are date ranges (a snapshot page against the same months just before), so
 * the question names both ranges instead of two months and a rolling average.
 */
export function whyAsk(o: {
  brand_id: BrandId; metric: Metric; diff: number; fromWave: number; endWave: number; smoothing: number; filters: string[]; ranges?: boolean;
}): { question: string; call: AskCall } {
  const ours = brandName(ACCOUNT_BRAND);
  const group = o.filters.length ? ` among ${plainGroup(o.filters)}` : "";
  const window = o.smoothing === 3 ? "" : o.smoothing === 1 ? " (no rolling average)" : ` (${o.smoothing}-month averages)`;
  const prev = Math.max(0, o.fromWave - o.smoothing + 1);
  const cur = Math.max(0, o.endWave - o.smoothing + 1);
  // A Timeline point near the survey's start averages fewer months than the rest: say so, so it isn't read as a full average.
  const behind = monthsBehind(o.fromWave, o.smoothing);
  const when = o.ranges
    ? `from ${spanText(prev, o.fromWave, yearOf(o.fromWave) !== yearOf(o.endWave))} to ${spanText(cur, o.endWave, true)}`
    : behind < o.smoothing
      ? `between ${monthYear(o.fromWave)} (${NUMBER[behind]} month${behind === 1 ? "" : "s"} of data) and ${monthYear(o.endWave)}${window}`
      : `between ${monthSpan(o.fromWave, o.endWave)}${window}`;
  const move = `${brandName(o.brand_id)}'s ${METRIC_LABEL[o.metric].toLowerCase()} ${o.diff < 0 ? "fall" : "rise"} ${Math.round(Math.abs(o.diff) * 100)} points ${when}${group}`;
  return {
    question: o.brand_id === ACCOUNT_BRAND
      ? `Why did ${move}? What are the likely causes, and what should we do?`
      : `Why did ${move}? What does it mean for ${ours}, and what should we do?`,
    call: {
      name: "diagnose_change",
      input: {
        brand_id: o.brand_id, metric: o.metric, filters: o.filters,
        from_period: WAVES[o.fromWave], end_period: WAVES[o.endWave], smoothing: `${o.smoothing}mo`,
      },
    },
  };
}
