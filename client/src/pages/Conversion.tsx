// Conversion board, laid out like Tracksuit's: stage labels down the left, one column per brand.
// In each column the current value sits on the left of its bar, and the conversion rate (share of
// the stage above that reaches the next) sits on a rail on the right, between the two stages.
import { useEffect, useRef, useState } from "react";
import { BRANDS, CATEGORY_VIEW, INDICATOR_RANK, METRICS, METRIC_LABEL, waveLabel, type Indicator, type Metric } from "../../../lib/domain.ts";
import { api, api2, pct } from "../api.ts";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { HoverCard, LikelyCard, RangeEnd, barPos, isWeak } from "../components/Likely.tsx";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const SHADE = ["#c9bdf3", "#a596e2", "#7f6dcc", "#574496", "#3d3656"]; // light → dark down the funnel
const ROW = 56; // px per stage row
const HEAD = 44; // px for the brand-name row
const LABEL_W = { wide: 132, narrow: 112 };
const COL_MIN = 210;
const BAR_ORIGIN = "2rem"; // 0% is a circle as wide as the bar is tall (see barPos)

interface Column {
  id: string;
  name: string;
  isMe: boolean;
  values: Partial<Record<Metric, number>>;
  /** conversion into stage i from stage i-1, keyed by the lower stage */
  conv: Partial<Record<Metric, number>>;
  /** Likely ranges, only for values on under 200 people (keyed like values / conv). */
  ranges: Partial<Record<Metric, Range>>;
  convRanges: Partial<Record<Metric, Range>>;
  indicator?: Indicator;
}
interface Range { ci: [number, number]; people: number }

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

  const end = p.end_period;
  const columns: Column[] = BRANDS.filter((b) => state.brands.includes(b.id)).map((b) => {
    const pts = funnel.data?.filter((i) => i.brand_id === b.id && i.period === end) ?? [];
    const rates = conv.data?.filter((c) => c.brand_id === b.id) ?? [];
    return {
      id: b.id,
      name: b.name,
      isMe: "is_account_brand" in b,
      values: Object.fromEntries(pts.map((x) => [x.metric, x.value.percent])),
      conv: Object.fromEntries(rates.map((r) => [r.metric.split("-")[1], r.value.conversion_rate])),
      ranges: Object.fromEntries(pts.filter((x) => isWeak(x.sample)).map((x) => [x.metric, { ci: x.precision.ci, people: x.sample.size }])),
      convRanges: Object.fromEntries(rates.filter((r) => isWeak(r.base_sample)).map((r) => [r.metric.split("-")[1], { ci: r.precision.ci, people: r.base_sample.size }])),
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
      conv: Object.fromEntries(METRICS.slice(1).map((m, i) => [m, values[METRICS[i]] > 0 ? values[m] / values[METRICS[i]] : 0])),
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
      <h2 className="text-xl font-semibold">{columns.find((c) => c.isMe)?.name ?? "Selected brands"} vs Competitor Brands</h2>
      <p className="mt-1 text-[11px] text-ink-soft">
        Filtered by: {[period, demographics, CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name].join("  |  ")}
      </p>

      <div ref={ref} className="mt-6 space-y-10">
        {chunks.map((chunk, ci) => (
          <Board key={ci} chunk={chunk} cols={cols} labelW={labelW} />
        ))}
      </div>
      <p className="mt-6 text-[11px] text-ink-soft">
        Left: share of category buyers at each stage. Right: the share of the stage above who reach the next. Soft bar ends and dashed rates are based on under 200 people: hover for the likely range.
      </p>
    </section>
  );
}

function Board({ chunk, cols, labelW }: { chunk: Column[]; cols: number; labelW: number }) {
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
          <Row key={m} metric={m} index={i} chunk={chunk} />
        ))}
      </div>
    </div>
  );
}

function Row({ metric, index, chunk }: { metric: Metric; index: number; chunk: Column[] }) {
  const last = index === METRICS.length - 1;
  return (
    <>
      <div className="flex min-w-0 items-center pl-3 pr-2 text-[13px] text-ink sm:pl-4 sm:text-[15px]" style={{ height: ROW }}>{METRIC_LABEL[metric]}</div>
      {chunk.map((c) => {
        const v = c.values[metric];
        const next = last ? undefined : c.conv[METRICS[index + 1]];
        const range = c.ranges[metric];
        const nextRange = last ? undefined : c.convRanges[METRICS[index + 1]];
        const track = (
          <div className="relative h-8 min-w-0 flex-1 rounded-full bg-white/40">
            {v !== undefined && (
              <div
                className={`h-8 rounded-full`}
                style={{ width: barPos(v, BAR_ORIGIN), background: SHADE[index], opacity: v === 0 ? 0.15 : 1 }}
                title={range ? undefined : `${METRIC_LABEL[metric]}: ${pct(v, 1)}`}
              />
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
            <Rail first={index === 0} last={last} next={next} range={nextRange} label={last ? "" : `${METRIC_LABEL[metric]} → ${METRIC_LABEL[METRICS[index + 1]]}`} />
          </div>
        );
      })}
    </>
  );
}

/** Right-hand rail: a dot per stage, joined by a line, with the conversion pill between stages. */
function Rail({ first, last, next, label, range }: { first: boolean; last: boolean; next?: number; label: string; range?: Range }) {
  const chip = "rounded-full border bg-lavender-50 px-1.5 py-px text-[11px] tabular-nums text-ink";
  return (
    <div className="relative h-full w-12 shrink-0" aria-hidden={last}>
      {!first && <div className="absolute left-1/2 top-0 h-1/2 w-px -translate-x-1/2 bg-ink/30" />}
      {!last && <div className="absolute bottom-0 left-1/2 top-1/2 w-px -translate-x-1/2 bg-ink/30" />}
      {!first && (
        <svg className="absolute left-1/2 top-[calc(50%-11px)] -translate-x-1/2 text-ink/50" width="8" height="6" viewBox="0 0 8 6" aria-hidden>
          <path d="M1 1l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      )}
      <div className="absolute left-1/2 top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink/60" />
      {!last && next !== undefined && (range ? (
        <HoverCard className="absolute bottom-0 left-1/2 z-10 -translate-x-1/2 translate-y-1/2 outline-none" card={<LikelyCard title={label} value={next} ci={range.ci} people={range.people} />}>
          <span className={`${chip} block border-dashed border-ink/40`}>{pct(next)}</span>
        </HoverCard>
      ) : (
        <span className={`absolute bottom-0 left-1/2 z-10 -translate-x-1/2 translate-y-1/2 border-lavender-300 ${chip}`} title={`Conversion ${label}`}>
          {pct(next)}
        </span>
      ))}
    </div>
  );
}
