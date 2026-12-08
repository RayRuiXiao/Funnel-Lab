// Funnel → Timeline, laid out like Tracksuit's: "Show trends for: <metric>" above the filters,
// an "<Metric> over time" card, value pills at the start and end of each highlighted line with a
// change badge (filled = statistically significant), and a legend you click to highlight brands.
// Like Tracksuit's, the badge is the change across the chart: the first month to the last. Hovering a
// month or a milestone makes that month the start, for every highlighted brand.
// The filter row's "Rolling period" is the span the chart shows (12 months by default); the rolling
// average behind each point is chosen in the underlined note under the axis. The survey starts in
// Dec 2025, so the first points of a span that starts there average only the months there are: they
// are drawn dashed, with their (wider) likely ranges as usual, and the note says so.
// Campaigns show like Tracksuit's milestones: a dashed line through the chart with a marker on top,
// solid for logged, kept or hand-added ones, hollow for web finds waiting for review.
import { useEffect, useMemo, useState } from "react";
import { BRANDS, CATEGORY_VIEW, METRICS, METRIC_LABEL, WAVES, axisLabel, monthLabel, rangeLabel, type BrandId, type Metric } from "../../../lib/domain.ts";
import { api, labs, pct, type FunnelItem } from "../api.ts";
import { AddMilestone } from "../components/AddMilestone.tsx";
import { FindCampaigns, MarkCard, type ActiveMark, type Mark } from "../components/CampaignFinder.tsx";
import { FilterBar } from "../components/FilterBar.tsx";
import { MenuItem, MenuLabel, TitleDropdown } from "../components/Menu.tsx";
import { RollingAverageDropdown } from "../components/PeriodMenus.tsx";
import { ReliabilityMeter } from "../components/ReliabilityMeter.tsx";
import { twoProportionTest } from "../../../lib/stats.ts";
import { monthsBehind, toFilterStrings, trendWaves, useHashParam, useView, whyAsk } from "../state.ts";
import { askAi, useAsync } from "../useAsync.ts";

const W = 820;
const H = 380;
const PAD = { l: 92, r: 128, t: 34, b: 24 };
const PILL_H = 20;
const colorOf = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";

/** Spreads labels that would overlap (same y) so each stays readable, keeping their order. */
function spread(ys: { id: string; y: number }[], gap = PILL_H + 4) {
  const sorted = [...ys].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) sorted[i].y = Math.max(sorted[i].y, sorted[i - 1].y + gap);
  return new Map(sorted.map((s) => [s.id, s.y]));
}

/** A change from one month to the chart's last month. */
export interface Change { diff: number; is_significant: boolean }

/**
 * The change between two points. Rolling windows less than `smoothing` months apart share
 * respondents, so a test between them would be invalid: those are never called significant.
 */
export function changeBetween(a: FunnelItem, b: FunnelItem, monthsApart: number, smoothing: number): Change {
  const t = twoProportionTest(a.value.percent, a.precision.n_eff, b.value.percent, b.precision.n_eff);
  return { diff: t.diff, is_significant: t.significant && monthsApart >= smoothing };
}

function ChangeBadge({ x, y, change, onExplain }: { x: number; y: number; change: Change; onExplain?: () => void }) {
  const n = Math.round(Math.abs(change.diff) * 100);
  const sig = change.is_significant;
  const fill = !sig ? "white" : change.diff < 0 ? "#c8473d" : "#3f8f5b";
  return (
    <g
      transform={`translate(${x},${y})`}
      onClick={sig ? onExplain : undefined}
      className={sig && onExplain ? "cursor-pointer" : undefined}
      role={sig && onExplain ? "button" : undefined}
      aria-label={sig && onExplain ? "Ask AI why this changed" : undefined}
    >
      {sig && onExplain && <title>Statistically significant. Click to ask AI why.</title>}
      <rect x={0} y={-PILL_H / 2} width={44} height={PILL_H} rx={PILL_H / 2} fill="white" stroke={sig ? fill : "#cfc7de"} strokeDasharray={sig ? undefined : "3 2"} />
      <circle cx={10} cy={0} r={6.5} fill={sig ? fill : "white"} stroke={sig ? fill : "#6b6185"} strokeWidth={sig ? 0 : 1} />
      <path d={change.diff < 0 ? "M10,-3 L10,3 M7.5,0.5 L10,3 L12.5,0.5" : "M10,3 L10,-3 M7.5,-0.5 L10,-3 L12.5,-0.5"} stroke={sig ? "white" : "#6b6185"} strokeWidth={1.4} fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <text x={30} y={3.5} textAnchor="middle" className="fill-ink text-[10px] font-semibold">{n}%</text>
    </g>
  );
}

function LineChart({ items, waves, selected, rolling, onExplain, marks = [], onMark, focus, changes, onCompareFrom, pinned, onPin }: {
  /** `rolling`: months in each point's rolling average. Points near the survey's start have fewer, and are drawn dashed. */
  items: FunnelItem[]; waves: number[]; selected: string[]; rolling: number; onExplain: (i: FunnelItem, c: Change) => void;
  marks?: Mark[]; onMark?: (m: ActiveMark | null) => void;
  /** Each brand's change from the compare-from month to the last month (drawn as the end badges). */
  changes: Map<string, Change>;
  /** The month being hovered (a month column or a milestone), or null: the badges compare from it. */
  onCompareFrom: (wave: number | null) => void;
  /** A clicked month that keeps the comparison while the cursor moves away (to click a "Why?"). */
  pinned: number | null;
  onPin: (wave: number | null) => void;
  /** The one highlighted brand whose likely range is shaded. */
  focus?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const byBrand = useMemo(() => {
    const m = new Map<string, FunnelItem[]>();
    for (const i of items) m.set(i.brand_id, [...(m.get(i.brand_id) ?? []), i]);
    return m;
  }, [items]);
  const x = (w: number) => PAD.l + ((w - waves[0]) / Math.max(1, waves.at(-1)! - waves[0])) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v) * (H - PAD.t - PAD.b);
  const ticks = Array.from({ length: 11 }, (_, i) => i / 10);
  const first = waves[0];
  const last = waves.at(-1)!;
  const sel = selected.filter((id) => byBrand.has(id));
  const pointAt = (id: string, w: number) => byBrand.get(id)?.find((p) => WAVES.indexOf(p.period) === w);
  const startY = spread(sel.map((id) => ({ id, y: y(pointAt(id, first)?.value.percent ?? 0) })));
  const endY = spread(sel.map((id) => ({ id, y: y(pointAt(id, last)?.value.percent ?? 0) })));

  // One shaded band, for the focus brand only, when any of its points rest on under 200 people.
  const focusPts = focus && sel.includes(focus) ? byBrand.get(focus) ?? [] : [];
  const band = focusPts.some(isWeak)
    ? [
        ...focusPts.map((p, i) => `${i ? "L" : "M"}${x(WAVES.indexOf(p.period))},${y(p.precision.ci[1])}`),
        ...[...focusPts].reverse().map((p) => `L${x(WAVES.indexOf(p.period))},${y(p.precision.ci[0])}`),
        "Z",
      ].join(" ")
    : null;

  const hovered = hover === null ? [] : sel.map((id) => pointAt(id, hover)).filter((p): p is FunnelItem => !!p).sort((a, b) => b.value.percent - a.value.percent);

  return (
    <div className="relative" onMouseLeave={() => { setHover(null); onCompareFrom(null); }}>
    {/* The clicked (pinned) month's card closes, so the Why? buttons are easy to reach. */}
    {hover !== null && hover !== pinned && hovered.length > 0 && <RangeTooltip points={hovered} wave={hover} rolling={rolling} left={(x(hover) / W) * 100} />}
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Metric over time by brand">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l - 28} x2={PAD.l - 24} y1={y(t)} y2={y(t)} stroke="#3b2f5c" />
          <text x={PAD.l - 32} y={y(t) + 3} textAnchor="end" className="fill-ink-soft text-[10px]">{Math.round(t * 100)}%</text>
        </g>
      ))}
      <line x1={PAD.l - 24} x2={PAD.l - 24} y1={y(1)} y2={y(0)} stroke="#3b2f5c" />
      <line x1={PAD.l - 24} x2={W - PAD.r + 8} y1={y(0)} y2={y(0)} stroke="#3b2f5c" />
      {waves.map((w) => (
        <g
          key={w}
          className="cursor-pointer"
          onMouseEnter={() => { setHover(w); onCompareFrom(w); }}
          // Click: keep comparing from this month; click it again to let go. The last month can't be a start.
          onClick={() => onPin(pinned === w || w === last ? null : w)}
        >
          <rect x={x(w) - 22} y={PAD.t} width={44} height={H - PAD.t - PAD.b} fill="transparent" />
          <line x1={x(w)} x2={x(w)} y1={y(0)} y2={y(0) + 4} stroke="#3b2f5c" />
          <text x={x(w)} y={y(0) + 16} textAnchor="middle" className={w === pinned ? "fill-lavender-700 text-[10px] font-semibold" : "fill-ink-soft text-[10px]"}>{axisLabel(w)}</text>
        </g>
      ))}
      {pinned !== null && waves.includes(pinned) && <line x1={x(pinned)} x2={x(pinned)} y1={PAD.t} y2={y(0)} stroke="#8f7fd0" strokeWidth={1.5} />}
      {hover !== null && hover !== pinned && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={y(0)} stroke="#b9aae6" strokeDasharray="3 3" />}

      {/* Background brands (thin, faded more while a band is shown), then the band, then highlighted brands on top. */}
      {[...byBrand].filter(([b]) => !sel.includes(b)).map(([brand, pts]) => (
        <BrandLine key={brand} pts={pts} x={x} y={y} rolling={rolling} stroke={colorOf(brand)} strokeWidth={1.6} opacity={band ? 0.35 : 0.55} />
      ))}
      {band && focus && (
        <path d={band} fill={colorOf(focus)} fillOpacity={0.16} stroke={colorOf(focus)} strokeOpacity={0.35} strokeWidth={1} aria-label="Likely range" />
      )}
      {sel.map((brand) => {
        const pts = byBrand.get(brand)!;
        const color = colorOf(brand);
        return (
          <g key={brand}>
            <BrandLine pts={pts} x={x} y={y} rolling={rolling} stroke={color} strokeWidth={2.6} />
            {pts.map((p) => {
              const cx = x(WAVES.indexOf(p.period));
              const cy = y(p.value.percent);
              // Hollow dot: under 200 people behind this point.
              return isWeak(p)
                ? <circle key={p.period} cx={cx} cy={cy} r="3.6" fill="#fbf9f5" stroke={color} strokeWidth={1.8} />
                : <circle key={p.period} cx={cx} cy={cy} r="3.5" fill={color} />;
            })}
          </g>
        );
      })}
      {hover !== null && [...byBrand].map(([brand, pts]) => pts.filter((p) => WAVES.indexOf(p.period) === hover).map((p) => (
        <circle key={brand} cx={x(hover)} cy={y(p.value.percent)} r="4" fill="white" stroke={colorOf(brand)} strokeWidth="2" opacity={sel.includes(brand) ? 1 : 0.55} />
      )))}

      {/* Campaigns for highlighted brands: a dashed line through the month, markers on top. */}
      {waves.map((w) => {
        const here = marks.filter((m) => m.wave === w && sel.includes(m.brand_id));
        if (!here.length) return null;
        const cx = x(w);
        return (
          <g key={`m${w}`}>
            <line x1={cx} x2={cx} y1={PAD.t - 8} y2={y(0)} stroke="#b9aae6" strokeDasharray="4 4" />
            {here.map((m, i) => {
              const mx = cx + (i - (here.length - 1) / 2) * 13;
              const my = PAD.t - 16;
              const color = colorOf(m.brand_id);
              const at = { mark: m, left: (mx / W) * 100, top: (my / H) * 100 };
              return (
                <g
                  key={m.key}
                  className="cursor-pointer"
                  onMouseEnter={() => { onMark?.({ ...at, pinned: false }); onCompareFrom(m.wave); }}
                  onMouseLeave={() => { onMark?.(null); onCompareFrom(null); }}
                  onClick={() => { onMark?.({ ...at, pinned: true }); onPin(m.wave === last ? null : m.wave); }}
                  role="button"
                  aria-label={`${m.brand_name}: ${m.label}`}
                >
                  <circle cx={mx} cy={my} r={9} fill="transparent" />
                  <circle
                    cx={mx} cy={my} r={5.5}
                    fill={m.status === "pending" ? "#fbf9f5" : color}
                    stroke={m.status === "pending" ? color : "#fbf9f5"}
                    strokeWidth={m.status === "pending" ? 1.6 : 1.5}
                    strokeDasharray={m.status === "pending" ? "2.5 2" : undefined}
                  />
                </g>
              );
            })}
          </g>
        );
      })}

      {/* Start and end pills for highlighted brands, with the change badge at the end. */}
      {sel.map((id) => {
        const a = pointAt(id, first);
        const b = pointAt(id, last);
        const color = colorOf(id);
        return (
          <g key={id}>
            {a && (
              <g transform={`translate(${x(first) - 14},${startY.get(id)})`}>
                <rect x={-34} y={-PILL_H / 2} width={34} height={PILL_H} rx={PILL_H / 2} fill={color} />
                <text x={-17} y={3.5} textAnchor="middle" className="fill-white text-[10px] font-semibold">{pct(a.value.percent)}</text>
              </g>
            )}
            {b && (
              <g transform={`translate(${x(last) + 10},${endY.get(id)})`}>
                <rect x={0} y={-PILL_H / 2} width={34} height={PILL_H} rx={PILL_H / 2} fill={color} />
                <text x={17} y={3.5} textAnchor="middle" className="fill-white text-[10px] font-semibold">{pct(b.value.percent)}</text>
                {changes.get(id) && <ChangeBadge x={38} y={0} change={changes.get(id)!} onExplain={() => onExplain(b, changes.get(id)!)} />}
              </g>
            )}
          </g>
        );
      })}
    </svg>
    </div>
  );
}

const linePath = (pts: FunnelItem[], x: (w: number) => number, y: (v: number) => number) =>
  pts.map((p, i) => `${i ? "L" : "M"}${x(WAVES.indexOf(p.period))},${y(p.value.percent)}`).join(" ");

/**
 * A brand's points split where they start to average the full rolling window: the ones before (the
 * survey's first months, with fewer months of data) are drawn dashed, joined to the first full point.
 */
export function splitPartial<T extends { period: string }>(pts: T[], rolling: number): { partial: T[]; full: T[] } {
  const i = pts.findIndex((p) => monthsBehind(WAVES.indexOf(p.period), rolling) >= rolling);
  if (i < 0) return { partial: pts, full: [] };
  return { partial: i === 0 ? [] : pts.slice(0, i + 1), full: pts.slice(i) };
}

function BrandLine({ pts, x, y, rolling, stroke, strokeWidth, opacity }: {
  pts: FunnelItem[]; x: (w: number) => number; y: (v: number) => number; rolling: number; stroke: string; strokeWidth: number; opacity?: number;
}) {
  const { partial, full } = splitPartial(pts, rolling);
  return (
    <g opacity={opacity}>
      {full.length > 0 && <path d={linePath(full, x, y)} fill="none" stroke={stroke} strokeWidth={strokeWidth} />}
      {partial.length > 0 && <path d={linePath(partial, x, y)} fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeDasharray="5 4" />}
    </g>
  );
}

/** The note under the axis for points with fewer months of data than the rolling average, or null. */
export function partialNote(waves: number[], rolling: number): string | null {
  const short = waves.filter((w) => monthsBehind(w, rolling) < rolling);
  if (!short.length) return null;
  const names =
    short.length === 1 ? axisLabel(short[0]) : short.length === 2 ? `${axisLabel(short[0])} and ${axisLabel(short[1])}` : `${axisLabel(short[0])} to ${axisLabel(short.at(-1)!)}`;
  const months = short.map((w) => monthsBehind(w, rolling));
  const how = short.length <= 2 ? `only ${months.join(" and ")} month${months.at(-1) === 1 ? "" : "s"} of data` : `under ${rolling} months of data`;
  return `Dashed: ${names} ${short.length === 1 ? "has" : "have"} ${how}, as the survey starts in ${monthLabel(0)}.`;
}

/**
 * The note when every two points on the chart share months (e.g. 12-month averages over one year of data),
 * so no change can be marked real, or null. (A badge needs its two windows not to overlap.)
 */
export function overlapNote(waves: number[], rolling: number): string | null {
  if (waves.length < 2 || waves.at(-1)! - waves[0] >= rolling) return null;
  return "Every two points here share months, so no change can show as real. Pick a shorter average to compare.";
}

/** Fewer than 200 people behind the point (Directional or Insufficient), so its range is wide. */
const isWeak = (p: FunnelItem) => p.sample.indicator !== "RELIABLE";

/** Hover card for one month: value and 95% range per highlighted brand. Hollow dot = under 200 people. */
function RangeTooltip({ points, wave, rolling, left }: { points: FunnelItem[]; wave: number; rolling: number; left: number }) {
  const behind = monthsBehind(wave, rolling);
  const flip = left > 55; // keep the card inside the chart on the right-hand side
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute top-2 z-20 rounded-xl bg-white px-3 py-2.5 text-xs shadow-[0_8px_24px_rgba(59,47,92,0.12)] ring-1 ring-[#e4dfec]"
      style={flip ? { right: `${100 - left + 2}%` } : { left: `${left + 2}%` }}
    >
      <table className="tabular-nums">
        <thead>
          <tr className="text-[10px] text-ink-soft">
            <th className="pb-1.5 pr-4 text-left text-xs font-semibold text-ink">
              {monthLabel(wave)}
              {behind < rolling && <span className="block text-[10px] font-normal text-ink-soft">Only {behind} month{behind === 1 ? "" : "s"} of data</span>}
            </th>
            <th />
            <th className="pb-1.5 pl-3 text-right font-normal">Likely range</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => {
            const [lo, hi] = p.precision.ci;
            const c = colorOf(p.brand_id);
            return (
              <tr key={p.brand_id}>
                <td className="py-0.5 pr-4">
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <span className="size-2.5 shrink-0 rounded-full" style={isWeak(p) ? { border: `2px solid ${c}` } : { background: c }} />
                    {p.brand_name}
                  </span>
                </td>
                <td className="py-0.5 text-right font-semibold">{pct(p.value.percent)}</td>
                <td className="py-0.5 pl-3 text-right text-ink-soft">{Math.round(lo * 100)}–{pct(hi)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Timeline() {
  const { state } = useView();
  const [metric, setMetric] = useState<Metric>("PROMPTED_AWARENESS");
  const [picked, setPicked] = useState<string[]>([CATEGORY_VIEW.account_brand_id]);
  // Links from Ask AI: #/funnel/timeline?metric=CONSIDERATION&brand=byd
  const metricParam = useHashParam("metric");
  const brandParam = useHashParam("brand");
  useEffect(() => {
    if (metricParam && (METRICS as readonly string[]).includes(metricParam)) setMetric(metricParam as Metric);
  }, [metricParam]);
  useEffect(() => {
    if (brandParam && BRANDS.some((b) => b.id === brandParam)) setPicked((p) => (p.includes(brandParam) ? p : [...p, brandParam]));
  }, [brandParam]);
  // The span the chart shows (the "Rolling period") and the rolling average behind each point.
  const waves = trendWaves(state.trend);
  const firstWave = waves[0];
  const endWave = state.trend.to;
  const rolling = state.trend.rolling;
  const series = useAsync(
    () =>
      api.funnel(state.viewId, {
        start_period: WAVES[firstWave], end_period: WAVES[endWave], smoothing: `${rolling}mo`,
        filters: toFilterStrings(state.filters), brand_ids: state.brands, metrics: [metric], minimum_indicator: "INSUFFICIENT",
      }),
    [state.viewId, firstWave, endWave, rolling, JSON.stringify(state.filters), state.brands.join(), metric],
  );
  // Market events, kept campaigns and milestones added by hand; `rev` reloads them after a keep, a
  // removal or a milestone change. Web finds nobody has kept stay off the chart (they're in Find campaigns).
  const [rev, setRev] = useState(0);
  const events = useAsync(() => labs.events(state.viewId), [state.viewId, rev]);
  const marks: Mark[] = (events.data ?? []).map((e) => ({
    key: `e${e.id}`, id: e.id, wave: WAVES.indexOf(e.period), brand_id: e.brand_id, brand_name: e.brand_name, kind: e.kind, label: e.label,
    status: e.source, url: e.url, sources: e.sources, retailer: e.retailer, detail: e.detail, dates: e.dates,
  }));
  // Hovering a marker shows its card; clicking pins it (needed to click Remove or Delete).
  const [active, setActive] = useState<ActiveMark | null>(null);
  const onMark = (m: ActiveMark | null) => setActive((cur) => (cur?.pinned && (!m || !m.pinned) ? cur : m));
  useEffect(() => {
    if (!active?.pinned) return;
    const close = (e: Event) => (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element).closest?.("[role=button],[role=dialog]")) && setActive(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [active?.pinned]);
  const latest = (series.data ?? []).filter((i) => i.period === WAVES[endWave]).sort((a, b) => b.value.percent - a.value.percent);
  // The end badges and the legend's "Why?" compare the chart's first month with its last; a hovered month
  // replaces the first while hovered, and a clicked (pinned) month keeps it until clicked again or Esc.
  const [compareFrom, setCompareFrom] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const usable = (w: number | null): w is number => w !== null && w >= firstWave && w < endWave;
  const fromWave = usable(pinned) ? pinned : usable(compareFrom) ? compareFrom : firstWave;
  useEffect(() => {
    if (pinned === null) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPinned(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pinned]);
  const changes = useMemo(() => {
    const m = new Map<string, Change>();
    const at = (id: string, w: number) => series.data?.find((p) => p.brand_id === id && p.period === WAVES[w]);
    for (const b of BRANDS) {
      const a = at(b.id, fromWave);
      const z = at(b.id, endWave);
      if (a && z && fromWave < endWave) m.set(b.id, changeBetween(a, z, endWave - fromWave, rolling));
    }
    return m;
  }, [series.data, fromWave, endWave, rolling]);
  const explain = (i: FunnelItem, c: Change) => {
    const { question, call } = whyAsk({
      brand_id: i.brand_id as BrandId, metric, diff: c.diff, fromWave, endWave, smoothing: rolling, filters: toFilterStrings(state.filters),
    });
    askAi(question, call);
  };
  const [hoverBrand, setHoverBrand] = useState<string | null>(null);
  const focus = hoverBrand && picked.includes(hoverBrand) ? hoverBrand : picked.find((id) => (series.data ?? []).some((p) => p.brand_id === id));
  const bandShown = !!focus && (series.data ?? []).some((p) => p.brand_id === focus && isWeak(p));
  // After a search or a new milestone: highlight that brand (markers show for highlighted brands) and reload.
  const showMarks = (id: string) => { setPicked((p) => (p.includes(id) ? p : [...p, id])); setRev((r) => r + 1); };
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const f = toFilterStrings(state.filters).map((s) => s.split(":")[1]);
  const partial = partialNote(waves, rolling);
  const overlap = overlapNote(waves, rolling);
  const filteredBy = [rangeLabel(firstWave, endWave), f.length ? f.join(", ") : "All demographics", CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name];

  return (
    <div className="space-y-5">
      <h1 className="flex flex-wrap items-baseline gap-x-2 text-2xl font-medium">
        Show trends for:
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
      <FilterBar right={<ReliabilityMeter metric={metric} />} />

      <section className="rounded-3xl bg-lavender-100 p-4 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg">{METRIC_LABEL[metric]} over time</h2>
          <div className="flex flex-wrap items-center gap-2">
            <FindCampaigns viewId={state.viewId} onSearched={showMarks} />
            <AddMilestone viewId={state.viewId} months={waves} onAdded={showMarks} />
          </div>
        </div>
        <div className="rounded-2xl bg-[#fbf9f5] p-4 sm:p-5">
          <p className="mb-3 text-[11px] text-ink-soft">Filtered by: {filteredBy.join("  |  ")}</p>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_230px]">
            <div>
              <div className="relative">
                <LineChart items={series.data ?? []} waves={waves} selected={picked} rolling={rolling} onExplain={explain} marks={marks} onMark={onMark} focus={focus} changes={changes} onCompareFrom={setCompareFrom} pinned={usable(pinned) ? pinned : null} onPin={setPinned} />
                {active && <MarkCard key={active.mark.key} viewId={state.viewId} active={active} onClose={() => setActive(null)} onReviewed={() => { setActive(null); setRev((r) => r + 1); }} />}
              </div>
              {/* Under the axis, as in Tracksuit: the rolling average (a choice), and why the first points are dashed. */}
              <div className="flex flex-col items-center gap-1 text-center text-[11px] leading-snug text-ink-soft" style={{ paddingLeft: `${(PAD.l / W) * 100}%`, paddingRight: `${(PAD.r / W) * 100}%` }}>
                <RollingAverageDropdown />
                {partial && <p>{partial}</p>}
                {overlap && <p>{overlap}</p>}
              </div>
            </div>
            <div>
              <ul className="space-y-1.5">
                {latest.map((i) => {
                  const on = picked.includes(i.brand_id);
                  const ch = changes.get(i.brand_id);
                  const sig = ch?.is_significant;
                  return (
                    <li
                      key={i.brand_id}
                      onMouseEnter={() => setHoverBrand(i.brand_id)}
                      onMouseLeave={() => setHoverBrand(null)}
                      className={`flex items-center rounded-full transition ${on ? "bg-lavender-100" : "bg-white hover:bg-lavender-50"} ${bandShown && i.brand_id === focus ? "ring-1 ring-lavender-300" : ""}`}
                    >
                      <button type="button" onClick={() => toggle(i.brand_id)} aria-pressed={on} className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left text-sm">
                        <span className="size-3 shrink-0 rounded-full" style={{ background: colorOf(i.brand_id) }} />
                        <span className="w-9 shrink-0 text-[13px] font-semibold tabular-nums">{pct(i.value.percent)}</span>
                        <span className="min-w-0 flex-1 truncate">{i.brand_name}</span>
                      </button>
                      {sig && ch && (
                        <button
                          type="button"
                          onClick={() => explain(i, ch)}
                          title="A statistically significant change. Ask AI why."
                          className={`mr-1 shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold ring-1 ring-transparent transition ${
                            ch.diff < 0 ? "text-red-ok hover:bg-red-100 hover:ring-red-ok" : "text-mint-600 hover:bg-mint-100 hover:ring-mint-600"
                          }`}
                        >
                          {ch.diff < 0 ? "▼" : "▲"}{Math.round(Math.abs(ch.diff) * 100)} Why?
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="mt-2 flex items-start gap-2 px-1 text-[11px] leading-snug text-ink-soft">
                <svg viewBox="0 0 12 12" className="mt-0.5 size-3 shrink-0" aria-hidden><circle cx="6" cy="6" r="4.5" fill="#6b6185" /></svg>
                Markers are milestones: click one for details.
              </p>
              {firstWave === endWave ? (
                <p className="mt-3 px-1 text-[11px] leading-snug text-ink-soft">One month shown: pick a longer rolling period to see changes.</p>
              ) : (
                <p className="mt-3 px-1 text-[11px] leading-snug text-ink-soft">
                  Changes compare <b className="font-semibold text-ink">{monthLabel(fromWave)}</b> with <b className="font-semibold text-ink">{monthLabel(endWave)}</b>
                  {usable(pinned) ? (
                    <> · <button type="button" onClick={() => setPinned(null)} className="font-semibold text-lavender-700 underline decoration-dotted hover:text-ink">Unpin</button>. </>
                  ) : (
                    <>. Hover a month to compare from there; click it to keep it. </>
                  )}
                  Filled arrows are real changes: click one to ask why.
                </p>
              )}
              {bandShown && focus && (
                <p className="mt-2 flex items-start gap-2 px-1 text-[11px] leading-snug text-ink-soft">
                  <span className="mt-0.5 h-3 w-4 shrink-0 rounded-sm" style={{ background: colorOf(focus), opacity: 0.25 }} aria-hidden />
                  <span>Shaded: {BRANDS.find((b) => b.id === focus)?.name}'s likely range. Hollow dots: under 200 people. Hover a brand to switch.</span>
                </p>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
