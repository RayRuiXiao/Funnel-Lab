import { FlaskConical } from "lucide-react";
import { METRIC_LABEL, METRICS, waveLabel, WAVES } from "../../lib/domain.ts";
import { api, pct } from "./api.ts";
import { IndicatorBadge } from "./components/IndicatorBadge.tsx";
import { useAsync } from "./useAsync.ts";

export function App() {
  const views = useAsync(() => api.categoryViews(), []);
  const view = views.data?.[0];
  const meta = useAsync(() => (view ? api.metadata(view.id) : Promise.resolve(undefined)), [view?.id]);
  const latest = WAVES[WAVES.length - 1];
  const funnel = useAsync(
    () => (view ? api.funnel(view.id, { start_period: latest, end_period: latest, brand_ids: [view.brand.id] }) : Promise.resolve([])),
    [view?.id],
  );

  return (
    <div className="min-h-screen">
      <header className="bg-header text-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <FlaskConical className="size-5" aria-hidden /> Funnel Lab
          </div>
          {view && (
            <div className="text-right text-xs leading-tight">
              <div className="font-semibold">{view.brand.name}</div>
              <div className="opacity-80">
                {view.category.name}, {view.geography.name}
              </div>
            </div>
          )}
        </div>
      </header>

      {meta.data && (
        <div className="bg-lavender-100 px-4 py-1.5 text-center text-xs text-ink-soft">{meta.data.notice}</div>
      )}

      <main className="mx-auto max-w-6xl px-4 py-6">
        {views.error && <p className="text-red-ok">Couldn't reach the API: {views.error.message}. Is `npm run dev:api` running?</p>}
        <section className="rounded-2xl bg-lavender-50 p-6">
          <h1 className="text-lg font-semibold">{view ? `${view.brand.name}'s funnel` : "Loading…"}</h1>
          <p className="mb-4 text-xs text-ink-soft">3-month rolling average ending {waveLabel(WAVES.length - 1)}</p>
          <div className="space-y-4">
            {METRICS.map((m) => {
              const pt = funnel.data?.find((i) => i.metric === m);
              return (
                <div key={m}>
                  <div className="mb-1 flex items-center gap-2 text-sm font-medium">
                    {METRIC_LABEL[m]} {pt && <IndicatorBadge indicator={pt.sample.indicator} />}
                  </div>
                  <div className="h-7 rounded-full bg-white">
                    <div
                      className="flex h-7 items-center rounded-full bg-lavender-300 px-3 text-xs font-semibold transition-[width] duration-500"
                      style={{ width: pt ? `${Math.max(pt.value.percent * 100, 8)}%` : "8%" }}
                    >
                      {pt ? pct(pt.value.percent) : "…"}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
