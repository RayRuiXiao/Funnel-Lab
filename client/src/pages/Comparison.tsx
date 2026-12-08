// Funnel → Comparison, laid out like Tracksuit's: "Show comparisons for: <metric>" above the
// Demographics and Brands filters, then a card "Comparing <metric> from [Last 6 months] with the
// [Preceding period]" with one pair of bars per brand: Competitor Average first, then the brands in
// the Brands filter, A to Z (your brand isn't moved first, as in Tracksuit). The earlier period is the
// light bar, the later one dark, and the badge between them is the change: filled when it's a real
// change (click it to ask AI why), a plain arrow when it could be survey noise, "–" when there's none.
// As in Tracksuit, each pair is drawn to its own scale (the taller bar fills the card), so the
// numbers always fit inside the bars.
import { ArrowDown, ArrowUp, CircleQuestionMark } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ACCOUNT_BRAND, BRANDS, CATEGORY_VIEW, LATEST_WAVE, METRICS, METRIC_LABEL, WAVES, monthLabel, type BrandId, type Metric } from "../../../lib/domain.ts";
import { normalCdf, twoProportionTest } from "../../../lib/stats.ts";
import { api, pct, type FunnelItem } from "../api.ts";
import { FilterBar } from "../components/FilterBar.tsx";
import { HoverCard, LikelyCard, isWeak } from "../components/Likely.tsx";
import { MenuItem, MenuLabel, TitleDropdown, usePopover } from "../components/Menu.tsx";
import { ReliabilityMeter, type PagePeriods } from "../components/ReliabilityMeter.tsx";
import { OPEN_PARAM, ViewContext, lastMonths, rangeMonths, toFilterStrings, useHashParam, useView, whyAsk, type ViewState } from "../state.ts";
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
 * the survey started (-1 is Nov 2025). The survey runs twelve consecutive months, so index i is the same
 * calendar month as index i mod 12.
 */
export function monthAt(i: number): string {
  if (i >= 0 && i < WAVES.length) return monthLabel(i);
  const [y, m] = WAVES[0].split("-").map(Number);
  return `${monthLabel(((i % 12) + 12) % 12).slice(0, 3)} ${y + Math.floor((m - 1 + i) / 12)}`;
}
export const spanLabel = (s: Span) => (s.start === s.end ? monthAt(s.end) : `${monthAt(s.start)} — ${monthAt(s.end)}`);

/** Why a comparison can't be made yet (a month it needs is before the survey started), or null when it can. */
export function unavailable(months: number, vs: Vs, end = LATEST_WAVE): string | null {
  const first = Math.min(laterSpan(months, end).start, earlierSpan(months, vs, end).start);
  return first < 0 ? `Needs survey data from ${monthAt(first)}` : null;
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

// ---------- cards ----------

export interface Change { diff: number; is_significant: boolean }
/** A value on a card. `range` only when it rests on under 200 people (its likely range, shown on hover). */
export interface Value { percent: number; range?: { ci: [number, number]; people: number } }
/** One card: a brand's (or the competitor average's) value in each period and the change between them. */
export interface Pair { id: string; name: string; average: boolean; before: Value | null; after: Value | null; change: Change | null }

export const AVERAGE_ID = "competitor-average";

/**
 * The change from the earlier period to the later one. The API's own change is used when it's against
 * exactly this earlier period (the preceding one); otherwise the same test runs here. The two periods
 * never overlap, so they're different people and the test is valid.
 */
export function periodChange(before: FunnelItem, after: FunnelItem): Change {
  if (after.change && after.change.vs_period === before.period) return { diff: after.change.diff, is_significant: after.change.is_significant };
  const t = twoProportionTest(before.value.percent, before.precision.n_eff, after.value.percent, after.precision.n_eff);
  return { diff: t.diff, is_significant: t.significant };
}

/** Sampling spread of one value (its standard error). */
const spread = (p: FunnelItem) => Math.sqrt((p.value.percent * (1 - p.value.percent)) / Math.max(p.precision.n_eff, 1));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Competitor Average: the mean of the competitors shown, in each period (two or more competitors).
 * Is its change real? The same people rate every brand, so the brands' values move together by an
 * amount we don't know. The spread of an average of values that move together is at most the average
 * of their spreads (reached when they move in lockstep), so the change is tested against that worst
 * case: when it's called real, it's real however much the brands overlap. Cautious, never overstated.
 */
export function competitorAverage(rows: { id: string; before: FunnelItem; after: FunnelItem }[], accountId: string = ACCOUNT_BRAND): Pair | null {
  const rivals = rows.filter((r) => r.id !== accountId);
  if (rivals.length < 2) return null;
  const before = mean(rivals.map((r) => r.before.value.percent));
  const after = mean(rivals.map((r) => r.after.value.percent));
  const se = Math.hypot(mean(rivals.map((r) => spread(r.before))), mean(rivals.map((r) => spread(r.after))));
  const z = se > 0 ? (after - before) / se : 0;
  const pValue = 2 * (1 - normalCdf(Math.abs(z)));
  return {
    id: AVERAGE_ID, name: "Competitor Average", average: true,
    // An average of brands, not a sample of people: no likely range for it.
    before: { percent: before }, after: { percent: after },
    change: { diff: after - before, is_significant: pValue < 0.05 },
  };
}

const valueOf = (i: FunnelItem): Value => ({
  percent: i.value.percent,
  ...(isWeak(i.sample) ? { range: { ci: i.precision.ci, people: i.sample.size } } : {}),
});

/**
 * The cards in order: Competitor Average first, then each brand in the Brands filter, A to Z
 * (as in Tracksuit, your brand keeps its alphabetical place).
 */
export function comparisonCards(before: FunnelItem[], after: FunnelItem[], brands: readonly string[], accountId: string = ACCOUNT_BRAND): Pair[] {
  const rows = BRANDS.filter((b) => brands.includes(b.id)).map((b) => ({
    id: b.id as string, name: b.name as string, before: before.find((i) => i.brand_id === b.id), after: after.find((i) => i.brand_id === b.id),
  }));
  const both = rows.filter((r): r is typeof r & { before: FunnelItem; after: FunnelItem } => !!r.before && !!r.after);
  const average = competitorAverage(both, accountId);
  const cards: Pair[] = rows
    .map((r) => ({
      id: r.id, name: r.name, average: false,
      before: r.before ? valueOf(r.before) : null,
      after: r.after ? valueOf(r.after) : null,
      change: r.before && r.after ? periodChange(r.before, r.after) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  return average ? [average, ...cards] : cards;
}

/**
 * The badge's number: the difference between the two whole percentages on the bars, so "80%" and
 * "82%" read as up 2, never up 1. Rounding keeps the order, so its sign always matches the change.
 */
export const shownPoints = (before: number, after: number) => Math.round(after * 100) - Math.round(before * 100);

// ---------- page ----------

const BAR_H = 132; // px, the taller bar of a pair
const LABEL_MIN = 26; // px: a bar shorter than this shows its number above it
const EARLIER = "#cfc6ee";
const LATER = "#5e4a9c";

// Kept while you move around the app; back to Tracksuit's default on refresh (like Conversion's Display).
let remembered: { months: Months; vs: Vs } = { months: 6, vs: "preceding" };

/** The period lengths that can be picked now, and how the reliability meter's longer-period fix reads here. */
const METER_PERIODS: PagePeriods = { months: PERIODS.filter((m) => canPick(m)), title: (m) => `Compare the last ${m} months` };

// The page's period is its own "Last N months", not the dashboard's Date range (the filter row has no
// period). Its route keeps the "range" kind, since each bar is one figure over a run of months: so an
// Ask AI link to it carries its period as a date range (the last N months), which it opens with.
export function Comparison() {
  const { state } = useView();
  const [metric, setMetric] = useState<Metric>("PROMPTED_AWARENESS");
  const opened = useHashParam(OPEN_PARAM);
  const [months, setMonths] = useState<Months>(() => {
    const r = state.range;
    const linked = PERIODS.find((m) => r.to === LATEST_WAVE && m === rangeMonths(r));
    return opened && linked && unavailable(linked, "preceding") === null ? linked : remembered.months;
  });
  const [vs, setVs] = useState<Vs>(() => (opened ? "preceding" : remembered.vs));
  useEffect(() => {
    remembered = { months, vs };
  }, [months, vs]);
  // Links from Ask AI: #/funnel/comparison?metric=CONSIDERATION&brand=byd
  const metricParam = useHashParam("metric");
  const brandParam = useHashParam("brand");
  useEffect(() => {
    if (metricParam && (METRICS as readonly string[]).includes(metricParam)) setMetric(metricParam as Metric);
  }, [metricParam]);

  const pickMonths = useCallback((m: Months) => {
    const next = comparisonFor(m, vs);
    if (!next) return;
    setMonths(m);
    setVs(next);
  }, [vs]);

  const later = laterSpan(months);
  const earlier = earlierSpan(months, vs);
  const ok = unavailable(months, vs) === null;
  const filters = toFilterStrings(state.filters);
  const data = useAsync(async () => {
    if (!ok) return null;
    const at = (end: number) =>
      api.funnel(state.viewId, {
        start_period: WAVES[end], end_period: WAVES[end], smoothing: `${months}mo`, filters, metrics: [metric], minimum_indicator: "INSUFFICIENT",
      });
    const [before, after] = await Promise.all([at(earlier.end), at(later.end)]);
    return { before, after };
  }, [state.viewId, months, vs, JSON.stringify(state.filters), metric]);
  const cards = data.data ? comparisonCards(data.data.before, data.data.after, state.brands) : [];

  const explain = (p: Pair) => {
    if (!p.change || !p.before || !p.after || p.average) return;
    // The question names the change the badge shows (e.g. 93% → 83% is "fall 10 points"); the diagnosis has the exact values.
    // `ranges`: both figures are runs of months, so the question names both periods.
    const diff = shownPoints(p.before.percent, p.after.percent) / 100;
    const { question, call } = whyAsk({
      brand_id: p.id as BrandId, metric, diff, fromWave: earlier.end, endWave: later.end, smoothing: months, filters, ranges: true,
    });
    askAi(question, call);
  };

  const f = filters.map((s) => s.split(":")[1]);
  const filteredBy = [f.length ? f.join(", ") : "All demographics", CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name];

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
            <PeriodMeter metric={metric} months={months} onMonths={pickMonths} />
          </div>
        }
      />

      <section className="rounded-3xl bg-lavender-100 p-4 sm:p-6">
        <h2 className="mb-4 flex flex-wrap items-baseline gap-x-1.5 text-lg">
          Comparing {METRIC_LABEL[metric]} from
          <TitleDropdown value={periodLabel(months)} width="w-64">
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
          <TitleDropdown value={VS_LABEL[vs]} width="w-64">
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
          <p className="mb-6 border-b border-[#ece7f3] pb-3 text-[11px] text-ink-soft">Filtered by: {filteredBy.join("  |  ")}</p>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_190px]">
            <div className={`grid grid-cols-2 gap-x-4 gap-y-9 transition-opacity sm:grid-cols-3 sm:gap-x-6 ${data.loading ? "opacity-60" : ""}`} aria-busy={data.loading}>
              {cards.length
                ? cards.map((p) => (
                    <PairCard key={p.id} pair={p} earlier={spanLabel(earlier)} later={spanLabel(later)} onExplain={() => explain(p)} linked={p.id === brandParam} />
                  ))
                : Array.from({ length: 6 }, (_, i) => <div key={i} className="mx-auto h-[156px] w-full max-w-56 animate-pulse rounded-xl bg-lavender-50" />)}
            </div>
            <ul className="order-first flex flex-wrap gap-x-6 gap-y-3 lg:order-none lg:block lg:space-y-5 lg:pt-2">
              <LegendItem color={EARLIER} span={earlier} label={VS_LABEL[vs]} />
              <LegendItem color={LATER} span={later} label={periodLabel(months)} />
            </ul>
          </div>
          <p className="mt-8 text-[11px] leading-snug text-ink-soft">
            Filled arrows are real changes, not survey noise: click one to ask AI why. Each pair of bars has its own scale, so compare brands by their numbers.
            {cards.some((p) => p.before?.range || p.after?.range) && " Bars with a line through the top are based on under 200 people: hover for the likely range."}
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
          <p>A filled arrow is a real change, not survey noise: click it to ask AI why.</p>
          <p className="text-ink-soft">The survey started in {monthLabel(0)}, so comparisons that need earlier months aren't available yet.</p>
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

function PairCard({ pair, earlier, later, onExplain, linked }: { pair: Pair; earlier: string; later: string; onExplain: () => void; linked: boolean }) {
  // The pair's scale: its taller bar, or the top of a likely range drawn above it.
  const values = [pair.before, pair.after].filter((v): v is Value => !!v);
  const top = Math.max(1e-4, ...values.map((v) => Math.max(v.percent, v.range?.ci[1] ?? 0)));
  return (
    <figure className={`min-w-0 rounded-2xl ${linked ? "bg-lavender-50 p-2 ring-1 ring-lavender-300 -m-2" : ""}`}>
      <div className="relative mx-auto flex max-w-56 items-end gap-1" style={{ height: BAR_H }}>
        <Column value={pair.before} top={top} color={EARLIER} side="left" title={`${pair.name} · ${earlier}`} />
        <Column value={pair.after} top={top} color={LATER} side="right" title={`${pair.name} · ${later}`} />
        {pair.change && pair.before && pair.after && (
          <Badge
            points={shownPoints(pair.before.percent, pair.after.percent)} significant={pair.change.is_significant}
            onExplain={pair.average ? undefined : onExplain} name={pair.name}
          />
        )}
      </div>
      <figcaption className="mt-2 truncate text-center text-sm" title={pair.name}>{pair.name}</figcaption>
    </figure>
  );
}

/** One period's bar: as tall as its value on the pair's scale, its number inside at the bottom. */
function Column({ value, top, color, side, title }: { value: Value | null; top: number; color: string; side: "left" | "right"; title: string }) {
  const h = value ? (value.percent / top) * BAR_H : 0;
  const dark = color === LATER;
  const inside = h >= LABEL_MIN;
  // Numbers sit a little toward the outer edge, clear of the change badge in the middle.
  const x = side === "left" ? "42%" : "58%";
  const bar = (
    <>
      {value && value.percent > 0 && <div className="absolute inset-x-0 bottom-0 rounded-lg" style={{ height: Math.max(2, h), background: color }} />}
      {value?.range && <VRange value={value.percent} ci={value.range.ci} top={top} dark={dark} />}
      <span
        className={`absolute -translate-x-1/2 text-xs tabular-nums ${inside ? (dark ? "text-white/85" : "text-ink-soft") : "text-ink-soft"}`}
        style={{ left: x, bottom: inside ? 8 : h + 4 }}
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
 * A weak value's likely range, drawn up the middle of its bar as on the other charts' bars: a line
 * from the low end to the high end with caps, light over the bar and faint ink above it, and a small
 * ring on the bar's top, which is the value.
 */
function VRange({ value, ci, top, dark }: { value: number; ci: [number, number]; top: number; dark: boolean }) {
  const y = (v: number) => (Math.min(1, Math.max(0, v)) / top) * BAR_H;
  const lo = y(Math.min(ci[0], value));
  const at = y(value);
  const hi = Math.max(y(Math.max(ci[1], value)), at + 7); // keep the top cap clear of the ring
  const over = dark ? "rgba(255,255,255,0.8)" : "rgba(59,47,92,0.4)";
  const above = "rgba(59,47,92,0.35)";
  return (
    <span className="pointer-events-none absolute inset-0 z-[2]" aria-hidden>
      {at > lo && <span className="absolute left-1/2 w-px -translate-x-1/2" style={{ bottom: lo, height: at - lo, background: over }} />}
      <span className="absolute left-1/2 w-px -translate-x-1/2" style={{ bottom: at, height: hi - at, background: above }} />
      {at > lo && <span className="absolute left-1/2 h-px w-2.5 -translate-x-1/2" style={{ bottom: lo, background: over }} />}
      <span className="absolute left-1/2 h-px w-2.5 -translate-x-1/2" style={{ bottom: hi, background: above }} />
      <span className="absolute left-1/2 size-2 -translate-x-1/2 translate-y-1/2 rounded-full bg-white" style={{ bottom: at, boxShadow: `0 0 0 1.5px ${dark ? LATER : "#8f7fd0"}` }} />
    </span>
  );
}

/** The change badge between the bars: filled circle = a real change (click for Why?), plain arrow = could be noise, "–" = none. */
function Badge({ points, significant, onExplain, name }: { points: number; significant: boolean; onExplain?: () => void; name: string }) {
  const n = Math.abs(points);
  const down = points < 0;
  const base = "absolute bottom-1.5 left-1/2 z-10 flex h-5 -translate-x-1/2 items-center gap-1 rounded-full bg-white/95 px-1.5 text-[11px] font-semibold tabular-nums text-ink shadow-[0_1px_3px_rgba(59,47,92,0.15)]";
  if (n === 0) return <span className={`${base} px-2.5`} title="No change">–</span>;
  if (!significant) {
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
