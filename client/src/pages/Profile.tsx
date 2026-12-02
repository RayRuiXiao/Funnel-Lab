import { useState } from "react";
import { CATEGORY_VIEW, METRICS, METRIC_LABEL, brandName, type Metric } from "../../../lib/domain.ts";
import { api2, pct, type ProfileItem } from "../api.ts";
import { periodOf, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const shortValue = (v: string) => v.replace(" years", "").replace("Less than ", "< ").replace(" and above", "+");

function GroupedBars({ title, rows }: { title: string; rows: ProfileItem[] }) {
  const max = Math.max(0.05, ...rows.flatMap((r) => [r.composition.brand_share, r.composition.category_share]));
  return (
    <div className="rounded-xl bg-white p-4">
      <h3 className="mb-3 text-center text-sm font-semibold">{title}</h3>
      <div className="flex h-44 items-end justify-around gap-2">
        {rows.map((r) => (
          <div key={r.demographic.value} className="flex min-w-0 flex-1 flex-col items-center">
            <div className="flex h-36 w-full items-end justify-center gap-1">
              {[
                { v: r.composition.category_share, c: "bg-mint-300", t: "text-[#2f6b45]" },
                { v: r.composition.brand_share, c: "bg-lavender-500", t: "text-white" },
              ].map((bar, i) => (
                <div
                  key={i}
                  className={`flex w-1/2 max-w-12 items-end justify-center rounded-lg pb-1 text-[10px] font-semibold ${bar.c} ${bar.t}`}
                  style={{ height: `${Math.max((bar.v / max) * 100, 12)}%` }}
                >
                  {pct(bar.v)}
                </div>
              ))}
            </div>
            <span className="mt-1 text-center text-[10px] leading-tight text-ink-soft">{shortValue(r.demographic.value)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Profile() {
  const { state } = useView();
  const [metric, setMetric] = useState<Metric>("PROMPTED_AWARENESS");
  const brand = CATEGORY_VIEW.account_brand_id;
  const data = useAsync(() => api2.profile(state.viewId, { ...periodOf(state), metric }), [state.viewId, state.endWave, state.smoothing, metric]);
  const rows = data.data ?? [];

  // Key takeaway: the slices where the brand's audience over-indexes most vs the category.
  const skew = [...rows]
    .map((r) => ({ r, idx: r.composition.category_share ? r.composition.brand_share / r.composition.category_share : 1 }))
    .filter((x) => x.r.composition.brand_share > 0.08)
    .sort((a, b) => b.idx - a.idx)
    .slice(0, 2);

  return (
    <section className="rounded-2xl bg-lavender-100 p-5">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">Who are {brandName(brand)}'s</h2>
        <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)} className="rounded-md bg-transparent text-lg font-semibold text-lavender-700">
          {METRICS.map((m) => <option key={m} value={m}>{METRIC_LABEL[m].toLowerCase()}</option>)}
        </select>
        <h2 className="text-lg font-semibold">people, vs the category?</h2>
      </div>
      <p className="mb-4 text-xs text-ink-soft">Profile shows every demographic slice at once, so it has no demographic filter (same as the API).</p>

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="rounded-xl bg-lavender-50 p-4">
          <p className="text-[10px] font-semibold tracking-widest text-ink-soft">KEY TAKEAWAY</p>
          {skew.length > 0 ? (
            <>
              <p className="mt-2 font-semibold">
                {brandName(brand)} skews towards {skew.map((s) => (s.r.demographic.name === "Region" ? s.r.demographic.value : s.r.demographic.value.toLowerCase())).join(" and ")}.
              </p>
              <p className="mt-2 text-sm text-ink-soft">
                {skew.map((s) => `${pct(s.r.composition.brand_share)} of its ${METRIC_LABEL[metric].toLowerCase()} base vs ${pct(s.r.composition.category_share)} of the category (${s.r.demographic.value})`).join("; ")}.
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-ink-soft">Loading…</p>
          )}
          <div className="mt-4 flex gap-4 text-xs">
            <span className="flex items-center gap-1"><span className="size-2.5 rounded-full bg-mint-300" /> Category</span>
            <span className="flex items-center gap-1"><span className="size-2.5 rounded-full bg-lavender-500" /> {brandName(brand)}</span>
          </div>
        </div>
        {(["Gender", "Age", "Household income", "Region"] as const).map((d) => (
          <div key={d} className={{ Gender: "lg:col-span-2", Age: "lg:col-span-2", "Household income": "", Region: "lg:col-span-3" }[d]}>
            <GroupedBars title={d} rows={rows.filter((r) => r.demographic.name === d)} />
          </div>
        ))}
      </div>
    </section>
  );
}
