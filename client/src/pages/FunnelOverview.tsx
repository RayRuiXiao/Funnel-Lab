// Funnel → Overview, laid out like Tracksuit's: the brand's funnel on the left (each stage expands
// to compare every brand, with hide/show and "How is this asked?"), and the category card on the
// right (penetration ring, what it means, the screener question, a link to the profile).
import { ChevronRight, Info } from "lucide-react";
import { useState } from "react";
import { BRANDS, CATEGORY_QUESTION, CATEGORY_VIEW, METRICS, METRIC_ABOUT, METRIC_LABEL, WAVES, brandName, monthLabel, rangeLabel, type BrandId, type Metric } from "../../../lib/domain.ts";
import { api, pct, type FunnelItem } from "../api.ts";
import { FilterBar } from "../components/FilterBar.tsx";
import { FilteredBy } from "../components/FilteredBy.tsx";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { HoverCard, LikelyCard, RangeEnd, barPos, isWeak } from "../components/Likely.tsx";
import { ReliabilityMeter } from "../components/ReliabilityMeter.tsx";
import { ShareMenu } from "../components/ShareMenu.tsx";
import { csvPct, fileName, shareQuery, shareUrl, type CsvRow } from "../share.ts";
import { earlierRange, monthsText, rangeMonths, toFilterStrings, useView, whyAsk } from "../state.ts";
import { askAi, useAsync } from "../useAsync.ts";

const BAR_ORIGIN = "3rem"; // room for the % label inside the bar; 0% starts here (see barPos)
const people = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`);

function Disclosure({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1.5 text-left text-sm">
        <ChevronRight className={`size-4 shrink-0 transition ${open ? "rotate-90" : ""}`} aria-hidden />
        {label}
      </button>
      {open && <div className="mt-2 pl-5 text-left text-sm text-ink-soft">{children}</div>}
    </div>
  );
}

function Ring({ value }: { value: number }) {
  const r = 54;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 140 140" className="size-40" role="img" aria-label={`Category penetration ${pct(value)}`}>
      <circle cx="70" cy="70" r={r} fill="none" stroke="#cfe9d6" strokeWidth="16" />
      <circle cx="70" cy="70" r={r} fill="none" stroke="#2f6b45" strokeWidth="16" strokeDasharray={`${c * value} ${c}`} transform="rotate(-90 70 70)" />
      <text x="70" y="78" textAnchor="middle" className="fill-[#2f6b45] text-[26px] font-semibold">{pct(value)}</text>
    </svg>
  );
}

/** One stage of the brand's funnel; expands to every brand on that metric. */
function Stage({ metric, rows, accountId, hidden, onToggle, months }: {
  metric: Metric; rows: FunnelItem[]; accountId: string; hidden: string[]; onToggle: (id: string) => void; months: number;
}) {
  const [open, setOpen] = useState(false);
  const { state } = useView();
  const mine = rows.find((r) => r.brand_id === accountId);
  const rivals = rows.filter((r) => r.brand_id !== accountId);
  const avg = rivals.length ? rivals.reduce((s, r) => s + r.value.percent, 0) / rivals.length : null;
  const shown = rows.filter((r) => r.brand_id === accountId || !hidden.includes(r.brand_id)).sort((a, b) => Number(b.brand_id === accountId) - Number(a.brand_id === accountId) || b.value.percent - a.value.percent);
  const ch = mine?.change;

  const TONE_COLOR = { mine: "var(--color-lavender-500)", rival: "#4f3f8a", avg: "var(--color-lavender-300)" };
  const bar = (v: number, tone: "mine" | "rival" | "avg", label?: string, item?: FunnelItem) => {
    const weak = item && isWeak(item.sample);
    const track = (
      <div className="relative h-8 rounded-full bg-white/80">
        <div
          className={`flex h-8 items-center rounded-full px-3 text-xs font-semibold transition-[width] duration-500 ${
            tone === "mine" ? "bg-lavender-500 text-white" : tone === "avg" ? "bg-lavender-300 text-white" : "bg-[#4f3f8a] text-white"
          }`}
          style={{ width: barPos(v, BAR_ORIGIN) }}
          title={weak ? undefined : label}
        >
          {pct(v)}
        </div>
        {weak && <RangeEnd value={v} ci={item.precision.ci} color={TONE_COLOR[tone]} origin={BAR_ORIGIN} />}
      </div>
    );
    return weak ? (
      <HoverCard className="relative block outline-none" card={<LikelyCard title={label ?? brandName(item.brand_id)} value={v} ci={item.precision.ci} people={item.sample.size} />}>
        {track}
      </HoverCard>
    ) : track;
  };

  return (
    <div className={`rounded-2xl ${open ? "bg-white/50 p-3 -mx-3" : ""}`}>
      <div className="mb-1.5 flex flex-wrap items-center gap-2 text-sm">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-2 text-left">
          <ChevronRight className={`size-4 transition ${open ? "rotate-90" : ""}`} aria-hidden />
          <span className="font-medium">{METRIC_LABEL[metric]}</span>
        </button>
        {mine && <IndicatorBadge indicator={mine.sample.indicator} />}
        {ch?.is_significant && (
          <button
            type="button"
            onClick={() => {
              // The change shown is against the same number of months just before the date range.
              const { question, call } = whyAsk({
                brand_id: accountId as BrandId, metric, diff: ch.diff, fromWave: state.range.from - 1, endWave: state.range.to,
                smoothing: months, filters: toFilterStrings(state.filters), ranges: true,
              });
              askAi(question, call);
            }}
            className={`group flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold hover:bg-white ${ch.diff > 0 ? "text-mint-600" : "text-red-ok"}`}
            title="A statistically significant change. Ask AI why."
          >
            {ch.diff > 0 ? "▲" : "▼"} {Math.round(Math.abs(ch.diff) * 100)} pts
            <span className="rounded-full bg-white px-1.5 text-[10px] text-lavender-700 group-hover:bg-lavender-100">Why?</span>
          </button>
        )}
      </div>

      {!open ? (
        mine ? bar(mine.value.percent, "mine", METRIC_LABEL[metric], mine) : <div className="h-8 rounded-full bg-white/60" />
      ) : (
        <div className="space-y-3 pl-6">
          <p className="text-sm text-ink-soft">
            The percentage of people in the <b className="text-ink">{CATEGORY_VIEW.category.name}</b> category {METRIC_ABOUT[metric].means}.
          </p>
          <div className="space-y-1.5">
            {shown.map((r) => (
              <div key={r.brand_id} className="grid grid-cols-[136px_1fr] items-center gap-3 text-sm">
                <span className={`truncate ${r.brand_id === accountId ? "font-semibold" : ""}`}>{brandName(r.brand_id)}</span>
                {bar(r.value.percent, r.brand_id === accountId ? "mine" : "rival", brandName(r.brand_id), r)}
              </div>
            ))}
            {avg !== null && (
              <div className="grid grid-cols-[136px_1fr] items-center gap-3 text-sm">
                <span className="truncate">Competitor average</span>
                {bar(avg, "avg")}
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {/* As in Tracksuit: the brand in medium-weight ink, the action in lighter lavender. Hidden brands fade back. */}
            {rivals.map((r) => {
              const off = hidden.includes(r.brand_id);
              return (
                <button
                  key={r.brand_id}
                  type="button"
                  onClick={() => onToggle(r.brand_id)}
                  aria-pressed={!off}
                  aria-label={`${off ? "Show" : "Hide"} ${brandName(r.brand_id)}`}
                  className={`flex items-baseline gap-1 rounded-full px-2.5 py-1 text-xs ring-1 transition ${
                    off ? "bg-white/40 text-ink-soft ring-[#e4dfec] hover:bg-white" : "bg-white text-ink ring-transparent hover:ring-lavender-300"
                  }`}
                >
                  <span className="font-medium">{brandName(r.brand_id)}</span>
                  <span className={`text-[11px] ${off ? "text-lavender-700" : "text-lavender-500"}`}>{off ? "Show" : "Hide"}</span>
                </button>
              );
            })}
          </div>
          <Disclosure label="How is this asked in the survey?">
            <p className="italic">“{METRIC_ABOUT[metric].question}”</p>
          </Disclosure>
        </div>
      )}
    </div>
  );
}

const RELIABILITY_WORD = { RELIABLE: "Reliable", DIRECTIONAL: "Directional", INSUFFICIENT: "Too thin" } as const;

/** Share › Download CSV: every brand and stage over the date range, with its change against the months just before. */
export function overviewCsvRows(items: FunnelItem[], range: string, demographics: string): CsvRow[] {
  const byBrand = (id: string) => BRANDS.findIndex((b) => b.id === id);
  return [
    ["Brand", "Stage", "Value (%)", "Likely low (%)", "Likely high (%)", "People", "Reliability", "Change vs the months before (points)", "Real change", "Date range", "Demographics"],
    ...[...items]
      .sort((a, b) => byBrand(a.brand_id) - byBrand(b.brand_id) || METRICS.indexOf(a.metric) - METRICS.indexOf(b.metric))
      .map((i) => [
        brandName(i.brand_id), METRIC_LABEL[i.metric], csvPct(i.value.percent), csvPct(i.precision.ci[0]), csvPct(i.precision.ci[1]),
        i.sample.size, RELIABILITY_WORD[i.sample.indicator], i.change ? csvPct(i.change.diff) : "", i.change ? (i.change.is_significant ? "Yes" : "No") : "",
        range, demographics,
      ]),
  ];
}

export function FunnelOverview() {
  const { state } = useView();
  const accountId = CATEGORY_VIEW.account_brand_id;
  const [hidden, setHidden] = useState<string[]>([]);
  // One figure per brand and stage over the date range: the API's single point at its last month,
  // averaging as many months as the range has (with its change against the same months just before).
  const { from, to } = state.range;
  const months = rangeMonths(state.range);
  const funnel = useAsync(
    () =>
      api.funnel(state.viewId, {
        start_period: WAVES[to], end_period: WAVES[to], smoothing: `${months}mo`, filters: toFilterStrings(state.filters),
        brand_ids: BRANDS.map((b) => b.id), minimum_indicator: "INSUFFICIENT",
      }),
    [state.viewId, from, to, JSON.stringify(state.filters)],
  );
  const latest = funnel.data?.filter((i) => i.period === WAVES[to]) ?? [];
  const earlier = earlierRange(state.range);
  const before = earlier && rangeLabel(earlier.from, earlier.to);
  const span = monthsText(months);
  const toggle = (id: string) => setHidden((h) => (h.includes(id) ? h.filter((x) => x !== id) : [...h, id]));
  const inCategory = CATEGORY_VIEW.adults * CATEGORY_VIEW.penetration;
  const f = toFilterStrings(state.filters).map((s) => s.split(":")[1]);
  const demographics = f.length ? f.join(", ") : "All demographics";
  const period = rangeLabel(from, to);

  return (
    <div className="space-y-4">
      {/* As in Tracksuit's Funnel overview: Share at the right of the filter row. */}
      <FilterBar
        showBrands={false}
        right={
          <ShareMenu
            link={() => shareUrl("funnel/overview", shareQuery(state, "range", {}, { brands: false }))}
            csv={() => overviewCsvRows(latest, period, demographics)}
            name={fileName("funnel-lab", "funnel", WAVES[from].slice(0, 7), "to", WAVES[to].slice(0, 7))}
          />
        }
      />
      <div className="grid gap-4 md:grid-cols-[1.6fr_1fr]">
        <section className="rounded-3xl bg-lavender-100 p-6">
          <h2 className="text-lg">{brandName(accountId)}'s funnel</h2>
          <FilteredBy className="mb-5 mt-1" parts={[period, demographics, CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name]} reliability={<ReliabilityMeter />} />
          <div className="space-y-5">
            {METRICS.map((m) => (
              <Stage key={m} metric={m} rows={latest.filter((i) => i.metric === m)} accountId={accountId} hidden={hidden} onToggle={toggle} months={months} />
            ))}
          </div>
          <p className="mt-5 text-[11px] text-ink-soft">
            {before
              ? `▲▼ compare with the ${span} before (${before}) and only appear when the change is statistically significant. Click a stage to compare brands, or "Why?" to ask what drove a change.`
              : `No ▲▼ here: there's no earlier ${span} to compare with, as the survey starts in ${monthLabel(0)}. Click a stage to compare brands.`}
          </p>
        </section>

        <section className="flex flex-col rounded-3xl bg-mint-100 p-6 text-center">
          <h2 className="text-lg">{CATEGORY_VIEW.category.name}</h2>
          <p className="text-xs text-ink-soft">{CATEGORY_VIEW.geography.name}</p>
          <hr className="my-4 border-[#bfe5c8]" />
          <p className="flex items-center justify-center gap-1 text-sm">
            Category penetration
            <Info className="size-3.5 text-ink-soft" aria-label="The share of adults in the category" />
          </p>
          <div className="my-2 flex justify-center"><Ring value={CATEGORY_VIEW.penetration} /></div>
          <p className="text-sm">{pct(CATEGORY_VIEW.penetration)} of adults we surveyed {CATEGORY_VIEW.in_category}.</p>
          <p className="mt-2 text-sm text-ink-soft">
            That's about {people(inCategory)} adults out of {people(CATEGORY_VIEW.adults)} in {CATEGORY_VIEW.geography.name} who are active in the category.
          </p>
          <hr className="my-4 border-[#bfe5c8]" />
          <Disclosure label="How is this asked in the survey?">
            <p className="mb-1.5 italic">“{CATEGORY_QUESTION.question}”</p>
            <ul className="list-disc space-y-0.5 pl-4">
              {CATEGORY_QUESTION.options.map((o) => <li key={o}>{o}</li>)}
            </ul>
          </Disclosure>
          <a href="#/category/profile" className="mt-5 rounded-full bg-lavender-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-lavender-500">
            Explore category profile
          </a>
        </section>
      </div>
    </div>
  );
}
