// Funnel → Timeline, laid out like Tracksuit's: "Show trends for: <metric>" above the filters,
// an "<Metric> over time" card, value pills at the start and end of each highlighted line with a
// change badge (filled = statistically significant), and a legend you click to highlight brands.
// "Show trends for: Full funnel" shows one brand instead (chosen in the filter row's Brand), with a
// line per funnel stage; everything else works the same on those lines (see timelineView.ts).
// Like Tracksuit's, the badge is the change across the chart: the first month to the last. Hovering a
// month or a milestone makes that month the start, for every highlighted line.
// The filter row's "Rolling period" is the span the chart shows (12 months by default); the rolling
// average behind each point is chosen in the underlined note under the axis. The survey starts in
// Dec 2025, so the first points of a span that starts there average only the months there are: they
// are drawn dashed, with their (wider) likely ranges as usual, and the note says so.
// Campaigns show like Tracksuit's milestones: a dashed line through the chart with a marker on top,
// solid for logged, kept or hand-added ones, hollow for web finds waiting for review.
import { Rows2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import { ACCOUNT_BRAND, BRANDS, CATEGORY_VIEW, METRICS, METRIC_LABEL, WAVES, axisLabel, brandName, monthLabel, rangeLabel, type BrandId } from "../../../lib/domain.ts";
import { api, labs, pct, type FunnelItem, type SummaryRequest } from "../api.ts";
import { chartPng } from "../chartImage.ts";
import { AddMilestone } from "../components/AddMilestone.tsx";
import { FindCampaigns, MarkCard, type ActiveMark, type Mark } from "../components/CampaignFinder.tsx";
import { FilterBar } from "../components/FilterBar.tsx";
import { FilteredBy } from "../components/FilteredBy.tsx";
import { Dropdown, MenuCheck, MenuDivider, MenuItem, MenuLabel, MenuRadio, PillMenu, TitleDropdown } from "../components/Menu.tsx";
import { RollingAverageDropdown, rollingLabel } from "../components/PeriodMenus.tsx";
import { ReliabilityMeter } from "../components/ReliabilityMeter.tsx";
import { ShareMenu } from "../components/ShareMenu.tsx";
import { SummarizeButton, SummaryPanel, summaryKey, useSummary } from "../components/Summary.tsx";
import { twoProportionTest } from "../../../lib/stats.ts";
import { fileName, shareQuery, shareUrl } from "../share.ts";
import { OPEN_PARAM, monthsBehind, toFilterStrings, trendWaves, useHashNav, useView, whyAsk } from "../state.ts";
import { askAi, useAsync } from "../useAsync.ts";
import { DISPLAY_OPTIONS, RECOMMENDED, encodeDisplay, isRecommended, parseDisplay, rememberDisplay, rememberedDisplay, type DisplayOption } from "./timelineDisplay.ts";
import {
  CHANGE_COLOR, FULL_FUNNEL, FUNNEL_MARK_COLOR, brandColor, chartTitle, isBrand, legendRows, parseTrendLink, seriesQuery, trendCsvRows, trendLines, trendLinkParams,
  type Line, type ShowValue, type TrendView,
} from "./timelineView.ts";

const W = 820;
const H = 380;
const PAD = { l: 92, r: 128, t: 34, b: 24 };
const PILL_H = 20;
/** The y-axis, far enough left of the first month that the start pills sit between them (as in Tracksuit). */
const AXIS_X = PAD.l - 50;

/**
 * Spreads labels that would overlap (same y) so each stays readable, keeping their order. None goes
 * below `max` (the chart's floor): a stack that would is pushed back up from the bottom, so several
 * small values (a brand's usage and preference, say) still show above the axis.
 */
export function spread(ys: { id: string; y: number }[], gap = PILL_H + 4, max = Infinity) {
  const sorted = ys.map((s) => ({ ...s })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) sorted[i].y = Math.max(sorted[i].y, sorted[i - 1].y + gap);
  for (let i = sorted.length - 1; i >= 0; i--) sorted[i].y = Math.min(sorted[i].y, i === sorted.length - 1 ? max : sorted[i + 1].y - gap);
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
  const fill = !sig ? "white" : change.diff < 0 ? CHANGE_COLOR.down : CHANGE_COLOR.up;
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

function LineChart({ lines, waves, selected, rolling, onExplain, marks = [], markColor, onMark, focus, changes, onCompareFrom, pinned, onPin, label, ranked, pills, badges, svgRef }: {
  /** A line per brand (one metric) or per funnel stage (one brand). */
  lines: Line[];
  /** `rolling`: months in each point's rolling average. Points near the survey's start have fewer, and are drawn dashed. */
  waves: number[]; selected: string[]; rolling: number; onExplain: (p: FunnelItem, c: Change) => void;
  /** Milestones to show (the caller picks whose); `markColor` colours each marker. */
  marks?: Mark[]; markColor: (m: Mark) => string; onMark?: (m: ActiveMark | null) => void;
  /** Each line's change from the compare-from month to the last month (drawn as the end badges). */
  changes: Map<string, Change>;
  /** The month being hovered (a month column or a milestone), or null: the badges compare from it. */
  onCompareFrom: (wave: number | null) => void;
  /** A clicked month that keeps the comparison while the cursor moves away (to click a "Why?"). */
  pinned: number | null;
  onPin: (wave: number | null) => void;
  /** The one highlighted line whose likely range is shaded. */
  focus?: string;
  /** What the chart shows, for screen readers. */
  label: string;
  /** Hover card rows ranked by value (brands), else in the lines' order (funnel stages). */
  ranked: boolean;
  /** Display: the start and end value pills, and the change badges at the end. */
  pills: boolean;
  badges: boolean;
  /** The drawn SVG, for Share › Download image. */
  svgRef?: Ref<SVGSVGElement>;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const byId = useMemo(() => new Map(lines.map((l) => [l.id, l])), [lines]);
  const x = (w: number) => PAD.l + ((w - waves[0]) / Math.max(1, waves.at(-1)! - waves[0])) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v) * (H - PAD.t - PAD.b);
  const ticks = Array.from({ length: 11 }, (_, i) => i / 10);
  const first = waves[0];
  const last = waves.at(-1)!;
  const sel = selected.filter((id) => byId.has(id));
  const pointAt = (id: string, w: number) => byId.get(id)?.points.find((p) => WAVES.indexOf(p.period) === w);
  // Pills stay wholly above the axis and its month labels, so several small values (a brand's usage and preference) stay readable.
  const floor = y(0) - PILL_H / 2 - 2;
  const startY = spread(sel.map((id) => ({ id, y: y(pointAt(id, first)?.value.percent ?? 0) })), undefined, floor);
  const endY = spread(sel.map((id) => ({ id, y: y(pointAt(id, last)?.value.percent ?? 0) })), undefined, floor);

  // One shaded band, for the focus line only, when any of its points rest on under 200 people.
  const focusLine = focus && sel.includes(focus) ? byId.get(focus) : undefined;
  const focusPts = focusLine?.points ?? [];
  const band = focusPts.some(isWeak)
    ? [
        ...focusPts.map((p, i) => `${i ? "L" : "M"}${x(WAVES.indexOf(p.period))},${y(p.precision.ci[1])}`),
        ...[...focusPts].reverse().map((p) => `L${x(WAVES.indexOf(p.period))},${y(p.precision.ci[0])}`),
        "Z",
      ].join(" ")
    : null;

  // The hover card lists the highlighted lines ranked by value, or in the lines' own order (funnel stages).
  const hovered = hover === null
    ? []
    : lines.flatMap((line) => {
        const point = sel.includes(line.id) ? pointAt(line.id, hover) : undefined;
        return point ? [{ line, point }] : [];
      }).sort((a, b) => (ranked ? b.point.value.percent - a.point.value.percent : 0));

  return (
    <div className="relative" onMouseLeave={() => { setHover(null); onCompareFrom(null); }}>
    {/* The clicked (pinned) month's card closes, so the Why? buttons are easy to reach. */}
    {hover !== null && hover !== pinned && hovered.length > 0 && <RangeTooltip rows={hovered} wave={hover} rolling={rolling} left={(x(hover) / W) * 100} />}
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={label}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={AXIS_X - 4} x2={AXIS_X} y1={y(t)} y2={y(t)} stroke="#3b2f5c" />
          <text x={AXIS_X - 8} y={y(t) + 3} textAnchor="end" className="fill-ink-soft text-[10px]">{Math.round(t * 100)}%</text>
        </g>
      ))}
      <line x1={AXIS_X} x2={AXIS_X} y1={y(1)} y2={y(0)} stroke="#3b2f5c" />
      <line x1={AXIS_X} x2={W - PAD.r + 8} y1={y(0)} y2={y(0)} stroke="#3b2f5c" />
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

      {/* Background lines (thin, faded more while a band is shown), then the band, then highlighted lines on top. */}
      {lines.filter((l) => !sel.includes(l.id)).map((l) => (
        <BrandLine key={l.id} pts={l.points} x={x} y={y} rolling={rolling} stroke={l.color} strokeWidth={1.6} opacity={band ? 0.35 : 0.55} />
      ))}
      {band && focusLine && (
        <path d={band} fill={focusLine.color} fillOpacity={0.16} stroke={focusLine.color} strokeOpacity={0.35} strokeWidth={1} aria-label="Likely range" />
      )}
      {sel.map((id) => {
        const { points, color } = byId.get(id)!;
        return (
          <g key={id}>
            <BrandLine pts={points} x={x} y={y} rolling={rolling} stroke={color} strokeWidth={2.6} />
            {points.map((p) => {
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
      {hover !== null && lines.map((l) => l.points.filter((p) => WAVES.indexOf(p.period) === hover).map((p) => (
        <circle key={l.id} cx={x(hover)} cy={y(p.value.percent)} r="4" fill="white" stroke={l.color} strokeWidth="2" opacity={sel.includes(l.id) ? 1 : 0.55} />
      )))}

      {/* Milestones: a dashed line through the month, markers on top. */}
      {waves.map((w) => {
        const here = marks.filter((m) => m.wave === w);
        if (!here.length) return null;
        const cx = x(w);
        return (
          <g key={`m${w}`}>
            <line x1={cx} x2={cx} y1={PAD.t - 8} y2={y(0)} stroke="#b9aae6" strokeDasharray="4 4" />
            {here.map((m, i) => {
              const mx = cx + (i - (here.length - 1) / 2) * 13;
              const my = PAD.t - 16;
              const color = markColor(m);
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

      {/* Start and end pills for highlighted lines, with the change badge at the end (each one optional, in Display). */}
      {sel.map((id) => {
        const a = pointAt(id, first);
        const b = pointAt(id, last);
        const { color } = byId.get(id)!;
        const change = badges ? changes.get(id) : undefined;
        return (
          <g key={id}>
            {pills && a && (
              <g transform={`translate(${x(first) - 6},${startY.get(id)})`}>
                <rect x={-34} y={-PILL_H / 2} width={34} height={PILL_H} rx={PILL_H / 2} fill={color} />
                <text x={-17} y={3.5} textAnchor="middle" className="fill-white text-[10px] font-semibold">{pct(a.value.percent)}</text>
              </g>
            )}
            {b && (pills || change) && (
              <g transform={`translate(${x(last) + 10},${endY.get(id)})`}>
                {pills && (
                  <>
                    <rect x={0} y={-PILL_H / 2} width={34} height={PILL_H} rx={PILL_H / 2} fill={color} />
                    <text x={17} y={3.5} textAnchor="middle" className="fill-white text-[10px] font-semibold">{pct(b.value.percent)}</text>
                  </>
                )}
                {change && <ChangeBadge x={pills ? 38 : 0} y={0} change={change} onExplain={() => onExplain(b, change)} />}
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

/** Hover card for one month: value and 95% range per highlighted line. Hollow dot = under 200 people. */
function RangeTooltip({ rows, wave, rolling, left }: { rows: { line: Line; point: FunnelItem }[]; wave: number; rolling: number; left: number }) {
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
          {rows.map(({ line, point: p }) => {
            const [lo, hi] = p.precision.ci;
            const c = line.color;
            return (
              <tr key={line.id}>
                <td className="py-0.5 pr-4">
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <span className="size-2.5 shrink-0 rounded-full" style={isWeak(p) ? { border: `2px solid ${c}` } : { background: c }} />
                    {line.name}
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

/** Full funnel's one brand, in the filter row in place of Brands (like Category profile's "Brand"). */
function BrandDropdown({ value, onPick }: { value: BrandId; onPick: (id: BrandId) => void }) {
  return (
    <Dropdown label="Brand" value={brandName(value)} width="w-64">
      {(close) => BRANDS.map((b) => (
        <MenuItem key={b.id} selected={b.id === value} onClick={() => { onPick(b.id); close(); }}>
          <span className="size-2.5 shrink-0 rounded-full" style={{ background: b.color }} />
          <span className="flex-1">{b.name}</span>
          {"is_account_brand" in b && <span className="text-[10px] font-normal text-ink-soft">Your brand</span>}
        </MenuItem>
      ))}
    </Dropdown>
  );
}

/** What the chart draws: data together with the view, months, rolling average and filters it was asked for. */
interface Drawn { key: string; view: TrendView; waves: number[]; rolling: number; filters: string[]; items: FunnelItem[] }

/** "Display" pill: what the chart draws besides its lines. Recommended ticks everything. */
function DisplayMenu({ value, onChange }: { value: DisplayOption[]; onChange: (on: DisplayOption[]) => void }) {
  const toggle = (id: DisplayOption) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <PillMenu icon={Rows2} label="Display" width="w-60">
      <MenuLabel>On the chart</MenuLabel>
      <MenuRadio checked={isRecommended(value)} onClick={() => onChange(RECOMMENDED)}>Recommended</MenuRadio>
      <MenuDivider />
      {DISPLAY_OPTIONS.map((o) => (
        <MenuCheck key={o.id} checked={value.includes(o.id)} onChange={() => toggle(o.id)}>{o.label}</MenuCheck>
      ))}
    </PillMenu>
  );
}

export function Timeline() {
  const { state } = useView();
  // Links (Ask AI's "Open …" buttons): ?metric=CONSIDERATION&brand=byd opens that metric for all brands
  // with BYD highlighted; ?show=full-funnel&brand=byd opens BYD's full funnel. A share link adds the
  // exact highlighted lines (lines=…) and Display options (display=…); App reads its period and filters.
  // The whole query is read as one value (App reads it once per hashchange, with the link's period and
  // filters) and parsed once, so a new link is never mixed with the old one's params.
  const nav = useHashNav();
  const linked = useMemo(() => {
    const q = nav.query;
    return { ...parseTrendLink({ show: q.get("show"), metric: q.get("metric"), brand: q.get("brand"), lines: q.get("lines") }), display: parseDisplay(q.get("display")) };
  }, [nav]);
  const [link] = useState(linked);
  const [show, setShow] = useState<ShowValue>(link.show ?? "PROMPTED_AWARENESS");
  const [funnelBrand, setFunnelBrand] = useState<BrandId>(link.show === FULL_FUNNEL && link.brand ? link.brand : ACCOUNT_BRAND);
  // Highlighted lines, kept apart so switching back restores each: brands for a metric, stages in Full funnel (all five to start).
  const [picked, setPicked] = useState<string[]>(() =>
    link.show !== FULL_FUNNEL && link.lines ? link.lines : [...new Set([ACCOUNT_BRAND, ...(link.show !== FULL_FUNNEL && link.brand ? [link.brand] : [])])],
  );
  const [stages, setStages] = useState<string[]>(() => (link.show === FULL_FUNNEL && link.lines ? link.lines : [...METRICS]));
  // Display: what the chart draws besides its lines. Kept while moving around the app, like Conversion's.
  const [display, setDisplayState] = useState<DisplayOption[]>(() => link.display ?? rememberedDisplay());
  const setDisplay = (on: DisplayOption[]) => setDisplayState(rememberDisplay(on));
  // A new link without a remount (same `open`, pasted into this tab, Back): applied in the same render
  // that brings it, so nothing (the address, Summarize) ever sees the new link with the old view.
  const [appliedNav, setAppliedNav] = useState(nav);
  if (appliedNav !== nav) {
    setAppliedNav(nav);
    const l = linked;
    if (l.show) setShow(l.show);
    if (l.show === FULL_FUNNEL) {
      setFunnelBrand(l.brand!);
      if (l.lines) setStages(l.lines);
    } else if (l.lines) setPicked(l.lines);
    else if (l.brand) setPicked((p) => (p.includes(l.brand!) ? p : [...p, l.brand!]));
    if (l.display) setDisplayState(rememberDisplay(l.display));
  }
  const displayed = (o: DisplayOption) => display.includes(o);
  // What the controls ask for now.
  const view: TrendView = show === FULL_FUNNEL ? { kind: "funnel", brand: funnelBrand } : { kind: "metric", metric: show };
  const funnel = view.kind === "funnel";
  const requested = { view, waves: trendWaves(state.trend), rolling: state.trend.rolling, filters: toFilterStrings(state.filters) };
  const query = seriesQuery(view, state.brands);
  const key = JSON.stringify([state.viewId, requested.waves, requested.rolling, requested.filters, query]);
  const series = useAsync(
    () =>
      api.funnel(state.viewId, {
        start_period: WAVES[requested.waves[0]], end_period: WAVES[requested.waves.at(-1)!], smoothing: `${requested.rolling}mo`,
        filters: requested.filters, ...query, minimum_indicator: "INSUFFICIENT",
      }).then((items): Drawn => ({ key, ...requested, items })),
    [key],
  );
  // What the card shows: the last data that arrived, with the view and period it was asked for. While the
  // next one loads (the hosted API can take a while to wake), the card keeps showing it, faded, so a title
  // never sits over another view's lines and a new brand never flashes an empty chart.
  const drawn: Drawn = series.data ?? { key, ...requested, items: [] };
  const updating = drawn.key !== key;
  const shownFunnel = drawn.view.kind === "funnel";
  const shownBrand = drawn.view.kind === "funnel" ? drawn.view.brand : null;
  const selected = shownFunnel ? stages : picked;
  // The span the chart shows (the "Rolling period") and the rolling average behind each point.
  const waves = drawn.waves;
  const firstWave = waves[0];
  const endWave = waves.at(-1)!;
  const rolling = drawn.rolling;
  const lines = useMemo(() => trendLines(drawn.view, drawn.items), [drawn]);
  const has = (id: string) => lines.some((l) => l.id === id);
  // Market events, kept campaigns and milestones added by hand; `rev` reloads them after a keep, a
  // removal or a milestone change. Web finds nobody has kept stay off the chart (they're in Find campaigns).
  const [rev, setRev] = useState(0);
  const events = useAsync(() => labs.events(state.viewId), [state.viewId, rev]);
  const marks: Mark[] = (events.data ?? []).map((e) => ({
    key: `e${e.id}`, id: e.id, wave: WAVES.indexOf(e.period), brand_id: e.brand_id, brand_name: e.brand_name, kind: e.kind, label: e.label,
    status: e.source, url: e.url, sources: e.sources, retailer: e.retailer, detail: e.detail, dates: e.dates,
  }));
  // On the chart: the highlighted brands' milestones, or in Full funnel that brand's (in one neutral colour).
  const shownMarks = marks.filter((m) => (shownBrand ? m.brand_id === shownBrand : picked.includes(m.brand_id) && has(m.brand_id)));
  const markColor = (m: Mark) => (shownFunnel ? FUNNEL_MARK_COLOR : brandColor(m.brand_id));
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
  const rows = legendRows(drawn.view, lines, endWave);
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
    for (const l of lines) {
      const a = l.points.find((p) => p.period === WAVES[fromWave]);
      const z = l.points.find((p) => p.period === WAVES[endWave]);
      if (a && z && fromWave < endWave) m.set(l.id, changeBetween(a, z, endWave - fromWave, rolling));
    }
    return m;
  }, [lines, fromWave, endWave, rolling]);
  // Why? asks about the point's own brand and metric (a brand's move on this metric, or a stage of this
  // brand's funnel), over the months and group the chart shows.
  const explain = (p: FunnelItem, c: Change) => {
    const { question, call } = whyAsk({ brand_id: p.brand_id, metric: p.metric, diff: c.diff, fromWave, endWave, smoothing: rolling, filters: drawn.filters });
    askAi(question, call);
  };
  const [hoverLine, setHoverLine] = useState<string | null>(null);
  const focus = hoverLine && selected.includes(hoverLine) ? hoverLine : selected.find(has);
  const focusLine = lines.find((l) => l.id === focus);
  const bandShown = displayed("ranges") && !!focusLine && focusLine.points.some(isWeak);
  // After a search or a milestone change: highlight that brand (markers show for highlighted brands) and
  // reload. Full funnel shows one brand's milestones, so a change for another brand says where it shows.
  const [elsewhere, setElsewhere] = useState<BrandId | null>(null);
  useEffect(() => setElsewhere(null), [show, funnelBrand]);
  const showMarks = (id: string) => {
    setRev((r) => r + 1);
    if (!funnel) setPicked((p) => (p.includes(id) ? p : [...p, id]));
    else if (id !== funnelBrand && isBrand(id)) setElsewhere(id);
  };
  const toggle = (id: string) => (shownFunnel ? setStages : setPicked)((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  // The group as the chart shows it, and as the controls ask for it now (what Summarize covers).
  const groupOf = (fs: string[]) => fs.map((s) => s.split(":")[1]).join(", ") || "All demographics";
  const demographics = groupOf(drawn.filters);
  const partial = partialNote(waves, rolling);
  const overlap = overlapNote(waves, rolling);
  const filteredBy = [rangeLabel(firstWave, endWave), demographics, CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name];
  const pick = (v: ShowValue, close: () => void) => { setShow(v); close(); };

  // Summarize: the trend the controls ask for (what it shows, the span, rolling average, filters and
  // brands). Highlights and Display don't change it; anything else makes a summary out of date.
  // A Full funnel shows one brand, ranked among every brand (the hidden Brands filter plays no part).
  const [askFrom, askTo] = [requested.waves[0], requested.waves.at(-1)!];
  const summaryRequest: SummaryRequest = {
    view: funnel ? "full_funnel" : "metric", ...(funnel ? { brand_id: funnelBrand } : { metric: view.metric }),
    brand_ids: funnel ? BRANDS.map((b) => b.id) : state.brands,
    start_period: WAVES[askFrom], end_period: WAVES[askTo], smoothing: `${requested.rolling}mo`, filters: requested.filters,
  };
  const summaryAbout = [
    funnel ? `Full funnel for ${brandName(funnelBrand)}` : METRIC_LABEL[view.metric], rangeLabel(askFrom, askTo), rollingLabel(requested.rolling), groupOf(requested.filters),
    funnel ? `ranked among all ${BRANDS.length} brands` : `${state.brands.length} brands`,
  ];
  const summary = useSummary(state.viewId);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const summaryStale = !!summary.current && summary.current.key !== summaryKey(summaryRequest);
  const summarize = () => {
    setSummaryOpen(true);
    if (!summary.current || summaryStale || summary.current.status === "error") void summary.run(summaryRequest, summaryAbout);
  };
  // One month on the chart: no change to summarise.
  const cantSummarize = askFrom === askTo ? "Pick a longer rolling period to summarise a change" : undefined;

  // Share: a link to the view the controls ask for, and the data and picture of the chart drawn.
  const svgRef = useRef<SVGSVGElement>(null);
  const linkQuery = shareQuery(state, "trend", { ...trendLinkParams(view, funnel ? stages : picked), display: encodeDisplay(display) }).toString();
  const shareLink = () => shareUrl("funnel/timeline", new URLSearchParams(linkQuery));
  // The address keeps up with the view (it's the share link), so a reload reopens what's on screen,
  // including after clicking the Timeline tab. It's replaced, not pushed: no hashchange, so nothing
  // re-reads it, and Back isn't filled with every click. Ask AI's `open` stays, so a later link still
  // remounts the page. Never while a navigation this page hasn't read is under way: Ask AI sets the
  // address before the browser says so, and writing then would turn that link back into this view.
  const written = useRef<string | null>(null);
  useEffect(() => {
    const now = window.location.hash;
    if (now !== nav.hash && now !== written.current) return;
    const opened = nav.query.get(OPEN_PARAM);
    const hash = `#/funnel/timeline?${linkQuery}${opened ? `&${OPEN_PARAM}=${encodeURIComponent(opened)}` : ""}`;
    if (now !== hash) window.history.replaceState(window.history.state, "", hash);
    written.current = hash;
  }, [linkQuery, nav]);
  const shareImage = () => {
    const svg = svgRef.current;
    if (!svg) return Promise.reject(new Error("no chart"));
    return chartPng(svg, {
      title: chartTitle(drawn.view),
      subtitle: `Filtered by: ${filteredBy.join("  |  ")}`,
      // Every line, as the legend lists them, so the faded ones can be told apart too.
      legend: rows.map(({ line, point }) => ({ name: line.name, color: line.color, value: pct(point.value.percent) })),
      note: [rollingLabel(rolling), partial].filter(Boolean).join(". "),
    });
  };

  return (
    <div className="space-y-5">
      <h1 className="flex flex-wrap items-baseline gap-x-2 text-2xl font-medium">
        Show trends for:
        {/* As in Tracksuit: Full funnel shows every metric for one brand; a metric shows every brand. */}
        <TitleDropdown value={funnel ? "Full funnel" : METRIC_LABEL[view.metric]} width="w-52">
          {(close) => (
            <>
              <MenuLabel>View for one brand</MenuLabel>
              <MenuItem selected={funnel} onClick={() => pick(FULL_FUNNEL, close)}>Full funnel</MenuItem>
              <MenuDivider />
              <MenuLabel>View for all brands</MenuLabel>
              {METRICS.map((m) => (
                <MenuItem key={m} selected={show === m} onClick={() => pick(m, close)}>{METRIC_LABEL[m]}</MenuItem>
              ))}
            </>
          )}
        </TitleDropdown>
      </h1>
      <FilterBar
        showBrands={!funnel}
        extra={funnel ? <BrandDropdown value={funnelBrand} onPick={setFunnelBrand} /> : undefined}
        right={
          // As in Tracksuit: Summarize and Display are light pills, Share the filled one.
          <div className="flex flex-wrap items-center justify-end gap-2">
            <SummarizeButton onClick={summarize} disabled={cantSummarize} />
            <DisplayMenu value={display} onChange={setDisplay} />
            <ShareMenu
              link={shareLink}
              csv={() => trendCsvRows(drawn.view, lines, rolling, demographics)}
              image={shareImage}
              name={fileName("funnel-lab", chartTitle(drawn.view), WAVES[firstWave].slice(0, 7), "to", WAVES[endWave].slice(0, 7))}
            />
          </div>
        }
      />
      {summaryOpen && summary.current && (
        <SummaryPanel run={summary.current} stale={summaryStale} onRerun={() => summary.run(summaryRequest, summaryAbout)} onClose={() => setSummaryOpen(false)} />
      )}

      <section className="rounded-3xl bg-lavender-100 p-4 sm:p-6" aria-busy={updating}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg">
            {chartTitle(drawn.view)}
            {updating && <span className="ml-2 text-xs text-ink-soft" role="status">Updating…</span>}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <FindCampaigns viewId={state.viewId} brand={funnel ? funnelBrand : undefined} onSearched={showMarks} />
            <AddMilestone key={funnel ? funnelBrand : ""} viewId={state.viewId} months={requested.waves} brand={funnel ? funnelBrand : undefined} onAdded={showMarks} />
          </div>
        </div>
        {funnel && elsewhere && (
          <p role="status" className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white px-3.5 py-2 text-xs">
            <span className="flex-1">{brandName(elsewhere)}'s milestones show on {brandName(elsewhere)}'s full funnel, not {brandName(funnelBrand)}'s.</span>
            <button type="button" onClick={() => setFunnelBrand(elsewhere)} className="font-semibold text-lavender-700 underline decoration-dotted hover:text-ink">Show {brandName(elsewhere)}</button>
            <button type="button" onClick={() => setElsewhere(null)} aria-label="Dismiss" className="-m-1 rounded p-1 text-ink-soft hover:bg-lavender-50 hover:text-ink">×</button>
          </p>
        )}
        <div className={`rounded-2xl bg-[#fbf9f5] p-4 transition-opacity sm:p-5 ${updating ? "opacity-60" : ""}`}>
          {/* Reliability for the brand shown: Tesla on a metric, the chosen brand in Full funnel. */}
          <FilteredBy
            className="mb-3"
            parts={filteredBy}
            reliability={<ReliabilityMeter metric={funnel ? undefined : view.metric} brand={funnel ? funnelBrand : undefined} />}
          />
          {/* Full funnel's legend is a little wider, so "Consideration" fits beside its Why?. */}
          <div className={`grid gap-4 ${shownFunnel ? "lg:grid-cols-[minmax(0,1fr)_250px]" : "lg:grid-cols-[minmax(0,1fr)_230px]"}`}>
            <div>
              <div className="relative">
                <LineChart
                  lines={lines} waves={waves} selected={selected} rolling={rolling} onExplain={explain}
                  marks={displayed("milestones") ? shownMarks : []} markColor={markColor} onMark={onMark}
                  focus={displayed("ranges") ? focus : undefined} changes={changes} onCompareFrom={setCompareFrom} pinned={usable(pinned) ? pinned : null} onPin={setPinned}
                  label={shownFunnel ? chartTitle(drawn.view) : `${chartTitle(drawn.view)} by brand`} ranked={!shownFunnel}
                  pills={displayed("pills")} badges={displayed("badges")} svgRef={svgRef}
                />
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
                {rows.map(({ line, point }) => {
                  const on = selected.includes(line.id);
                  const ch = changes.get(line.id);
                  const sig = ch?.is_significant;
                  return (
                    <li
                      key={line.id}
                      onMouseEnter={() => setHoverLine(line.id)}
                      onMouseLeave={() => setHoverLine(null)}
                      className={`flex items-center rounded-full transition ${on ? "bg-lavender-100" : "bg-white hover:bg-lavender-50"} ${bandShown && line.id === focus ? "ring-1 ring-lavender-300" : ""}`}
                    >
                      <button type="button" onClick={() => toggle(line.id)} aria-pressed={on} className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left text-sm">
                        <span className="size-3 shrink-0 rounded-full" style={{ background: line.color }} />
                        <span className="w-9 shrink-0 text-[13px] font-semibold tabular-nums">{pct(point.value.percent)}</span>
                        <span className="min-w-0 flex-1 truncate">{line.name}</span>
                      </button>
                      {sig && ch && (
                        <button
                          type="button"
                          onClick={() => explain(point, ch)}
                          title="A statistically significant change. Ask AI why."
                          aria-label={`Why did ${line.name} ${ch.diff < 0 ? "fall" : "rise"}? Ask AI`}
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
              {displayed("milestones") && (
                <p className="mt-2 flex items-start gap-2 px-1 text-[11px] leading-snug text-ink-soft">
                  <svg viewBox="0 0 12 12" className="mt-0.5 size-3 shrink-0" aria-hidden><circle cx="6" cy="6" r="4.5" fill="#6b6185" /></svg>
                  Markers are {shownBrand ? `${brandName(shownBrand)}'s milestones` : "milestones"}: click one for details.
                </p>
              )}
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
                  {displayed("badges") ? "Filled arrows are real changes: click one to ask why." : "Real changes have a Why? in the list above."}
                </p>
              )}
              {bandShown && focusLine && (
                <p className="mt-2 flex items-start gap-2 px-1 text-[11px] leading-snug text-ink-soft">
                  <span className="mt-0.5 h-3 w-4 shrink-0 rounded-sm" style={{ background: focusLine.color, opacity: 0.25 }} aria-hidden />
                  <span>
                    Shaded: {shownFunnel ? `the likely range for ${focusLine.name}` : `${focusLine.name}'s likely range`}. Hollow dots: under 200 people. Hover a {shownFunnel ? "stage" : "brand"} to switch.
                  </span>
                </p>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
