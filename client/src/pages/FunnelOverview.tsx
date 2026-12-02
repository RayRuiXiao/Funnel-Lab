import { CATEGORY_VIEW, METRICS, METRIC_LABEL, brandName } from "../../../lib/domain.ts";
import { api, pct } from "../api.ts";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const fmtPeople = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`);

function Donut({ value }: { value: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 140 140" className="size-40" role="img" aria-label={`Category penetration ${pct(value)}`}>
      <circle cx="70" cy="70" r={r} fill="none" stroke="#bfe5c8" strokeWidth="18" />
      <circle
        cx="70" cy="70" r={r} fill="none" stroke="#2f6b45" strokeWidth="18" strokeLinecap="round"
        strokeDasharray={`${c * value} ${c}`} transform="rotate(-90 70 70)"
      />
      <circle cx="70" cy="70" r="38" fill="#5fae78" />
      <text x="70" y="70" textAnchor="middle" className="fill-white text-[20px] font-bold">{pct(value)}</text>
      <text x="70" y="86" textAnchor="middle" className="fill-white text-[8px]">Category</text>
      <text x="70" y="96" textAnchor="middle" className="fill-white text-[8px]">penetration</text>
    </svg>
  );
}

export function FunnelOverview() {
  const { state } = useView();
  const brand = CATEGORY_VIEW.account_brand_id;
  const funnel = useAsync(
    () => api.funnel(state.viewId, { ...periodOf(state), smoothing: `${state.smoothing}mo`, filters: toFilterStrings(state.filters), brand_ids: [brand], minimum_indicator: "INSUFFICIENT" }),
    [state.viewId, state.endWave, state.smoothing, JSON.stringify(state.filters)],
  );
  const latest = funnel.data?.filter((i) => i.period === periodOf(state).end_period) ?? [];

  return (
    <div className="grid gap-4 md:grid-cols-[1.6fr_1fr]">
      <section className="rounded-2xl bg-lavender-100 p-6">
        <h2 className="mb-5 text-lg font-semibold">{brandName(brand)}'s funnel</h2>
        <div className="space-y-5">
          {METRICS.map((m) => {
            const pt = latest.find((i) => i.metric === m);
            return (
              <div key={m}>
                <div className="mb-1.5 flex items-center gap-2 text-sm font-medium">
                  {METRIC_LABEL[m]}
                  {pt && <IndicatorBadge indicator={pt.sample.indicator} />}
                  {pt?.change?.is_significant && (
                    <span className={`text-xs font-semibold ${pt.change.diff > 0 ? "text-mint-600" : "text-red-ok"}`}>
                      {pt.change.diff > 0 ? "▲" : "▼"} {Math.abs(pt.change.diff * 100).toFixed(1)} pts
                    </span>
                  )}
                </div>
                <div className="relative h-8 rounded-full bg-white/70">
                  {pt && pt.sample.indicator !== "RELIABLE" && (
                    <div
                      className="absolute inset-y-0 rounded-full bg-lavender-300/50"
                      style={{ left: `${pt.precision.ci[0] * 100}%`, width: `${(pt.precision.ci[1] - pt.precision.ci[0]) * 100}%` }}
                      title="Plausible range (95%)"
                    />
                  )}
                  <div
                    className="relative flex h-8 items-center rounded-full bg-lavender-500 px-3 text-xs font-semibold text-white transition-[width] duration-500"
                    style={{ width: `${Math.max((pt?.value.percent ?? 0) * 100, 7)}%` }}
                  >
                    {pt ? pct(pt.value.percent) : "…"}
                  </div>
                </div>
                {pt && pt.sample.indicator !== "RELIABLE" && (
                  <p className="mt-1 text-[11px] text-ink-soft">Realistically {pct(pt.precision.ci[0])}–{pct(pt.precision.ci[1])}</p>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-5 text-[11px] text-ink-soft">▲▼ only appear when the change vs the previous period is statistically significant.</p>
      </section>

      <section className="flex flex-col items-center rounded-2xl bg-mint-100 p-6 text-center">
        <h2 className="self-start text-lg font-semibold">{CATEGORY_VIEW.category.name}</h2>
        <p className="mb-4 self-start text-xs text-ink-soft">{CATEGORY_VIEW.geography.name} market</p>
        <p className="text-xs">People in your category</p>
        <p className="mb-3 rounded-full bg-[#2f6b45] px-4 py-1 text-xl font-bold text-white">
          {fmtPeople(CATEGORY_VIEW.adults * CATEGORY_VIEW.penetration)}
        </p>
        <Donut value={CATEGORY_VIEW.penetration} />
        <p className="mt-3 text-xs">Total adults in {CATEGORY_VIEW.geography.name}</p>
        <p className="rounded-full bg-mint-300 px-4 py-1 text-xl font-bold text-[#2f6b45]">{fmtPeople(CATEGORY_VIEW.adults)}</p>
      </section>
    </div>
  );
}
