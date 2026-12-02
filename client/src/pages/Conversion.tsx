import { Fragment } from "react";
import { BRANDS, METRICS, METRIC_LABEL } from "../../../lib/domain.ts";
import { api, api2, pct } from "../api.ts";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const SHADE = ["#c9bdf0", "#a898e0", "#7d6bc4", "#4f3f8a"];

export function Conversion() {
  const { state } = useView();
  const p = { ...periodOf(state), smoothing: `${state.smoothing}mo`, filters: toFilterStrings(state.filters) };
  const deps = [state.viewId, state.endWave, state.smoothing, JSON.stringify(state.filters), state.brands.join()];
  const funnel = useAsync(() => api.funnel(state.viewId, { ...p, brand_ids: state.brands, minimum_indicator: "INSUFFICIENT" }), deps);
  const conv = useAsync(() => api2.conversion(state.viewId, p), deps);
  const end = periodOf(state).end_period;
  const brands = BRANDS.filter((b) => state.brands.includes(b.id));

  return (
    <section className="rounded-2xl bg-lavender-100 p-5">
      <h2 className="text-lg font-semibold">La Roche-Posay vs competitor brands</h2>
      <p className="mb-4 text-xs text-ink-soft">How each brand moves people from one stage to the next. Arrows show the share of the previous stage that converts.</p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {brands.map((b) => {
          const pts = funnel.data?.filter((i) => i.brand_id === b.id && i.period === end) ?? [];
          const rates = conv.data?.filter((c) => c.brand_id === b.id) ?? [];
          const isMe = "is_account_brand" in b;
          return (
            <div key={b.id} className={`rounded-xl bg-white p-3 ${isMe ? "ring-2 ring-lavender-500" : ""}`}>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-semibold">{b.name}</span>
                {pts[0] && <IndicatorBadge indicator={pts[0].sample.indicator} />}
              </div>
              {METRICS.map((m, i) => {
                const pt = pts.find((x) => x.metric === m);
                const rate = i > 0 ? rates.find((r) => r.metric === `${METRICS[i - 1]}-${m}`) : undefined;
                return (
                  <Fragment key={m}>
                    {rate && (
                      <div className="my-0.5 text-right text-[10px] tabular-nums text-ink-soft">↓ {pct(rate.value.conversion_rate)}</div>
                    )}
                    <div className="flex items-center gap-2">
                      <span className="w-20 shrink-0 text-[11px] text-ink-soft">{METRIC_LABEL[m]}</span>
                      <div className="h-4 flex-1 rounded-full bg-lavender-50">
                        <div className="h-4 rounded-full" style={{ width: `${(pt?.value.percent ?? 0) * 100}%`, background: SHADE[i] }} />
                      </div>
                      <span className="w-9 text-right text-xs tabular-nums">{pt ? pct(pt.value.percent) : "–"}</span>
                    </div>
                  </Fragment>
                );
              })}
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[11px] text-ink-soft">Conversion rates are within the previous stage (e.g. % of aware people who consider), not % of the category.</p>
    </section>
  );
}
