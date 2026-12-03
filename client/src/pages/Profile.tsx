// Category profile, laid out like Tracksuit's "Comparing category breakdowns": who a brand's
// audience (aware / considering / …) is, by gender, age, region and income, side by side with a
// comparison: the whole category (default), the competitor average, or any other brand.
// Brands whose audience is too small to read are disabled, as in Tracksuit.
import { ChevronDown, Copy } from "lucide-react";
import { useState } from "react";
import { BRANDS, CATEGORY_VIEW, DIMENSION_NAMES, METRICS, METRIC_LABEL, brandName, waveLabel, type Dimension, type Metric } from "../../../lib/domain.ts";
import { api2, type ProfileItem } from "../api.ts";
import { Dropdown } from "../components/FilterBar.tsx";
import { periodOf, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const AUDIENCE: Record<Metric, string> = {
  PROMPTED_AWARENESS: "are aware of",
  CONSIDERATION: "would consider",
  INVESTIGATION: "have looked into",
  USAGE: "use",
  PREFERENCE: "prefer",
};
const MIN_AUDIENCE = 100; // respondents; below this a brand's profile is too thin to read (INSUFFICIENT)
const CATEGORY = "category";
const COMPETITORS = "competitor-average";
const whole = (x: number) => `${Math.round(x * 100)}%`;
const lowerValue = (d: Dimension, v: string) => (d === "Region" ? v : d === "Gender" ? v.toLowerCase() : `those ${d === "Age" ? "aged" : "earning"} ${v}`);

type Shares = Record<string, number>; // "Dimension:Value" → share of the audience
interface Series { id: string; name: string; shares: Shares; audience: number }

/** Each brand's audience profile, plus the category and the competitor average. */
function buildSeries(rows: ProfileItem[]): Series[] {
  const byBrand = new Map<string, ProfileItem[]>();
  for (const r of rows) byBrand.set(r.brand_id, [...(byBrand.get(r.brand_id) ?? []), r]);
  const key = (r: ProfileItem) => `${r.demographic.name}:${r.demographic.value}`;
  const brands: Series[] = [...byBrand].map(([id, rs]) => ({
    id,
    name: brandName(id),
    shares: Object.fromEntries(rs.map((r) => [key(r), r.composition.brand_share])),
    // People in this brand's audience: share of each gender slice who are in it × slice size.
    audience: Math.round(rs.filter((r) => r.demographic.name === "Gender").reduce((s, r) => s + r.value.percent * r.sample.size, 0)),
  }));
  const any = rows.filter((r) => r.brand_id === rows[0]?.brand_id);
  const category: Series = { id: CATEGORY, name: "Category", shares: Object.fromEntries(any.map((r) => [key(r), r.composition.category_share])), audience: Infinity };
  const rivals = brands.filter((b) => b.id !== CATEGORY_VIEW.account_brand_id && b.audience >= MIN_AUDIENCE);
  const competitors: Series = {
    id: COMPETITORS,
    name: "Competitor average",
    shares: Object.fromEntries(Object.keys(category.shares).map((k) => [k, rivals.reduce((s, b) => s + (b.shares[k] ?? 0), 0) / Math.max(1, rivals.length)])),
    audience: rivals.reduce((s, b) => s + b.audience, 0),
  };
  return [category, competitors, ...brands];
}

function Options({ series, selected, onPick, close, exclude }: { series: Series[]; selected: string; onPick: (id: string) => void; close: () => void; exclude: string }) {
  return (
    <>
      <p className="mb-1 rounded-lg bg-lavender-50 px-3 py-2 text-[11px] leading-snug text-ink-soft">
        Brands are disabled when too few people are in their audience. Try a longer date range to include more data.
      </p>
      {series.filter((s) => s.id !== exclude).map((s) => {
        const off = s.audience < MIN_AUDIENCE;
        return (
          <button
            key={s.id}
            type="button"
            disabled={off}
            onClick={() => { onPick(s.id); close(); }}
            title={off ? `Only ${s.audience} people: too few to profile` : undefined}
            className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${s.id === selected ? "bg-lavender-100 font-semibold" : "hover:bg-lavender-50"} ${off ? "cursor-not-allowed text-ink-soft/50 hover:bg-transparent" : ""}`}
          >
            {s.name}
          </button>
        );
      })}
    </>
  );
}

function copyChart(title: string, values: readonly string[], a: Series, b: Series, dim: Dimension) {
  const rows = [[title, a.name, b.name], ...values.map((v) => [v, whole(a.shares[`${dim}:${v}`] ?? 0), whole(b.shares[`${dim}:${v}`] ?? 0)])];
  void navigator.clipboard?.writeText(rows.map((r) => r.join("\t")).join("\n"));
}

function BreakdownCard({ dim, values, base, brand, className = "" }: { dim: Dimension; values: readonly string[]; base: Series; brand: Series; className?: string }) {
  const shares = values.flatMap((v) => [base.shares[`${dim}:${v}`] ?? 0, brand.shares[`${dim}:${v}`] ?? 0]);
  const max = Math.max(0.05, ...shares);
  return (
    <div className={`relative min-w-0 rounded-2xl bg-white px-4 pb-4 pt-5 ${className}`}>
      <h3 className="text-center text-base font-medium">{dim}</h3>
      <button
        type="button"
        onClick={() => copyChart(dim, values, base, brand, dim)}
        className="absolute right-4 top-4 rounded-md p-1 text-ink-soft hover:bg-lavender-50 hover:text-ink"
        aria-label={`Copy ${dim} data`}
        title="Copy data"
      >
        <Copy className="size-4" aria-hidden />
      </button>
      {/* Narrow screens: each group keeps a readable width and the chart scrolls sideways. */}
      <div className="mt-4 flex items-end justify-around gap-2 overflow-x-auto pb-1 [scrollbar-width:thin] sm:gap-3">
        {values.map((v) => (
          <div key={v} className="flex min-w-16 flex-1 flex-col items-center">
            <div className="flex h-44 w-full items-end justify-center gap-1">
              {[
                { s: base, bg: "bg-mint-300", text: "text-[#2f6b45]" },
                { s: brand, bg: "bg-lavender-500", text: "text-white" },
              ].map(({ s, bg, text }) => {
                const share = s.shares[`${dim}:${v}`] ?? 0;
                return (
                  <div
                    key={s.id}
                    className={`flex w-1/2 max-w-12 items-end justify-center rounded-xl pb-2 text-[11px] font-semibold tabular-nums ${bg} ${text}`}
                    style={{ height: `${Math.max((share / max) * 100, 16)}%` }}
                    title={`${s.name}: ${whole(share)} ${v}`}
                  >
                    {whole(share)}
                  </div>
                );
              })}
            </div>
            <span className="mt-2 line-clamp-2 text-center text-[11px] leading-tight text-ink-soft">{v}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 flex justify-center gap-5 text-xs">
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-mint-300" />{base.name}</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-lavender-500" />{brand.name}</span>
      </div>
    </div>
  );
}

/** "Skews towards women (69% vs 66%) and Auckland (38% vs 35%)": the biggest over-indexes vs the comparison. */
function KeyTakeaway({ brand, base, metric }: { brand: Series; base: Series; metric: Metric }) {
  const items = DIMENSION_NAMES.flatMap((d) =>
    Object.keys(base.shares)
      .filter((k) => k.startsWith(`${d}:`))
      .map((k) => ({ d, v: k.slice(d.length + 1), mine: brand.shares[k] ?? 0, theirs: base.shares[k] ?? 0 })),
  );
  const skews = items.filter((x) => x.mine >= 0.08).sort((a, b) => b.mine - b.theirs - (a.mine - a.theirs)).slice(0, 2);
  const biggest = DIMENSION_NAMES.map((d) => items.filter((x) => x.d === d).sort((a, b) => b.mine - a.mine)[0]).filter(Boolean);
  const who = brand.id === CATEGORY ? "The category" : `${brand.name}'s audience`;
  return (
    <div className="min-w-0 break-words rounded-2xl bg-white p-5">
      <p className="text-[11px] font-semibold uppercase tracking-widest text-ink-soft">Key takeaway</p>
      {skews.length && skews[0].mine > skews[0].theirs ? (
        <p className="mt-3 text-lg font-medium leading-snug">
          {who} skews towards {skews.map((x) => `${lowerValue(x.d, x.v)} (${whole(x.mine)} vs ${whole(x.theirs)})`).join(", or ")} compared with {base.id === CATEGORY ? "the category" : base.name}.
        </p>
      ) : (
        <p className="mt-3 text-lg font-medium leading-snug">{who} looks much like {base.id === CATEGORY ? "the category" : base.name}.</p>
      )}
      <p className="mt-3 text-sm leading-relaxed text-ink-soft">
        Of people who {AUDIENCE[metric]} {brand.name}, the biggest groups are {biggest.map((x) => `${lowerValue(x.d, x.v)} (${whole(x.mine)})`).join(", ")}.
      </p>
    </div>
  );
}

export function Profile() {
  const { state } = useView();
  const [metric, setMetric] = useState<Metric>("PROMPTED_AWARENESS");
  const [brandId, setBrandId] = useState<string>(CATEGORY_VIEW.account_brand_id);
  const [baseId, setBaseId] = useState<string>(CATEGORY);
  const [focus, setFocus] = useState<Dimension | "all">("all");
  const period = periodOf(state);
  const data = useAsync(
    () => api2.profile(state.viewId, { ...period, metric, brand_ids: JSON.stringify(BRANDS.map((b) => b.id)) }),
    [state.viewId, state.endWave, state.smoothing, metric],
  );
  const series = data.data ? buildSeries(data.data) : [];
  const usable = (id: string) => series.find((s) => s.id === id && s.audience >= MIN_AUDIENCE);
  const brand = usable(brandId) ?? series.find((s) => s.id === CATEGORY_VIEW.account_brand_id);
  const base = (baseId !== brand?.id && usable(baseId)) || series.find((s) => s.id === CATEGORY);
  const dims = focus === "all" ? DIMENSION_NAMES : [focus];
  const values = (d: Dimension) => [...new Set((data.data ?? []).filter((r) => r.demographic.name === d).map((r) => r.demographic.value))];
  const periodLabel = `${waveLabel(Math.max(0, state.endWave - state.smoothing + 1))} — ${waveLabel(state.endWave)}`;
  const brandSeries = series.filter((s) => s.id !== CATEGORY);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-x-2 text-2xl font-medium">
        <span>Comparing category breakdowns for:</span>
        <span className="relative inline-flex items-center text-lavender-500">
          <select
            value={focus}
            onChange={(e) => setFocus(e.target.value as Dimension | "all")}
            className="cursor-pointer appearance-none bg-transparent pr-7 focus:outline-none"
            aria-label="Which breakdown"
          >
            <option value="all">All demographics</option>
            {DIMENSION_NAMES.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-0 size-5" aria-hidden />
        </span>
      </div>

      <div className="flex flex-wrap gap-3">
        <Dropdown label="Metric" value={METRIC_LABEL[metric]} width="w-56">
          {(close) => METRICS.map((m) => (
            <button key={m} type="button" onClick={() => { setMetric(m); close(); }} className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${m === metric ? "bg-lavender-100 font-semibold" : "hover:bg-lavender-50"}`}>
              {METRIC_LABEL[m]}
            </button>
          ))}
        </Dropdown>
        <Dropdown label="Brand" value={brand?.name ?? "…"} width="w-72">
          {(close) => <Options series={brandSeries} selected={brand?.id ?? ""} onPick={setBrandId} close={close} exclude="" />}
        </Dropdown>
        <Dropdown label="Compare with" value={base?.name ?? "Category"} width="w-72">
          {(close) => <Options series={series} selected={base?.id ?? CATEGORY} onPick={setBaseId} close={close} exclude={brand?.id ?? ""} />}
        </Dropdown>
      </div>

      <section className="rounded-3xl bg-lavender-100 p-4 sm:p-6">
        <p className="mb-5 text-lg">
          Demographic breakdown of those who {AUDIENCE[metric]} {brand?.name ?? "…"} vs{" "}
          {base?.id === CATEGORY ? `the ${CATEGORY_VIEW.category.name} category` : base?.name} | {periodLabel}
        </p>
        {brand && brand.audience < MIN_AUDIENCE && (
          <p className="mb-4 rounded-xl bg-amber-100 px-4 py-2.5 text-sm text-amber-800">
            Only {brand.audience} people {AUDIENCE[metric]} {brand.name} in this period: too few to read this breakdown reliably. Choose a longer rolling period.
          </p>
        )}
        {!brand || !base ? (
          <p className="text-sm text-ink-soft">Loading…</p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]">
            {focus === "all" && <KeyTakeaway brand={brand} base={base} metric={metric} />}
            {dims.map((d) => (
              <BreakdownCard
                key={d}
                dim={d}
                values={values(d)}
                base={base}
                brand={brand}
                className={focus !== "all" ? "lg:col-span-3" : d === "Gender" ? "" : d === "Age" ? "" : "lg:col-span-3"}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
