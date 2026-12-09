// Funnel → Comparison, laid out like Tracksuit's: "Show comparisons for: <metric>" above the
// Demographics and Brands filters, then a card "Comparing <metric> from [Last 6 months] with the
// [Preceding period]" with one pair of bars per brand: Competitor Average first, then the brands in
// the Brands filter, A to Z (your brand isn't moved first, as in Tracksuit). The earlier period is the
// light bar, the later one dark, and the badge between them is the change: filled when it's a real
// change (click it to ask AI why), a plain arrow when it could be survey noise, "–" when there's none.
// As in Tracksuit, each pair is drawn to its own scale (the taller bar fills the card), so the
// numbers always fit inside the bars.
//
// The page has its own period ("Last N months"), not the dashboard's Date range: the filter row has no
// period, an Ask AI link carries it as ?months=N, and Ask AI is told what the page compares (see
// comparisonContext). Its route keeps the "range" kind, since each bar is one figure over a run of months.
// As on the other pages, the reliability chip sits in the card's "Filtered by" line (reading the later
// period), and Share sits by the "?" button: its link (metric, months, vs, filters, brands) is also the
// page's address, kept in step with the controls.
import { ArrowDown, ArrowUp, CircleQuestionMark } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ACCOUNT_BRAND, BRANDS, CATEGORY_VIEW, LATEST_WAVE, METRICS, METRIC_LABEL, WAVES, monthLabel, type BrandId, type Metric } from "../../../lib/domain.ts";
import { twoProportionTest } from "../../../lib/stats.ts";
import { api, labs, pct, type AverageItem, type FunnelItem, type FunnelParams } from "../api.ts";
import { FilterBar } from "../components/FilterBar.tsx";
import { FilteredBy } from "../components/FilteredBy.tsx";
import { HoverCard, LikelyCard, isWeak } from "../components/Likely.tsx";
import { MenuItem, MenuLabel, TitleDropdown, usePopover } from "../components/Menu.tsx";
import { ReliabilityMeter, type PagePeriods } from "../components/ReliabilityMeter.tsx";
import { ShareMenu } from "../components/ShareMenu.tsx";
import { csvPct, fileName, shareQuery, shareUrl, type CsvRow } from "../share.ts";
import {
  ViewContext, lastMonths, rangeMonths, toFilterStrings, useAddress, useHashNav, usePublishPagePeriod, useView, whyAsk, type PagePeriod, type ViewState,
} from "../state.ts";
import { askAi, useAsync } from "../useAsync.ts";

// ---------- periods ----------

/** The periods on offer, in months. Each is the latest months of the survey. */
export const PERIODS = [3, 6, 12] as const;
export type Months = (typeof PERIODS)[number];
/** What the latest months are compared with: the months just before them, or the same months a year earlier. */
export const COMPARISONS = ["preceding", "last_year"] as const;
export type Vs = (typeof COMPARISONS)[number];
export const VS_LABEL: Record<Vs, string> = { preceding: "Preceding period", last_year: "Same period last year" };
export const periodLabel = (m: number) => `Last ${m} months`;

/** A run of survey months, as indexes into WAVES. Below 0 is before the survey started. */
export interface Span { start: number; end: number }

/** The later period: the last `months` months up to `end` (the latest month). */
export const laterSpan = (months: number, end = LATEST_WAVE): Span => ({ start: end - months + 1, end });

/** The earlier period it's compared with, the same length: just before it, or a year before it. */
export function earlierSpan(months: number, vs: Vs, end = LATEST_WAVE): Span {
  const last = vs === "preceding" ? end - months : end - 12;
  return { start: last - months + 1, end: last };
}

/**
 * "Jun 2026", in the dashboard's month style (lib/domain's monthLabel), for any month index: also before
 * the survey started (-1 is Nov 2024). Waves are consecutive months (at least twelve of them), so index i
 * falls in the same calendar month as wave i mod 12.
 */
export function monthAt(i: number): string {
  if (i >= 0 && i < WAVES.length) return monthLabel(i);
  const [y, m] = WAVES[0].split("-").map(Number);
  return `${monthLabel(((i % 12) + 12) % 12).slice(0, 3)} ${y + Math.floor((m - 1 + i) / 12)}`;
}
export const spanLabel = (s: Span) => (s.start === s.end ? monthAt(s.end) : `${monthAt(s.start)} — ${monthAt(s.end)}`);

/**
 * Why a comparison can't be made yet, naming the months it would need from before the survey started
 * ("Needs Dec 2023 — Nov 2024; the survey started Dec 2024"), or null when it can. With two years of
 * waves every option the page offers can be made; this guards an end month early in the survey.
 */
export function unavailable(months: number, vs: Vs, end = LATEST_WAVE): string | null {
  const later = laterSpan(months, end);
  const earlier = earlierSpan(months, vs, end);
  const first = Math.min(later.start, earlier.start);
  if (first >= 0) return null;
  const missing = { start: first, end: later.start < 0 ? -1 : Math.min(-1, earlier.end) };
  return `Needs ${spanLabel(missing)}; the survey started ${monthAt(0)}`;
}

/**
 * The comparison to use after picking a period: the current one if it works for that period, else the
 * first that does, or null when none does (the period can't be picked yet).
 */
export function comparisonFor(months: number, vs: Vs, end = LATEST_WAVE): Vs | null {
  return unavailable(months, vs, end) === null ? vs : (COMPARISONS.find((c) => unavailable(months, c, end) === null) ?? null);
}
/** A period can be picked when at least one comparison works for it. */
export const canPick = (months: number, end = LATEST_WAVE) => comparisonFor(months, COMPARISONS[0], end) !== null;

/** The period an Ask AI link names (?months=6), when the page can compare it with the months before. */
export function monthsFromLink(param: string | null): Months | null {
  const m = PERIODS.find((p) => String(p) === param);
  return m && unavailable(m, "preceding") === null ? m : null;
}
/** What a share link compares those months with (?vs=last_year), when it can; the preceding months otherwise. */
export function vsFromLink(param: string | null, months: Months): Vs {
  const vs = COMPARISONS.find((c) => c === param);
  return vs && unavailable(months, vs) === null ? vs : "preceding";
}

// ---------- what the page asks the API, and tells Ask AI ----------

/** Everything the page shows depends on: its period and comparison, the metric, the group and the brands shown. */
export interface Choice { months: Months; vs: Vs; metric: Metric; filters: string[]; brands: readonly string[] }

/**
 * The API calls for a choice: each period's funnel (one figure per brand over that period's months,
 * with every brand, so the Brands filter needs no new call), and the average of the competitors shown
 * when there are two or more. Null when the survey can't make that comparison.
 */
export function comparisonRequest(c: Choice, end = LATEST_WAVE) {
  if (unavailable(c.months, c.vs, end)) return null;
  const earlier = earlierSpan(c.months, c.vs, end);
  const later = laterSpan(c.months, end);
  const at = (e: number): FunnelParams => ({
    start_period: WAVES[e], end_period: WAVES[e], smoothing: `${c.months}mo`, filters: c.filters, metrics: [c.metric], minimum_indicator: "INSUFFICIENT",
  });
  const competitors = BRANDS.map((b) => b.id as string).filter((id) => c.brands.includes(id) && id !== ACCOUNT_BRAND);
  return {
    earlier,
    later,
    funnel: [at(earlier.end), at(later.end)] as const,
    average: competitors.length >= 2 ? ([{ ...at(earlier.end), brand_ids: competitors }, { ...at(later.end), brand_ids: competitors }] as const) : null,
  };
}

/**
 * What the page compares, for Ask AI: the context added to a typed question (the page shows two periods
 * and has no Date range, so the dashboard's own note would be wrong here), and the comparison its "why"
 * suggestion asks about.
 */
export function comparisonContext(c: Choice, end = LATEST_WAVE): PagePeriod | null {
  if (unavailable(c.months, c.vs, end)) return null;
  const earlier = earlierSpan(c.months, c.vs, end);
  const later = laterSpan(c.months, end);
  const against = c.vs === "preceding" ? `the preceding ${c.months} months` : `the same ${c.months} months a year earlier`;
  const filters = `filters ${c.filters.length ? JSON.stringify(c.filters) : "none"}`;
  return {
    from: earlier.end, end: later.end, months: c.months,
    note:
      `(Dashboard context: Comparison page, ${c.metric} for each brand shown and the competitor average: ` +
      `${WAVES[later.start]} to ${WAVES[later.end]} (end_period ${WAVES[later.end]}, smoothing ${c.months}mo) against ${against}, ` +
      `${WAVES[earlier.start]} to ${WAVES[earlier.end]} (from_period ${WAVES[earlier.end]}); one figure per brand and period; ` +
      `the survey runs ${WAVES[0]} to ${WAVES[LATEST_WAVE]}, with no earlier data; brand_ids ${JSON.stringify(c.brands)}, ${filters}.)`,
  };
}

// ---------- cards ----------

export interface Change { diff: number; is_significant: boolean }
/** A value on a card. `range` only when it rests on under 200 people (its likely range, shown on hover). */
export interface Value { percent: number; range?: { ci: [number, number]; people: number } }
/** One card: a brand's (or the competitor average's) value in each period and the change between them. */
export interface Pair { id: string; name: string; average: boolean; before: Value | null; after: Value | null; change: Change | null }

export const AVERAGE_ID = "competitor-average";
type Point = Pick<FunnelItem, "period" | "value" | "sample" | "precision" | "change">;

/**
 * The change from the earlier period to the later one. The API's own change is used when it's against
 * exactly this earlier period (the preceding one); otherwise the same test runs here. The two periods
 * never overlap, so they're different people and the test is valid.
 */
export function periodChange(before: Point, after: Point): Change {
  if (after.change && after.change.vs_period === before.period) return { diff: after.change.diff, is_significant: after.change.is_significant };
  const t = twoProportionTest(before.value.percent, before.precision.n_eff, after.value.percent, after.precision.n_eff);
  return { diff: t.diff, is_significant: t.significant };
}

/** A period's value, or null when no one in the group answered in it. */
const valueOf = (i: Point | undefined): Value | null =>
  !i || i.sample.size === 0 ? null : { percent: i.value.percent, ...(isWeak(i.sample) ? { range: { ci: i.precision.ci, people: i.sample.size } } : {}) };
const pairOf = (id: string, name: string, average: boolean, before?: Point, after?: Point): Pair => {
  const b = valueOf(before);
  const a = valueOf(after);
  return { id, name, average, before: b, after: a, change: before && after && b && a ? periodChange(before, after) : null };
};

/**
 * The cards in order: Competitor Average first (from the API, which averages each respondent's answers
 * over the competitors, so its change is tested properly), then each brand in the Brands filter, A to Z
 * (as in Tracksuit, your brand keeps its alphabetical place).
 */
export function comparisonCards(before: FunnelItem[], after: FunnelItem[], brands: readonly string[], average?: { before?: AverageItem; after?: AverageItem } | null): Pair[] {
  const cards = BRANDS.filter((b) => brands.includes(b.id))
    .map((b) => pairOf(b.id, b.name, false, before.find((i) => i.brand_id === b.id), after.find((i) => i.brand_id === b.id)))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  return average ? [pairOf(AVERAGE_ID, "Competitor Average", true, average.before, average.after), ...cards] : cards;
}

/** Whether no one in the group answered in each period ([earlier, later]): then there's nothing to compare. */
export const emptyPeriods = (before: FunnelItem[], after: FunnelItem[]) => [before, after].map((rows) => !rows.some((r) => r.sample.size > 0)) as [boolean, boolean];

/** The badge's number: the change in whole points, rounded as everywhere else in the app (and in the diagnosis); 0 shows as "–". */
export const points = (c: Change) => Math.round(Math.abs(c.diff) * 100);

/** What a card's Why? asks: exactly the comparison on screen when the data was loaded. Null when there's nothing to ask (no real change, or the average). */
export function whyArgs(p: Pair, c: Choice, end = LATEST_WAVE): Parameters<typeof whyAsk>[0] | null {
  if (p.average || !p.change?.is_significant || points(p.change) === 0) return null;
  return {
    brand_id: p.id as BrandId, metric: c.metric, diff: p.change.diff, fromWave: earlierSpan(c.months, c.vs, end).end, endWave: laterSpan(c.months, end).end,
    smoothing: c.months, filters: c.filters, ranges: true,
  };
}

/** The cards as CSV rows for Share: each brand's (and the competitor average's) value in each period and the change. */
export function comparisonCsvRows(cards: Pair[], c: Choice, demographics: string, end = LATEST_WAVE): CsvRow[] {
  const [earlier, later] = [spanLabel(earlierSpan(c.months, c.vs, end)), spanLabel(laterSpan(c.months, end))];
  return [
    ["Brand", "Metric", "Earlier period", "Earlier (%)", "Later period", "Later (%)", "Change (points)", "Real change", "Compared with", "Demographics"],
    ...cards.map((p) => [
      p.name, METRIC_LABEL[c.metric], earlier, p.before ? csvPct(p.before.percent) : "", later, p.after ? csvPct(p.after.percent) : "",
      p.change ? csvPct(p.change.diff) : "", p.change ? (p.change.is_significant ? "Yes" : "No") : "", VS_LABEL[c.vs], demographics,
    ]),
  ];
}

// ---------- page ----------

const BAR_H = 132; // px, the taller bar of a pair
const LABEL_MIN = 26; // px: a bar shorter than this shows its number above it
const EARLIER = "#cfc6ee";
const LATER = "#5e4a9c";

// Kept while you move around the app; back to Tracksuit's default on refresh (like Conversion's Display).
let remembered: { months: Months; vs: Vs } = { months: 6, vs: "preceding" };

/** The period lengths that can be picked now, and how the reliability meter's longer-period fix reads here. */
const METER_PERIODS: PagePeriods = { months: PERIODS.filter((m) => canPick(m)), title: (m) => `Compare the last ${m} months` };
const isMetric = (m: string | null): m is Metric => !!m && (METRICS as readonly string[]).includes(m);

export function Comparison() {
  const { state } = useView();
  // Links from Ask AI: #/funnel/comparison?metric=CONSIDERATION&brand=byd&months=6. A share link (or
  // this page's own address, kept in step below) adds vs=last_year and the view's filters and brands.
  const nav = useHashNav();
  const metricParam = nav.query.get("metric");
  const brandParam = nav.query.get("brand");
  const monthsParam = nav.query.get("months");
  const vsParam = nav.query.get("vs");
  const [metric, setMetric] = useState<Metric>(() => (isMetric(metricParam) ? metricParam : "PROMPTED_AWARENESS"));
  const [months, setMonths] = useState<Months>(() => monthsFromLink(monthsParam) ?? remembered.months);
  const [vs, setVs] = useState<Vs>(() => {
    const m = monthsFromLink(monthsParam);
    return m ? vsFromLink(vsParam, m) : remembered.vs;
  });
  useEffect(() => {
    remembered = { months, vs };
  }, [months, vs]);
  // A new link without a remount (pasted into this tab, say) is applied in the render that brings it,
  // even when it names the metric the address already had: each hashchange is a new `nav`.
  const [appliedNav, setAppliedNav] = useState(nav);
  if (appliedNav !== nav) {
    setAppliedNav(nav);
    if (isMetric(metricParam)) setMetric(metricParam);
    const m = monthsFromLink(monthsParam);
    if (m) { setMonths(m); setVs(vsFromLink(vsParam, m)); }
  }

  const pickMonths = useCallback((m: Months) => {
    const next = comparisonFor(m, vs);
    if (!next) return;
    setMonths(m);
    setVs(next);
  }, [vs]);

  const filters = toFilterStrings(state.filters);
  const filtersKey = JSON.stringify(filters);
  const choice: Choice = useMemo(
    () => ({ months, vs, metric, filters, brands: state.brands }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [months, vs, metric, filtersKey, state.brands.join()],
  );
  usePublishPagePeriod(comparisonContext(choice));

  // The linked brand (from an Ask AI link) stays outlined until the period, comparison, metric or group changes.
  const viewKey = JSON.stringify([months, vs, metric, filters]);
  const [linked, setLinked] = useState(() => (brandParam ? { brand: brandParam, key: viewKey } : null));
  useEffect(() => {
    if (linked && linked.key !== viewKey) setLinked(null);
  }, [linked, viewKey]);

  const data = useAsync(async () => {
    const req = comparisonRequest(choice);
    if (!req) return null;
    const [before, after, average] = await Promise.all([
      api.funnel(state.viewId, req.funnel[0]),
      api.funnel(state.viewId, req.funnel[1]),
      req.average ? Promise.all([labs.competitorAverage(state.viewId, req.average[0]), labs.competitorAverage(state.viewId, req.average[1])]) : null,
    ]);
    return { choice, before, after, average: average && { before: average[0][0], after: average[1][0] } };
  }, [state.viewId, JSON.stringify(choice)]);

  // Everything below the controls comes from the data and the choice it was loaded for, so a reload never
  // puts old bars under new labels; Why? waits until the new data is in.
  const shown = data.data;
  const shownChoice = shown?.choice ?? choice;
  const earlier = earlierSpan(shownChoice.months, shownChoice.vs);
  const later = laterSpan(shownChoice.months);
  const cards = shown ? comparisonCards(shown.before, shown.after, shown.choice.brands, shown.average) : [];
  const [emptyBefore, emptyAfter] = shown ? emptyPeriods(shown.before, shown.after) : [false, false];
  const explain = (p: Pair) => {
    const args = shown && !data.loading ? whyArgs(p, shown.choice) : null;
    if (!args) return;
    const { question, call } = whyAsk(args);
    askAi(question, call);
  };

  const f = shownChoice.filters.map((s) => s.split(":")[1]);
  const demographics = f.length ? f.join(", ") : "All demographics";
  const filteredBy = [demographics, CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name];

  // Share: a link to the comparison the controls ask for, and the cards' figures. The address keeps up
  // with it, so a reload, Back or Forward reopens what's on screen.
  const linkQuery = shareQuery(state, "range", { metric, months: String(months), vs }).toString();
  useAddress("funnel/comparison", linkQuery, nav);
  const csvName = fileName("funnel-lab", METRIC_LABEL[shownChoice.metric], "last", String(shownChoice.months), "months", "vs", VS_LABEL[shownChoice.vs]);

  return (
    <div className="space-y-5">
      <h1 className="flex flex-wrap items-baseline gap-x-2 text-2xl font-medium">
        Show comparisons for:
        <TitleDropdown value={METRIC_LABEL[metric]}>
          {(close) => (
            <>
              <MenuLabel>View for all brands</MenuLabel>
              {METRICS.map((m) => (
                <MenuItem key={m} selected={m === metric} onClick={() => { setMetric(m); close(); }}>{METRIC_LABEL[m]}</MenuItem>
              ))}
            </>
          )}
        </TitleDropdown>
      </h1>
      <FilterBar
        showPeriod={false}
        right={
          <div className="flex items-center gap-2">
            <Help />
            <ShareMenu
              link={() => shareUrl("funnel/comparison", new URLSearchParams(linkQuery))}
              csv={shown && !emptyBefore && !emptyAfter ? () => comparisonCsvRows(cards, shownChoice, demographics) : undefined}
              name={csvName}
            />
          </div>
        }
      />

      <section className="rounded-3xl bg-lavender-100 p-4 sm:p-6">
        <h2 className="mb-4 flex flex-wrap items-baseline gap-x-1.5 text-lg">
          Comparing {METRIC_LABEL[metric]} from
          <TitleDropdown value={periodLabel(months)} width="w-72">
            {(close) => PERIODS.map((m) => {
              const reason = comparisonFor(m, vs) ? null : unavailable(m, vs);
              return (
                <MenuItem key={m} selected={m === months} disabled={!!reason} onClick={() => { pickMonths(m); close(); }}>
                  <Option label={periodLabel(m)} reason={reason} />
                </MenuItem>
              );
            })}
          </TitleDropdown>
          with the
          <TitleDropdown value={VS_LABEL[vs]} width="w-72">
            {(close) => COMPARISONS.map((c) => {
              const reason = unavailable(months, c);
              return (
                <MenuItem key={c} selected={c === vs} disabled={!!reason} onClick={() => { setVs(c); close(); }}>
                  <Option label={VS_LABEL[c]} reason={reason} />
                </MenuItem>
              );
            })}
          </TitleDropdown>
        </h2>
        <div className="rounded-2xl bg-[#fbf9f5] p-4 sm:p-5">
          <FilteredBy
            className="mb-6 border-b border-[#ece7f3] pb-3"
            parts={filteredBy}
            reliability={<PeriodMeter metric={metric} months={months} onMonths={pickMonths} />}
          />
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_190px]">
            {emptyBefore || emptyAfter ? (
              <p className="self-start rounded-2xl bg-lavender-50 px-5 py-8 text-center text-sm leading-relaxed text-ink-soft">
                No one in this group answered in {emptyBefore && emptyAfter ? "either period" : spanLabel(emptyBefore ? earlier : later)}, so there's nothing to compare.
                <br />
                Widen the demographic filters to see the comparison.
              </p>
            ) : (
              <div className={`grid grid-cols-2 gap-x-4 gap-y-9 transition-opacity sm:grid-cols-3 sm:gap-x-6 ${data.loading ? "opacity-60" : ""}`} aria-busy={data.loading}>
                {cards.length
                  ? cards.map((p) => (
                      <PairCard
                        key={p.id} pair={p} earlier={spanLabel(earlier)} later={spanLabel(later)}
                        onExplain={data.loading ? undefined : () => explain(p)} linked={!!linked && p.id === linked.brand}
                      />
                    ))
                  : Array.from({ length: 6 }, (_, i) => <div key={i} className="mx-auto h-[156px] w-full max-w-56 animate-pulse rounded-xl bg-lavender-50" />)}
              </div>
            )}
            <ul className="order-first flex flex-wrap gap-x-6 gap-y-3 lg:order-none lg:block lg:space-y-5 lg:pt-2">
              <LegendItem color={EARLIER} span={earlier} label={VS_LABEL[shownChoice.vs]} />
              <LegendItem color={LATER} span={later} label={periodLabel(shownChoice.months)} />
            </ul>
          </div>
          <p className="mt-8 text-[11px] leading-snug text-ink-soft">
            Filled arrows are real changes, not survey noise: click one to ask AI why. Each pair of bars has its own scale, so compare brands by their numbers.
            {!emptyBefore && !emptyAfter && cards.some((p) => p.before?.range || p.after?.range) && " Bars with a line at the side are based on under 200 people: hover for the likely range."}
          </p>
        </div>
      </section>
    </div>
  );
}

/** A dropdown option, with the reason underneath when it can't be picked yet. */
function Option({ label, reason }: { label: string; reason: string | null }) {
  return (
    <span className="min-w-0">
      <span className="block">{label}</span>
      {reason && <span className="block text-[11px] text-ink-soft">{reason}</span>}
    </span>
  );
}

function LegendItem({ color, span, label }: { color: string; span: Span; label: string }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className="mt-0.5 size-3 shrink-0 rounded-full" style={{ background: color }} aria-hidden />
      <span>
        <span className="block text-xs">{spanLabel(span)}</span>
        <span className="block text-[11px] text-ink-soft">{label}</span>
      </span>
    </li>
  );
}

/** "?" next to the filters: what the page shows, in a few lines. */
function Help() {
  const { open, setOpen, ref } = usePopover();
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label="About this page"
        className={`flex size-10 items-center justify-center rounded-full transition ${open ? "bg-lavender-100" : "hover:bg-lavender-50"}`}
      >
        <CircleQuestionMark className="size-5" aria-hidden />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="About comparisons"
          className="absolute right-0 top-full z-30 mt-1 w-80 max-w-[calc(100vw-2rem)] space-y-2 rounded-xl border border-[#e4dfec] bg-[#fbf9f5] px-4 py-3 text-sm leading-snug shadow-[0_8px_24px_rgba(59,47,92,0.12)]"
        >
          <p>Compare each brand's funnel metric over the last 3, 6 or 12 months with the period just before it, or with the same months a year earlier.</p>
          <p>A filled arrow is a real change, not survey noise: click it to ask AI why. Competitor Average is the average of the competitors shown.</p>
          {PERIODS.some((m) => !canPick(m) || COMPARISONS.some((vs) => unavailable(m, vs))) && (
            <p className="text-ink-soft">The survey started in {monthLabel(0)}, so comparisons that need earlier months aren't available yet.</p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The reliability meter, reading the later period shown here (the last `months` months, as a date range)
 * rather than the dashboard's Date range, which this page doesn't use. It only offers longer periods the
 * page can compare, and picking one sets the page's period, never the dashboard's Date range; other
 * fixes (filters) apply as on every page.
 */
export function pageMeterContext(
  ctx: { state: ViewState; set: (patch: Partial<ViewState>) => void },
  months: number,
  onMonths: (m: Months) => void,
): { state: ViewState; set: (patch: Partial<ViewState>) => void; kind: "range" } {
  return {
    state: { ...ctx.state, range: lastMonths(months) },
    kind: "range",
    set: (patch) => {
      const { range, ...rest } = patch;
      const m = range && range.to === LATEST_WAVE ? PERIODS.find((p) => p === rangeMonths(range)) : undefined;
      if (m && canPick(m)) onMonths(m);
      if (Object.keys(rest).length) ctx.set(rest);
    },
  };
}

function PeriodMeter({ metric, months, onMonths }: { metric: Metric; months: Months; onMonths: (m: Months) => void }) {
  const { state, set } = useView();
  const value = useMemo(() => pageMeterContext({ state, set }, months, onMonths), [state, set, months, onMonths]);
  return (
    <ViewContext.Provider value={value}>
      <ReliabilityMeter metric={metric} periods={METER_PERIODS} />
    </ViewContext.Provider>
  );
}

function PairCard({ pair, earlier, later, onExplain, linked }: { pair: Pair; earlier: string; later: string; onExplain?: () => void; linked: boolean }) {
  // The pair's scale: its taller bar, or the top of a likely range drawn above it.
  const values = [pair.before, pair.after].filter((v): v is Value => !!v);
  const top = Math.max(1e-4, ...values.map((v) => Math.max(v.percent, v.range?.ci[1] ?? 0)));
  return (
    <figure className={`min-w-0 rounded-2xl ${linked ? "bg-lavender-50 p-2 ring-1 ring-lavender-300 -m-2" : ""}`}>
      <div className="relative mx-auto flex max-w-56 items-end gap-1" style={{ height: BAR_H }}>
        <Column value={pair.before} top={top} color={EARLIER} side="left" title={`${pair.name} · ${earlier}`} />
        <Column value={pair.after} top={top} color={LATER} side="right" title={`${pair.name} · ${later}`} />
        {pair.change && <Badge change={pair.change} onExplain={pair.average ? undefined : onExplain} name={pair.name} />}
      </div>
      <figcaption className="mt-2 truncate text-center text-sm" title={pair.name}>{pair.name}</figcaption>
    </figure>
  );
}

// Where things sit across a bar. The change badge covers the inner bottom corner and the % sits toward the
// outer side, so a weak value's likely range runs up the outer edge, clear of both on any bar height.
const LABEL_X = { left: "max(42%, 30px)", right: "min(58%, calc(100% - 30px))" };
const RANGE_X = { left: "9px", right: "calc(100% - 9px)" };

/** One period's bar: as tall as its value on the pair's scale, its number inside at the bottom. */
function Column({ value, top, color, side, title }: { value: Value | null; top: number; color: string; side: "left" | "right"; title: string }) {
  const h = value ? (value.percent / top) * BAR_H : 0;
  const dark = color === LATER;
  const inside = h >= LABEL_MIN;
  const bar = (
    <>
      {value && value.percent > 0 && <div className="absolute inset-x-0 bottom-0 rounded-lg" style={{ height: Math.max(2, h), background: color }} />}
      {value?.range && <VRange value={value.percent} ci={value.range.ci} top={top} dark={dark} x={RANGE_X[side]} />}
      <span
        className={`absolute -translate-x-1/2 text-xs tabular-nums ${inside ? (dark ? "text-white/85" : "text-ink-soft") : "text-ink-soft"}`}
        style={{ left: LABEL_X[side], bottom: inside ? 8 : h + 4 }}
      >
        {value ? pct(value.percent) : "–"}
      </span>
    </>
  );
  return value?.range ? (
    <HoverCard className="relative block h-full min-w-0 flex-1 outline-none" card={<LikelyCard title={title} value={value.percent} ci={value.range.ci} people={value.range.people} />}>
      {bar}
    </HoverCard>
  ) : (
    <div className="relative h-full min-w-0 flex-1" title={value ? `${title}: ${pct(value.percent, 1)}` : undefined}>{bar}</div>
  );
}

/**
 * A weak value's likely range, drawn up the bar's outer edge as on the other charts' bars: a line from the
 * low end to the high end with caps, light over the bar and faint ink above it, and a small ring at the
 * bar's top, which is the value.
 */
function VRange({ value, ci, top, dark, x }: { value: number; ci: [number, number]; top: number; dark: boolean; x: string }) {
  const y = (v: number) => (Math.min(1, Math.max(0, v)) / top) * BAR_H;
  const lo = y(Math.min(ci[0], value));
  const at = y(value);
  const hi = Math.max(y(Math.max(ci[1], value)), at + 7); // keep the top cap clear of the ring
  const over = dark ? "rgba(255,255,255,0.8)" : "rgba(59,47,92,0.4)";
  const above = "rgba(59,47,92,0.35)";
  return (
    <span className="pointer-events-none absolute inset-0 z-[2]" aria-hidden>
      {at > lo && <span className="absolute w-px -translate-x-1/2" style={{ left: x, bottom: lo, height: at - lo, background: over }} />}
      <span className="absolute w-px -translate-x-1/2" style={{ left: x, bottom: at, height: hi - at, background: above }} />
      {at > lo && <span className="absolute h-px w-2.5 -translate-x-1/2" style={{ left: x, bottom: lo, background: over }} />}
      <span className="absolute h-px w-2.5 -translate-x-1/2" style={{ left: x, bottom: hi, background: above }} />
      <span className="absolute size-2 -translate-x-1/2 translate-y-1/2 rounded-full bg-white" style={{ left: x, bottom: at, boxShadow: `0 0 0 1.5px ${dark ? LATER : "#8f7fd0"}` }} />
    </span>
  );
}

/**
 * The change badge between the bars: filled circle = a real change (click for Why? when `onExplain` is
 * given, which it isn't while new data loads), plain arrow = could be noise, "–" = no change.
 */
function Badge({ change, onExplain, name }: { change: Change; onExplain?: () => void; name: string }) {
  const n = points(change);
  const down = change.diff < 0;
  const base = "absolute bottom-1.5 left-1/2 z-10 flex h-5 -translate-x-1/2 items-center gap-1 rounded-full bg-white/95 px-1.5 text-[11px] font-semibold tabular-nums text-ink shadow-[0_1px_3px_rgba(59,47,92,0.15)]";
  if (n === 0) return <span className={`${base} px-2.5`} title="No change">–</span>;
  if (!change.is_significant) {
    const Arrow = down ? ArrowDown : ArrowUp;
    return (
      <span className={base} title="Could be survey noise">
        <Arrow className="size-3" strokeWidth={2.5} aria-hidden />
        <span className="sr-only">{down ? "down" : "up"}</span>
        {n}%
      </span>
    );
  }
  const fill = down ? "#c8473d" : "#3f8f5b";
  const icon = (
    <svg viewBox="0 0 14 14" className="size-3.5 shrink-0" aria-hidden>
      <circle cx="7" cy="7" r="7" fill={fill} />
      <path d={down ? "M7,3.8 L7,10 M4.6,7.6 L7,10 L9.4,7.6" : "M7,10.2 L7,4 M4.6,6.4 L7,4 L9.4,6.4"} stroke="white" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  if (!onExplain) {
    return (
      <span className={base} title="A real change, not survey noise">
        {icon}
        <span className="sr-only">{down ? "down" : "up"}</span>
        {n}%
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onExplain}
      title="A real change, not survey noise. Click to ask AI why."
      aria-label={`${name} ${down ? "down" : "up"} ${n} points, a real change. Ask AI why`}
      className={`${base} cursor-pointer ring-1 ring-transparent transition ${down ? "hover:bg-red-100 hover:ring-red-ok" : "hover:bg-mint-100 hover:ring-mint-600"}`}
    >
      {icon}
      {n}%
    </button>
  );
}
