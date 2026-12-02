import { useMemo, useState } from "react";
import { BRANDS, METRICS, METRIC_LABEL, WAVES, waveLabel, type Metric } from "../../../lib/domain.ts";
import { api, pct, type FunnelItem } from "../api.ts";
import { toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const W = 760;
const H = 340;
const PAD = { l: 44, r: 70, t: 16, b: 34 };

function LineChart({ items, waves, highlight }: { items: FunnelItem[]; waves: number[]; highlight: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const byBrand = useMemo(() => {
    const m = new Map<string, FunnelItem[]>();
    for (const i of items) m.set(i.brand_id, [...(m.get(i.brand_id) ?? []), i]);
    return m;
  }, [items]);
  const maxV = Math.min(1, Math.ceil((Math.max(0.1, ...items.map((i) => i.value.percent)) + 0.05) * 10) / 10);
  const x = (w: number) => PAD.l + ((w - waves[0]) / Math.max(1, waves.at(-1)! - waves[0])) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / maxV) * (H - PAD.t - PAD.b);
  const ticks = Array.from({ length: Math.round(maxV * 10) + 1 }, (_, i) => i / 10);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Metric over time by brand" onMouseLeave={() => setHover(null)}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="#ece8f6" />
          <text x={PAD.l - 8} y={y(t) + 3} textAnchor="end" className="fill-ink-soft text-[10px]">{Math.round(t * 100)}%</text>
        </g>
      ))}
      {waves.map((w) => (
        <g key={w} onMouseEnter={() => setHover(w)}>
          <rect x={x(w) - 20} y={PAD.t} width={40} height={H - PAD.t - PAD.b} fill="transparent" />
          <text x={x(w)} y={H - 12} textAnchor="middle" className="fill-ink-soft text-[10px]">{waveLabel(w)}</text>
        </g>
      ))}
      {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} stroke="#b9aae6" strokeDasharray="3 3" />}
      {[...byBrand].map(([brand, pts]) => {
        const color = BRANDS.find((b) => b.id === brand)?.color ?? "#999";
        const isHi = brand === highlight;
        const d = pts.map((p, i) => `${i ? "L" : "M"}${x(WAVES.indexOf(p.period))},${y(p.value.percent)}`).join(" ");
        return (
          <g key={brand} opacity={isHi ? 1 : 0.75}>
            <path d={d} fill="none" stroke={color} strokeWidth={isHi ? 3 : 1.8} />
            {isHi && pts.map((p) => <circle key={p.period} cx={x(WAVES.indexOf(p.period))} cy={y(p.value.percent)} r="3.5" fill={color} />)}
            {hover !== null &&
              pts.filter((p) => WAVES.indexOf(p.period) === hover).map((p) => (
                <g key={p.period}>
                  <circle cx={x(hover)} cy={y(p.value.percent)} r="4" fill="white" stroke={color} strokeWidth="2" />
                  <text x={x(hover) + 7} y={y(p.value.percent) - 6} className="fill-ink text-[10px] font-semibold">{pct(p.value.percent)}</text>
                </g>
              ))}
          </g>
        );
      })}
      <text x={(W - PAD.r + PAD.l) / 2} y={H} textAnchor="middle" className="fill-ink-soft text-[10px]">rolling average</text>
    </svg>
  );
}

export function Timeline() {
  const { state } = useView();
  const [metric, setMetric] = useState<Metric>("CONSIDERATION");
  const firstWave = Math.min(state.smoothing - 1, state.endWave);
  const series = useAsync(
    () =>
      api.funnel(state.viewId, {
        start_period: WAVES[firstWave], end_period: WAVES[state.endWave], smoothing: `${state.smoothing}mo`,
        filters: toFilterStrings(state.filters), brand_ids: state.brands, metrics: [metric],
      }),
    [state.viewId, state.endWave, state.smoothing, JSON.stringify(state.filters), state.brands.join(), metric],
  );
  const waves = Array.from({ length: state.endWave - firstWave + 1 }, (_, i) => firstWave + i);
  const latest = (series.data ?? []).filter((i) => i.period === WAVES[state.endWave]).sort((a, b) => b.value.percent - a.value.percent);

  return (
    <section className="rounded-2xl bg-lavender-100 p-5">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-lg font-semibold">Show trends for:</h2>
        <select
          value={metric}
          onChange={(e) => setMetric(e.target.value as Metric)}
          className="rounded-md bg-transparent text-lg font-semibold text-lavender-700 underline decoration-dotted"
        >
          {METRICS.map((m) => <option key={m} value={m}>{METRIC_LABEL[m]}</option>)}
        </select>
      </div>
      <div className="grid gap-4 rounded-xl bg-white p-4 lg:grid-cols-[1fr_220px]">
        <LineChart items={series.data ?? []} waves={waves} highlight="la-roche-posay" />
        <ul className="space-y-1.5 text-sm">
          {latest.map((i) => {
            const color = BRANDS.find((b) => b.id === i.brand_id)?.color;
            const ch = i.change;
            return (
              <li key={i.brand_id} className={`flex items-center gap-2 rounded-lg px-2 py-1 ${i.is_account_brand ? "bg-lavender-50 font-semibold" : ""}`}>
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
                <span className="w-9 tabular-nums">{pct(i.value.percent)}</span>
                <span className="flex-1 truncate">{i.brand_name}</span>
                {ch && (
                  <span
                    title={ch.is_significant ? `Significant change vs ${ch.vs_period} (p = ${ch.p_value.toPrecision(2)})` : "Not statistically significant"}
                    className={`rounded-full px-1.5 text-[11px] tabular-nums ${
                      !ch.is_significant ? "bg-gray-100 text-gray-500" : ch.diff > 0 ? "bg-mint-100 text-mint-600" : "bg-red-100 text-red-ok"
                    }`}
                  >
                    {ch.diff > 0 ? "▲" : "▼"}{Math.abs(ch.diff * 100).toFixed(0)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <p className="mt-2 text-[11px] text-ink-soft">
        Change badges compare the latest period with the previous non-overlapping period. Coloured = statistically significant; grey = within normal variation.
      </p>
    </section>
  );
}
