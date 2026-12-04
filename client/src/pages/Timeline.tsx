// Funnel → Timeline, laid out like Tracksuit's: "Show trends for: <metric>" above the filters,
// an "<Metric> over time" card, value pills at the start and end of each highlighted line with a
// change badge (filled = statistically significant), and a legend you click to highlight brands.
// Diamonds along the bottom mark market events for highlighted brands: solid for logged or kept
// ones, dashed for web-found campaigns still waiting for review (see CampaignFinder below the chart).
import { useEffect, useMemo, useState } from "react";
import { BRANDS, CATEGORY_VIEW, METRICS, METRIC_LABEL, WAVES, waveLabel, type Metric } from "../../../lib/domain.ts";
import { api, labs, pct, type FunnelItem } from "../api.ts";
import { CampaignFinder, kindLabel } from "../components/CampaignFinder.tsx";
import { FilterBar } from "../components/FilterBar.tsx";
import { MenuItem, MenuLabel, TitleDropdown } from "../components/Menu.tsx";
import { ReliabilityMeter } from "../components/ReliabilityMeter.tsx";
import { toFilterStrings, useHashParam, useView, whyQuestion } from "../state.ts";
import { askAi, useAsync } from "../useAsync.ts";

const W = 820;
const H = 380;
const PAD = { l: 92, r: 128, t: 18, b: 40 };
const PILL_H = 20;
const colorOf = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";

/** A diamond on the chart: a market event, or a web-found campaign waiting for review. */
interface Mark { key: string; wave: number; brand_id: string; brand_name: string; kind: string; label: string; status: "logged" | "web" | "pending" }
const MARK_SOURCE: Record<Mark["status"], string> = {
  logged: "Logged by your team",
  web: "Found on the web, kept by your team",
  pending: "Found on the web: review it below the chart",
};

/** Spreads labels that would overlap (same y) so each stays readable, keeping their order. */
function spread(ys: { id: string; y: number }[], gap = PILL_H + 4) {
  const sorted = [...ys].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) sorted[i].y = Math.max(sorted[i].y, sorted[i - 1].y + gap);
  return new Map(sorted.map((s) => [s.id, s.y]));
}

function ChangeBadge({ x, y, change, onExplain }: { x: number; y: number; change: NonNullable<FunnelItem["change"]>; onExplain?: () => void }) {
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

function LineChart({ items, waves, selected, smoothing, onExplain, marks = [], onMark }: {
  items: FunnelItem[]; waves: number[]; selected: string[]; smoothing: number; onExplain: (i: FunnelItem) => void;
  marks?: Mark[]; onMark?: (m: { mark: Mark; left: number; top: number } | null) => void;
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

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Metric over time by brand" onMouseLeave={() => setHover(null)}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l - 28} x2={PAD.l - 24} y1={y(t)} y2={y(t)} stroke="#3b2f5c" />
          <text x={PAD.l - 32} y={y(t) + 3} textAnchor="end" className="fill-ink-soft text-[10px]">{Math.round(t * 100)}%</text>
        </g>
      ))}
      <line x1={PAD.l - 24} x2={PAD.l - 24} y1={y(1)} y2={y(0)} stroke="#3b2f5c" />
      <line x1={PAD.l - 24} x2={W - PAD.r + 8} y1={y(0)} y2={y(0)} stroke="#3b2f5c" />
      {waves.map((w) => (
        <g key={w} onMouseEnter={() => setHover(w)}>
          <rect x={x(w) - 22} y={PAD.t} width={44} height={H - PAD.t - PAD.b} fill="transparent" />
          <line x1={x(w)} x2={x(w)} y1={y(0)} y2={y(0) + 4} stroke="#3b2f5c" />
          <text x={x(w)} y={y(0) + 16} textAnchor="middle" className="fill-ink-soft text-[10px]">{waveLabel(w)}</text>
        </g>
      ))}
      {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={y(0)} stroke="#b9aae6" strokeDasharray="3 3" />}

      {/* Unselected brands first (thin), selected on top (thicker, with dots). */}
      {[...byBrand].sort(([a], [b]) => Number(sel.includes(a)) - Number(sel.includes(b))).map(([brand, pts]) => {
        const on = sel.includes(brand);
        const color = colorOf(brand);
        const d = pts.map((p, i) => `${i ? "L" : "M"}${x(WAVES.indexOf(p.period))},${y(p.value.percent)}`).join(" ");
        return (
          <g key={brand} opacity={on ? 1 : 0.55}>
            <path d={d} fill="none" stroke={color} strokeWidth={on ? 2.6 : 1.6} />
            {on && pts.map((p) => <circle key={p.period} cx={x(WAVES.indexOf(p.period))} cy={y(p.value.percent)} r="3.5" fill={color} />)}
            {hover !== null && pts.filter((p) => WAVES.indexOf(p.period) === hover).map((p) => (
              <g key={p.period}>
                <circle cx={x(hover)} cy={y(p.value.percent)} r="4" fill="white" stroke={color} strokeWidth="2" />
                {on && <text x={x(hover) + 7} y={y(p.value.percent) - 7} className="fill-ink text-[10px] font-semibold">{pct(p.value.percent)}</text>}
              </g>
            ))}
          </g>
        );
      })}

      {/* Market events for highlighted brands, stacked upwards from the axis. */}
      {waves.flatMap((w) =>
        marks.filter((m) => m.wave === w && sel.includes(m.brand_id)).map((m, i) => {
          const cx = x(w);
          const cy = y(0) - 9 - i * 13;
          const color = colorOf(m.brand_id);
          return (
            <g
              key={m.key}
              transform={`translate(${cx},${cy}) rotate(45)`}
              className="cursor-default"
              onMouseEnter={() => onMark?.({ mark: m, left: (cx / W) * 100, top: (cy / H) * 100 })}
              onMouseLeave={() => onMark?.(null)}
              aria-label={`${m.brand_name}: ${m.label}`}
            >
              <rect x={-8} y={-8} width={16} height={16} fill="transparent" />
              <rect
                x={-4.5} y={-4.5} width={9} height={9} rx={1.5}
                fill={m.status === "pending" ? "#fbf9f5" : color}
                stroke={m.status === "pending" ? color : "#fbf9f5"}
                strokeWidth={1.5}
                strokeDasharray={m.status === "pending" ? "2 1.5" : undefined}
              />
            </g>
          );
        }),
      )}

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
                {b.change && <ChangeBadge x={38} y={0} change={b.change} onExplain={() => onExplain(b)} />}
              </g>
            )}
          </g>
        );
      })}
      <text x={(W - PAD.r + PAD.l) / 2} y={H - 2} textAnchor="middle" className="fill-ink-soft text-[11px] underline decoration-dotted">
        {smoothing === 1 ? "Monthly" : `${smoothing}-month rolling average`}
      </text>
    </svg>
  );
}

export function Timeline() {
  const { state } = useView();
  const [metric, setMetric] = useState<Metric>("PROMPTED_AWARENESS");
  const [picked, setPicked] = useState<string[]>([CATEGORY_VIEW.account_brand_id]);
  // Links from Ask AI: #/funnel/timeline?metric=CONSIDERATION&brand=cerave
  const metricParam = useHashParam("metric");
  const brandParam = useHashParam("brand");
  useEffect(() => {
    if (metricParam && (METRICS as readonly string[]).includes(metricParam)) setMetric(metricParam as Metric);
  }, [metricParam]);
  useEffect(() => {
    if (brandParam && BRANDS.some((b) => b.id === brandParam)) setPicked((p) => (p.includes(brandParam) ? p : [...p, brandParam]));
  }, [brandParam]);
  const explain = (i: FunnelItem) => i.change && askAi(whyQuestion(i.brand_name, METRIC_LABEL[metric], i.change.diff, state.smoothing));
  const firstWave = Math.min(state.smoothing - 1, state.endWave);
  const series = useAsync(
    () =>
      api.funnel(state.viewId, {
        start_period: WAVES[firstWave], end_period: WAVES[state.endWave], smoothing: `${state.smoothing}mo`,
        filters: toFilterStrings(state.filters), brand_ids: state.brands, metrics: [metric], minimum_indicator: "INSUFFICIENT",
      }),
    [state.viewId, state.endWave, state.smoothing, JSON.stringify(state.filters), state.brands.join(), metric],
  );
  const waves = Array.from({ length: state.endWave - firstWave + 1 }, (_, i) => firstWave + i);
  // Market events and web-found campaigns; `rev` reloads them after a search or a review.
  const [rev, setRev] = useState(0);
  const events = useAsync(() => labs.events(state.viewId), [state.viewId, rev]);
  const pending = useAsync(() => labs.campaignSuggestions(state.viewId), [state.viewId, rev]);
  const marks: Mark[] = [
    ...(events.data ?? []).map((e) => ({ key: `e${e.id}`, wave: WAVES.indexOf(e.period), brand_id: e.brand_id, brand_name: e.brand_name, kind: e.kind, label: e.label, status: e.source })),
    ...(pending.data ?? []).map((s) => ({ key: `s${s.id}`, wave: WAVES.indexOf(s.period), brand_id: s.brand_id, brand_name: s.brand_name, kind: s.kind, label: `${s.label} (${s.retailer})`, status: "pending" as const })),
  ];
  const [markHover, setMarkHover] = useState<{ mark: Mark; left: number; top: number } | null>(null);
  const latest = (series.data ?? []).filter((i) => i.period === WAVES[state.endWave]).sort((a, b) => b.value.percent - a.value.percent);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const f = toFilterStrings(state.filters).map((s) => s.split(":")[1]);
  const filteredBy = [`${waveLabel(Math.max(0, state.endWave - state.smoothing + 1))} — ${waveLabel(state.endWave)}`, f.length ? f.join(", ") : "All demographics", CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name];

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
      <FilterBar right={<ReliabilityMeter />} />

      <section className="rounded-3xl bg-lavender-100 p-4 sm:p-6">
        <h2 className="mb-4 text-lg">{METRIC_LABEL[metric]} over time</h2>
        <div className="rounded-2xl bg-[#fbf9f5] p-4 sm:p-5">
          <p className="mb-3 text-[11px] text-ink-soft">Filtered by: {filteredBy.join("  |  ")}</p>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_230px]">
            <div className="relative">
              <LineChart items={series.data ?? []} waves={waves} selected={picked} smoothing={state.smoothing} onExplain={explain} marks={marks} onMark={setMarkHover} />
              {markHover && <MarkCard {...markHover} />}
            </div>
            <div>
              <ul className="space-y-1.5">
                {latest.map((i) => {
                  const on = picked.includes(i.brand_id);
                  const sig = i.change?.is_significant;
                  return (
                    <li key={i.brand_id} className={`flex items-center rounded-full transition ${on ? "bg-lavender-100" : "bg-white hover:bg-lavender-50"}`}>
                      <button type="button" onClick={() => toggle(i.brand_id)} aria-pressed={on} className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left text-sm">
                        <span className="size-3 shrink-0 rounded-full" style={{ background: colorOf(i.brand_id) }} />
                        <span className="w-9 shrink-0 text-[13px] font-semibold tabular-nums">{pct(i.value.percent)}</span>
                        <span className="min-w-0 flex-1 truncate">{i.brand_name}</span>
                      </button>
                      {sig && i.change && (
                        <button
                          type="button"
                          onClick={() => explain(i)}
                          title="A statistically significant change. Ask AI why."
                          className={`mr-1 shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold hover:bg-lavender-50 ${i.change.diff < 0 ? "text-red-ok" : "text-mint-600"}`}
                        >
                          {i.change.diff < 0 ? "▼" : "▲"}{Math.round(Math.abs(i.change.diff) * 100)} Why?
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="mt-2 flex items-start gap-2 px-1 text-[11px] leading-snug text-ink-soft">
                <svg viewBox="0 0 12 12" className="mt-0.5 size-3 shrink-0" aria-hidden><rect x="2.5" y="2.5" width="7" height="7" rx="1" transform="rotate(45 6 6)" fill="#6b6185" /></svg>
                Diamonds mark campaigns and promotions for highlighted brands; dashed ones are web finds waiting for review. Hover one for details.
              </p>
              <p className="mt-3 px-1 text-[11px] leading-snug text-ink-soft">
                Click a brand to show its values. Filled arrows mark a statistically significant change against the previous {state.smoothing} months; click one, or "Why?", to ask AI what drove it.
              </p>
            </div>
          </div>
        </div>
      </section>

      <CampaignFinder
        viewId={state.viewId}
        pending={pending.data ?? []}
        onSearched={(id) => setPicked((p) => (p.includes(id) ? p : [...p, id]))}
        onChanged={() => setRev((r) => r + 1)}
      />
    </div>
  );
}

/** Hover card for an event diamond. */
function MarkCard({ mark, left, top }: { mark: Mark; left: number; top: number }) {
  const flip = left > 60;
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-20 w-64 -translate-y-full rounded-xl bg-white p-3 text-xs shadow-lg ring-1 ring-[#e6e0f0]"
      style={{ top: `calc(${top}% - 10px)`, ...(flip ? { right: `${100 - left - 2}%` } : { left: `${left - 2}%` }) }}
    >
      <p className="mb-1 flex items-center gap-1.5 font-semibold">
        <span className="size-2.5 rounded-full" style={{ background: colorOf(mark.brand_id) }} />
        {mark.brand_name} · {waveLabel(mark.wave)}
      </p>
      <p className="text-sm leading-snug">{mark.label}</p>
      <p className="mt-1.5 text-[11px] text-ink-soft">{kindLabel(mark.kind)} · {MARK_SOURCE[mark.status]}</p>
    </div>
  );
}
