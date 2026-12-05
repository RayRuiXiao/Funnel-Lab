// Conversion board, laid out like Tracksuit's: stage labels down the left, one column per brand.
// In each column the current value sits on the left of its bar, and conversion rates (the share of
// one stage that reaches a later one) sit on a rail on the right. Which steps the rail shows is
// chosen in the Display menu: Recommended (all five), Consecutive (each stage to the next), or any mix.
import { ChevronDown, Rows2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BRANDS, CATEGORY_VIEW, CONVERSION_METRICS, INDICATOR_RANK, METRICS, METRIC_LABEL, waveLabel,
  type ConversionMetric, type Indicator, type Metric,
} from "../../../lib/domain.ts";
import { api, api2, pct } from "../api.ts";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { HoverCard, LikelyCard, RangeEnd, isWeak } from "../components/Likely.tsx";
import { MenuCheck, MenuDivider, MenuLabel, Panel, usePopover } from "../components/Menu.tsx";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const SHADE = ["#c9bdf3", "#a596e2", "#7f6dcc", "#574496", "#3d3656"]; // light → dark down the funnel
const ROW = 56; // px per stage row
const HEAD = 44; // px for the brand-name row
const LABEL_W = { wide: 132, narrow: 112 };
const COL_MIN = 210;
// Bars scale from zero, as in Tracksuit: a pill as long as its value, and 0% has no bar. A value too
// small for a full-height circle is a smaller round dot whose area grows with it, so 1% and 5% differ.
const BAR_ORIGIN = "0px";
const BAR_H = 32; // px, the track's height
const DOT_MIN = 4; // px, the smallest dot (any value above 0%)

interface Column {
  id: string;
  name: string;
  isMe: boolean;
  values: Partial<Record<Metric, number>>;
  /** Conversion rate for each step, e.g. "CONSIDERATION-PREFERENCE". */
  conv: Partial<Record<ConversionMetric, number>>;
  /** Likely ranges, only for values on under 200 people (keyed like values / conv). */
  ranges: Partial<Record<Metric, Range>>;
  convRanges: Partial<Record<ConversionMetric, Range>>;
  indicator?: Indicator;
}
interface Range { ci: [number, number]; people: number }

/** A conversion step on the rail: from one stage (row) to a later one. */
interface Step { id: ConversionMetric; from: number; to: number }
export const step = (id: ConversionMetric): Step => {
  const [a, b] = id.split("-") as [Metric, Metric];
  return { id, from: METRICS.indexOf(a), to: METRICS.indexOf(b) };
};
const stepName = (s: Step, sep = " to ") => `${METRIC_LABEL[METRICS[s.from]]}${sep}${METRIC_LABEL[METRICS[s.to]]}`;
/** Two steps share a stretch of the rail (Consideration to Usage spans Investigation). */
export const overlaps = (a: Step, b: Step) => a.from < b.to && b.from < a.to;

/** Steps on the rail, each in a lane: the main line, or a bracket beside it for one that overlaps. */
export type Laned = Step & { lane: number };
export function withLanes(steps: Step[]): Laned[] {
  const placed: Laned[] = [];
  // Short steps take the main line first, so a long step that overlaps them goes beside it.
  for (const s of [...steps].sort((a, b) => a.to - a.from - (b.to - b.from) || a.from - b.from)) {
    let lane = 0;
    while (placed.some((p) => p.lane === lane && overlaps(p, s))) lane++;
    placed.push({ ...s, lane });
  }
  return placed;
}

/** The Display menu's steps, in Tracksuit's order. Recommended turns on all five. */
export const ALL_STEPS: ConversionMetric[] = [
  "PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-USAGE", "CONSIDERATION-INVESTIGATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE",
];
export const CONSECUTIVE: ConversionMetric[] = ALL_STEPS.filter((id) => step(id).to - step(id).from === 1);
const same = (a: ConversionMetric[], b: ConversionMetric[]) => a.length === b.length && a.every((x) => b.includes(x));
// Kept while you move around the app; back to Recommended on refresh (as in Tracksuit).
let remembered: ConversionMetric[] = ALL_STEPS;

/** How many brand columns fit next to the labels. */
function useColumns() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const labelW = width < 560 ? LABEL_W.narrow : LABEL_W.wide;
  const cols = Math.max(1, Math.min(5, Math.floor((width - labelW) / COL_MIN)));
  return { ref, cols, labelW };
}

export function Conversion() {
  const { state } = useView();
  const p = { ...periodOf(state), smoothing: `${state.smoothing}mo`, filters: toFilterStrings(state.filters) };
  const deps = [state.viewId, state.endWave, state.smoothing, JSON.stringify(state.filters), state.brands.join()];
  const funnel = useAsync(() => api.funnel(state.viewId, { ...p, brand_ids: state.brands, minimum_indicator: "INSUFFICIENT" }), deps);
  const conv = useAsync(() => api2.conversion(state.viewId, p), deps);
  const { ref, cols, labelW } = useColumns();
  const [picked, setPickedState] = useState(remembered);
  const setPicked = (ids: ConversionMetric[]) => { remembered = ids; setPickedState(ids); };
  const steps = withLanes(picked.map(step));
  const lanes = Math.max(1, ...steps.map((s) => s.lane + 1));

  const end = p.end_period;
  const columns: Column[] = BRANDS.filter((b) => state.brands.includes(b.id)).map((b) => {
    const pts = funnel.data?.filter((i) => i.brand_id === b.id && i.period === end) ?? [];
    const rates = conv.data?.filter((c) => c.brand_id === b.id) ?? [];
    return {
      id: b.id,
      name: b.name,
      isMe: "is_account_brand" in b,
      values: Object.fromEntries(pts.map((x) => [x.metric, x.value.percent])),
      conv: Object.fromEntries(rates.map((r) => [r.metric, r.value.conversion_rate])),
      ranges: Object.fromEntries(pts.filter((x) => isWeak(x.sample)).map((x) => [x.metric, { ci: x.precision.ci, people: x.sample.size }])),
      convRanges: Object.fromEntries(rates.filter((r) => isWeak(r.base_sample)).map((r) => [r.metric, { ci: r.precision.ci, people: r.base_sample.size }])),
      indicator: pts.reduce<Indicator | undefined>((w, x) => (!w || INDICATOR_RANK[x.sample.indicator] < INDICATOR_RANK[w] ? x.sample.indicator : w), undefined),
    };
  });

  // Competitor average: mean of each stage across the selected competitors; conversion is the ratio of those means.
  const rivals = columns.filter((c) => !c.isMe);
  if (rivals.length >= 2 && funnel.data) {
    const values = Object.fromEntries(METRICS.map((m) => [m, rivals.reduce((s, c) => s + (c.values[m] ?? 0), 0) / rivals.length])) as Record<Metric, number>;
    columns.push({
      id: "competitor-average",
      name: "Competitor Average",
      isMe: false,
      values,
      conv: Object.fromEntries(CONVERSION_METRICS.map(step).map((s) => {
        const from = values[METRICS[s.from]];
        return [s.id, from > 0 ? values[METRICS[s.to]] / from : 0];
      })),
      ranges: {},
      convRanges: {},
    });
  }
  const ordered = [...columns.filter((c) => c.isMe), ...columns.filter((c) => !c.isMe).sort((a, b) => a.name.localeCompare(b.name))];
  const chunks = Array.from({ length: Math.ceil(ordered.length / cols) }, (_, i) => ordered.slice(i * cols, (i + 1) * cols));

  const demographics = toFilterStrings(state.filters).map((f) => f.split(":")[1]).join(", ") || "All demographics";
  const period = `${waveLabel(Math.max(0, state.endWave - state.smoothing + 1))} — ${waveLabel(state.endWave)}`;

  return (
    <section className="rounded-2xl bg-lavender-100 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">{columns.find((c) => c.isMe)?.name ?? "Selected brands"} vs Competitor Brands</h2>
          <p className="mt-1 text-[11px] text-ink-soft">
            Filtered by: {[period, demographics, CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name].join("  |  ")}
          </p>
        </div>
        <DisplayMenu value={picked} onChange={setPicked} />
      </div>

      <div ref={ref} className="mt-6 space-y-10">
        {chunks.map((chunk, ci) => (
          <Board key={ci} chunk={chunk} cols={cols} labelW={labelW} steps={steps} lanes={lanes} />
        ))}
      </div>
      <p className="mt-6 text-[11px] text-ink-soft">
        Left: share of category buyers at each stage. Right: the share of one stage who reach a later one (choose which in Display). Soft bar ends and dashed rates are based on under 200 people: hover for the likely range.
      </p>
    </section>
  );
}

function Board({ chunk, cols, labelW, steps, lanes }: { chunk: Column[]; cols: number; labelW: number; steps: Laned[]; lanes: number }) {
  const grid = { gridTemplateColumns: `${labelW}px repeat(${cols}, minmax(0, 1fr))` };
  const colLeft = (i: number) => `calc(${labelW}px + (100% - ${labelW}px) * ${i} / ${cols})`;
  const colWidth = `calc((100% - ${labelW}px) / ${cols})`;
  const meIdx = chunk.findIndex((c) => c.isMe);

  return (
    <div className="relative">
      {/* Alternate stage bands, then the account brand's highlighted column, then content on top. */}
      {METRICS.map((m, i) =>
        i % 2 === 0 ? (
          <div key={m} className="absolute inset-x-0 rounded-full bg-lavender-50/70" style={{ top: HEAD + i * ROW + 4, height: ROW - 8 }} aria-hidden />
        ) : null,
      )}
      {meIdx >= 0 && (
        <div className="absolute rounded-2xl bg-white/45" style={{ left: `calc(${colLeft(meIdx)} - 8px)`, width: colWidth, top: 0, bottom: -12 }} aria-hidden />
      )}

      <div className="relative grid" style={grid}>
        <div style={{ height: HEAD }} />
        {chunk.map((c) => (
          <div key={c.id} className="flex min-w-0 items-center gap-2 pr-10" style={{ height: HEAD }}>
            <span className="truncate text-[15px]">{c.name}</span>
            {c.indicator && <IndicatorBadge indicator={c.indicator} />}
          </div>
        ))}

        {METRICS.map((m, i) => (
          <Row key={m} metric={m} index={i} chunk={chunk} steps={steps} lanes={lanes} />
        ))}
      </div>
    </div>
  );
}

function Row({ metric, index, chunk, steps, lanes }: { metric: Metric; index: number; chunk: Column[]; steps: Laned[]; lanes: number }) {
  return (
    <>
      <div className="flex min-w-0 items-center pl-3 pr-2 text-[13px] text-ink sm:pl-4 sm:text-[15px]" style={{ height: ROW }}>{METRIC_LABEL[metric]}</div>
      {chunk.map((c) => {
        const v = c.values[metric];
        const range = c.ranges[metric];
        const track = <Bar value={v} color={SHADE[index]} range={range} title={`${METRIC_LABEL[metric]}: ${v === undefined ? "–" : pct(v, 1)}`} />;
        return (
          <div key={c.id} className="flex min-w-0 items-center gap-2" style={{ height: ROW }}>
            <span className={`w-10 shrink-0 text-[15px] tabular-nums ${c.isMe ? "text-lavender-500" : "text-ink"}`}>{v === undefined ? "–" : pct(v)}</span>
            {v !== undefined && range ? (
              <HoverCard className="relative flex min-w-0 flex-1 outline-none" card={<LikelyCard title={`${c.name} · ${METRIC_LABEL[metric]}`} value={v} ci={range.ci} people={range.people} />}>
                {track}
              </HoverCard>
            ) : track}
            <Rail index={index} steps={steps} lanes={lanes} column={c} />
          </div>
        );
      })}
    </>
  );
}

/**
 * One stage's bar, on a scale from zero: a pill as long as its value. A value too small for a
 * full-height circle is a round dot sized by area (as bubbles are), which meets the pill smoothly at
 * full height and keeps small values apart (1% and 5% are clearly different dots). 0% has no bar. On a weak value the likely range shows behind it, with the ring on a pill's end (a
 * dot marks its own value, and a ring would cover it).
 */
function Bar({ value, color, range, title }: { value?: number; color: string; range?: Range; title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const len = (value ?? 0) * width;
  const dot = len < BAR_H;
  const size = dot ? Math.max(DOT_MIN, BAR_H * Math.sqrt(len / BAR_H)) : BAR_H;
  return (
    <div ref={ref} className="relative h-8 min-w-0 flex-1 rounded-full bg-white/40">
      {value !== undefined && range && <RangeEnd value={value} ci={range.ci} color={color} origin={BAR_ORIGIN} ring={!dot} />}
      {value !== undefined && value > 0 && width > 0 && (
        <div
          className={`absolute left-0 top-1/2 -translate-y-1/2 rounded-full ${dot ? "z-[3]" : ""}`}
          style={{ width: dot ? size : len, height: size, background: color }}
          title={range ? undefined : title}
        />
      )}
    </div>
  );
}

/**
 * Right-hand rail for one stage row. The main line joins the stages its steps cover: a dot where a
 * step starts or ends, an arrow into its end, and the rate on the boundary just above its end. A step
 * that overlaps the main line (Consideration to Usage, with the steps in between also on) is a
 * bracket beside it, with its rate halfway along.
 */
// Rail geometry (px): one lane, or two when a side bracket is needed.
const RAIL = { one: { width: 48, main: 24, side: 24 }, two: { width: 64, main: 18, side: 42 } };
const CHIP = "rounded-full border bg-lavender-50 px-1.5 py-px text-[11px] tabular-nums text-ink";

function Rail({ index, steps, lanes, column }: { index: number; steps: Laned[]; lanes: number; column: Column }) {
  const geo = lanes > 1 ? RAIL.two : RAIL.one;
  const main = steps.filter((s) => s.lane === 0);
  const side = steps.filter((s) => s.lane > 0);
  const x0 = geo.main;
  const x1 = geo.side;
  const vline = (x: number, half: "top" | "bottom") => (
    <div className={`absolute w-px -translate-x-1/2 bg-ink/30 ${half === "top" ? "top-0 h-1/2" : "bottom-0 top-1/2"}`} style={{ left: x }} />
  );
  const arrow = (
    <svg className="absolute top-[calc(50%-11px)] -translate-x-1/2 text-ink/50" style={{ left: x0 }} width="8" height="6" viewBox="0 0 8 6" aria-hidden>
      <path d="M1 1l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
  // Each step's rate: main-line steps on the boundary above their end; side steps halfway along.
  const chips = steps.flatMap((s) => {
    const mid = (s.from + s.to) / 2;
    const at: "bottom" | "middle" | null =
      s.lane === 0 ? (index === s.to - 1 ? "bottom" : null) : index === Math.floor(mid) ? (Number.isInteger(mid) ? "middle" : "bottom") : null;
    return at ? [{ s, at, x: s.lane === 0 ? x0 : x1 }] : [];
  });
  const endpoint = steps.some((s) => s.from === index || s.to === index);

  return (
    <div className="relative h-full shrink-0" style={{ width: geo.width }} aria-hidden={chips.length === 0}>
      {main.some((s) => s.from < index && index <= s.to) && vline(x0, "top")}
      {main.some((s) => s.from <= index && index < s.to) && vline(x0, "bottom")}
      {main.some((s) => s.to === index) && arrow}
      {side.map((s) => (
        <span key={s.id}>
          {s.from < index && index <= s.to && vline(x1, "top")}
          {s.from <= index && index < s.to && vline(x1, "bottom")}
          {/* Bracket ends: out from the start's dot, and back into the end's dot with an arrow. */}
          {(s.from === index || s.to === index) && (
            <div className="absolute top-1/2 h-px bg-ink/30" style={{ left: x0, width: x1 - x0 }} />
          )}
          {s.to === index && (
            <svg className="absolute top-1/2 -translate-y-1/2 text-ink/50" style={{ left: x0 + 3 }} width="6" height="8" viewBox="0 0 6 8" aria-hidden>
              <path d="M5 1L2 4l3 3" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          )}
        </span>
      ))}
      {endpoint && <div className="absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink/60" style={{ left: x0 }} />}
      {chips.map(({ s, at, x }) => <RateChip key={s.id} step={s} at={at} x={x} column={column} />)}
    </div>
  );
}

function RateChip({ step: s, at, x, column }: { step: Step; at: "bottom" | "middle"; x: number; column: Column }) {
  const rate = column.conv[s.id];
  if (rate === undefined) return null;
  const range = column.convRanges[s.id];
  const pos = `absolute z-10 -translate-x-1/2 ${at === "bottom" ? "bottom-0 translate-y-1/2" : "top-1/2 -translate-y-1/2"}`;
  return range ? (
    <HoverCard className={`${pos} outline-none`} style={{ left: x }} card={<LikelyCard title={stepName(s, " → ")} value={rate} ci={range.ci} people={range.people} />}>
      <span className={`${CHIP} block border-dashed border-ink/40`}>{pct(rate)}</span>
    </HoverCard>
  ) : (
    <span className={`${pos} border-lavender-300 ${CHIP}`} style={{ left: x }} title={`Conversion ${stepName(s, " → ")}`}>{pct(rate)}</span>
  );
}

/** "Display" pill: Recommended (all five steps), Consecutive (each stage to the next), or tick any mix. */
function DisplayMenu({ value, onChange }: { value: ConversionMetric[]; onChange: (ids: ConversionMetric[]) => void }) {
  const { open, setOpen, ref } = usePopover();
  const toggle = (id: ConversionMetric) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex h-9 items-center gap-1.5 rounded-full border border-[#e4dfec] bg-white px-3.5 text-sm transition hover:border-lavender-300"
      >
        <Rows2 className="size-4" aria-hidden />
        Display
        <ChevronDown className={`size-4 transition ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && (
        <Panel width="w-72" align="right">
          <MenuLabel>Conversion steps</MenuLabel>
          <Choice checked={same(value, ALL_STEPS)} onClick={() => onChange(ALL_STEPS)}>
            Recommended <span className="text-[11px] text-ink-soft">· all five</span>
          </Choice>
          <Choice checked={same(value, CONSECUTIVE)} onClick={() => onChange(CONSECUTIVE)}>
            Consecutive <span className="text-[11px] text-ink-soft">· each stage to the next</span>
          </Choice>
          <MenuDivider />
          {ALL_STEPS.map((id) => (
            <MenuCheck key={id} checked={value.includes(id)} onChange={() => toggle(id)}>{stepName(step(id))}</MenuCheck>
          ))}
        </Panel>
      )}
    </div>
  );
}

function Choice({ checked, onClick, children }: { checked: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={onClick}
      className="mx-1.5 flex w-[calc(100%-0.75rem)] items-start gap-2.5 rounded-lg px-3 py-1.5 text-left text-sm hover:bg-lavender-50"
    >
      <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border ${checked ? "border-lavender-700" : "border-[#cfc7de] bg-white"}`}>
        {checked && <span className="size-2 rounded-full bg-lavender-700" />}
      </span>
      <span>{children}</span>
    </button>
  );
}
