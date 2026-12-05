// Conversion board, laid out like Tracksuit's: stage labels down the left, one column per brand.
// In each column the current value sits on the left of its bar, and conversion rates (the share of
// one stage that reaches a later one) sit on a rail on the right. Which steps the rail shows is
// chosen in the Display menu, as in Tracksuit: Recommended, or any steps that don't overlap.
import { ChevronDown, Rows2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BRANDS, CATEGORY_VIEW, CONVERSION_METRICS, INDICATOR_RANK, METRICS, METRIC_LABEL, waveLabel,
  type ConversionMetric, type Indicator, type Metric,
} from "../../../lib/domain.ts";
import { api, api2, pct } from "../api.ts";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { HoverCard, LikelyCard, RangeEnd, barPos, isWeak } from "../components/Likely.tsx";
import { MenuCheck, MenuDivider, MenuLabel, MenuNote, Panel, usePopover } from "../components/Menu.tsx";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const SHADE = ["#c9bdf3", "#a596e2", "#7f6dcc", "#574496", "#3d3656"]; // light → dark down the funnel
const ROW = 56; // px per stage row
const HEAD = 44; // px for the brand-name row
const LABEL_W = { wide: 132, narrow: 112 };
const COL_MIN = 210;
// Bars scale from zero, as in Tracksuit: length is the value, so 1% and 5% look different and 0% has no bar.
const BAR_ORIGIN = "0px";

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
/** Two steps can't share a stretch of the rail. */
export const overlaps = (a: Step, b: Step) => a.from < b.to && b.from < a.to;

// The Display menu's choices, as in Tracksuit.
export const RECOMMENDED: ConversionMetric[] = ["PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-PREFERENCE"];
export const CHOICES: ConversionMetric[] = [
  "PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-USAGE", "CONSIDERATION-INVESTIGATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE",
];
interface Display { mode: "recommended" | "consecutive"; picked: ConversionMetric[] }
// Kept while you move around the app; back to Recommended on refresh (as in Tracksuit).
let remembered: Display = {
  mode: "recommended",
  picked: ["PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-INVESTIGATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE"],
};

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
  const [display, setDisplayState] = useState(remembered);
  const setDisplay = (d: Display) => { remembered = d; setDisplayState(d); };
  const steps = (display.mode === "recommended" ? RECOMMENDED : display.picked).map(step).sort((a, b) => a.from - b.from);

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
        <DisplayMenu value={display} onChange={setDisplay} />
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
        const track = (
          <div className="relative h-8 min-w-0 flex-1 rounded-full bg-white/40">
            {v !== undefined && v > 0 && (
              // Clipped to the track's rounded ends: a small value is a thin sliver, not a full circle.
              <div className="absolute inset-0 overflow-hidden rounded-full">
                <div
                  className="h-full rounded-r-full"
                  style={{ width: barPos(v, BAR_ORIGIN), background: SHADE[index] }}
                  title={range ? undefined : `${METRIC_LABEL[metric]}: ${pct(v, 1)}`}
                />
              </div>
            )}
            {v !== undefined && range && <RangeEnd value={v} ci={range.ci} color={SHADE[index]} origin={BAR_ORIGIN} />}
          </div>
        );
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
 * Right-hand rail for one stage row: a line through each chosen step, a dot where a step starts or
 * ends, an arrow into its end, and the step's rate on the boundary just above its end (as in Tracksuit,
 * so a long step like Consideration to Preference shows its rate between Usage and Preference).
 */
function Rail({ index, steps, column }: { index: number; steps: Step[]; column: Column }) {
  const fromAbove = steps.some((s) => s.from < index && index <= s.to);
  const toBelow = steps.some((s) => s.from <= index && index < s.to);
  const arrives = steps.some((s) => s.to === index);
  const endpoint = arrives || steps.some((s) => s.from === index);
  const labelled = steps.find((s) => s.to === index + 1); // its rate sits on this row's bottom edge
  const rate = labelled && column.conv[labelled.id];
  const range = labelled && column.convRanges[labelled.id];
  const chip = "rounded-full border bg-lavender-50 px-1.5 py-px text-[11px] tabular-nums text-ink";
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
          <span className={`${chip} block border-dashed border-ink/40`}>{pct(rate)}</span>
        </HoverCard>
      ) : (
        <span className={`absolute bottom-0 left-1/2 z-10 -translate-x-1/2 translate-y-1/2 border-lavender-300 ${chip}`} title={`Conversion ${stepName(labelled, " → ")}`}>
          {pct(rate)}
        </span>
      ))}
    </div>
  );
}

/** "Display" pill: Recommended steps, or tick any that don't overlap. Changes apply straight away. */
function DisplayMenu({ value, onChange }: { value: Display; onChange: (d: Display) => void }) {
  const { open, setOpen, ref } = usePopover();
  const picked = value.picked.map(step);
  const toggle = (id: ConversionMetric) =>
    onChange({ ...value, picked: value.picked.includes(id) ? value.picked.filter((x) => x !== id) : [...value.picked, id] });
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
          <Choice checked={value.mode === "recommended"} onClick={() => onChange({ ...value, mode: "recommended" })}>
            Recommended
            <span className="block text-[11px] text-ink-soft">Awareness → Consideration → Preference</span>
          </Choice>
          <Choice checked={value.mode === "consecutive"} onClick={() => onChange({ ...value, mode: "consecutive" })}>Consecutive</Choice>
          {value.mode === "consecutive" && (
            <>
              <MenuDivider />
              {CHOICES.map((id) => {
                const s = step(id);
                const on = value.picked.includes(id);
                const clash = on ? undefined : picked.find((p) => overlaps(p, s));
                return (
                  <MenuCheck key={id} checked={on} disabled={!!clash} onChange={() => toggle(id)}>
                    <span className={clash ? "text-ink-soft/50" : undefined} title={clash ? `Overlaps ${stepName(clash)}` : undefined}>{stepName(s)}</span>
                  </MenuCheck>
                );
              })}
              <MenuNote>Steps can't overlap. Untick one to choose another.</MenuNote>
            </>
          )}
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
