// Conversion board, laid out like Tracksuit's: stage labels down the left, one column per brand.
// In each column the current value sits on the left of its bar, and conversion rates (the share of
// one stage that reaches a later one) sit on a rail on the right. Which steps the rail shows is
// chosen in the Display menu: each stage to the next, Recommended ticks all four.
import { ChevronDown, Rows2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BRANDS, CATEGORY_VIEW, CONVERSION_METRICS, INDICATOR_RANK, METRICS, METRIC_LABEL, rangeLabel,
  type ConversionMetric, type Indicator, type Metric,
} from "../../../lib/domain.ts";
import { api, api2, pct } from "../api.ts";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { HoverCard, LikelyCard, RangeEnd, isWeak } from "../components/Likely.tsx";
import { MenuCheck, MenuDivider, MenuLabel, Panel, usePopover } from "../components/Menu.tsx";
import { periodOf, rangeMonths, toFilterStrings, useView } from "../state.ts";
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
  /** Conversion rate for each step, e.g. "CONSIDERATION-INVESTIGATION". */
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
/** The Display menu's four options, each stage to the next. Recommended ticks all four. */
export const OPTIONS: ConversionMetric[] = [
  "PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-INVESTIGATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE",
];
/**
 * What the rail draws for the ticked options. With Consideration to Investigation unticked,
 * Investigation is skipped: the step into Usage starts at Consideration (Consideration to Usage),
 * so the line runs straight from Consideration to Usage.
 */
export function railSteps(picked: ConversionMetric[]): Step[] {
  const skip = !picked.includes("CONSIDERATION-INVESTIGATION");
  return OPTIONS.filter((id) => picked.includes(id)).map((id) => step(skip && id === "INVESTIGATION-USAGE" ? "CONSIDERATION-USAGE" : id));
}
const allOn = (picked: ConversionMetric[]) => OPTIONS.every((id) => picked.includes(id));
// Kept while you move around the app; back to Recommended on refresh (as in Tracksuit).
let remembered: ConversionMetric[] = OPTIONS;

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
  // One figure per brand over the date range: end_period + smoothing = the months in the range.
  const { from, to } = state.range;
  const months = rangeMonths(state.range);
  const p = { ...periodOf({ end: to, months }), smoothing: `${months}mo`, filters: toFilterStrings(state.filters) };
  const deps = [state.viewId, from, to, JSON.stringify(state.filters), state.brands.join()];
  const funnel = useAsync(() => api.funnel(state.viewId, { ...p, start_period: p.end_period, brand_ids: state.brands, minimum_indicator: "INSUFFICIENT" }), deps);
  const conv = useAsync(() => api2.conversion(state.viewId, p), deps);
  const { ref, cols, labelW } = useColumns();
  const [picked, setPickedState] = useState(remembered);
  const setPicked = (ids: ConversionMetric[]) => { remembered = ids; setPickedState(ids); };
  const steps = railSteps(picked);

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
  const period = rangeLabel(from, to);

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
          <Board key={ci} chunk={chunk} cols={cols} labelW={labelW} steps={steps} />
        ))}
      </div>
      <p className="mt-6 text-[11px] text-ink-soft">
        Left: share of category buyers at each stage. Right: the share of one stage who reach a later one (choose which in Display). Soft bar ends and dashed rates are based on under 200 people: hover for the likely range.
      </p>
    </section>
  );
}

function Board({ chunk, cols, labelW, steps }: { chunk: Column[]; cols: number; labelW: number; steps: Step[] }) {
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
          <Row key={m} metric={m} index={i} chunk={chunk} steps={steps} />
        ))}
      </div>
    </div>
  );
}

function Row({ metric, index, chunk, steps }: { metric: Metric; index: number; chunk: Column[]; steps: Step[] }) {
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
            <Rail index={index} steps={steps} column={c} />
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
 * Right-hand rail for one stage row. One unbroken line from Awareness to Preference (whenever any step
 * is ticked), a dot on each stage, and for each ticked step an arrow into its end and its rate on the
 * boundary just above. Unticking a step only hides its rate. With Investigation skipped, the line runs
 * through that row without a dot.
 */
const CHIP = "rounded-full border bg-lavender-50 px-1.5 py-px text-[11px] tabular-nums text-ink";

function Rail({ index, steps, column }: { index: number; steps: Step[]; column: Column }) {
  const on = steps.length > 0;
  const fromAbove = on && index > 0;
  const toBelow = on && index < METRICS.length - 1;
  const arrives = steps.some((s) => s.to === index);
  const skipped = steps.some((s) => s.from < index && index < s.to); // e.g. Investigation, under Consideration to Usage
  const endpoint = on && !skipped;
  const labelled = steps.find((s) => s.to === index + 1); // its rate sits on this row's bottom edge
  const rate = labelled && column.conv[labelled.id];
  const range = labelled && column.convRanges[labelled.id];
  return (
    <div className="relative h-full w-12 shrink-0" aria-hidden={rate === undefined}>
      {fromAbove && <div className="absolute left-1/2 top-0 h-1/2 w-px -translate-x-1/2 bg-ink/30" />}
      {toBelow && <div className="absolute bottom-0 left-1/2 top-1/2 w-px -translate-x-1/2 bg-ink/30" />}
      {arrives && (
        <svg className="absolute left-1/2 top-[calc(50%-11px)] -translate-x-1/2 text-ink/50" width="8" height="6" viewBox="0 0 8 6" aria-hidden>
          <path d="M1 1l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      )}
      {endpoint && <div className="absolute left-1/2 top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink/60" />}
      {labelled && rate !== undefined && (range ? (
        <HoverCard className="absolute bottom-0 left-1/2 z-10 -translate-x-1/2 translate-y-1/2 outline-none" card={<LikelyCard title={stepName(labelled, " → ")} value={rate} ci={range.ci} people={range.people} />}>
          <span className={`${CHIP} block border-dashed border-ink/40`}>{pct(rate)}</span>
        </HoverCard>
      ) : (
        <span className={`absolute bottom-0 left-1/2 z-10 -translate-x-1/2 translate-y-1/2 border-lavender-300 ${CHIP}`} title={`Conversion ${stepName(labelled, " → ")}`}>
          {pct(rate)}
        </span>
      ))}
    </div>
  );
}

/** "Display" pill: four steps, each stage to the next; Recommended ticks all four. */
function DisplayMenu({ value, onChange }: { value: ConversionMetric[]; onChange: (ids: ConversionMetric[]) => void }) {
  const { open, setOpen, ref } = usePopover();
  const toggle = (id: ConversionMetric) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  // Named as drawn: with Consideration to Investigation off, the step into Usage starts at Consideration.
  const label = (id: ConversionMetric) =>
    id === "INVESTIGATION-USAGE" && !value.includes("CONSIDERATION-INVESTIGATION") ? "Consideration to Usage" : stepName(step(id));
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
          <Choice checked={allOn(value)} onClick={() => onChange(OPTIONS)}>Recommended</Choice>
          <MenuDivider />
          {OPTIONS.map((id) => (
            <MenuCheck key={id} checked={value.includes(id)} onChange={() => toggle(id)}>{label(id)}</MenuCheck>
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
