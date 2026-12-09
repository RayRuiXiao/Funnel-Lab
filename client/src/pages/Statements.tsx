// Statements, laid out like Tracksuit's: Metric sits in the filter row, the heading says who was
// asked ("Those who are aware of the brand believe it…", expandable), each statement is a dot
// strip, and clicking brands in the legend turns their dots into labelled pills. Like Tracksuit, pills
// that would overlap are packed side by side (a small dot stays at each true value), and hovering any
// dot or pill brings it to the front with its number. A "Competitor average" series (the mean of the
// shown competitors on each statement) sits next to the brand by default, as in Tracksuit.
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BRANDS, CATEGORY_VIEW, METRICS, STATEMENTS, WAVES, rangeLabel, type Metric } from "../../../lib/domain.ts";
import { api2, pct, type StatementItem } from "../api.ts";
import { FilterBar } from "../components/FilterBar.tsx";
import { FilteredBy } from "../components/FilteredBy.tsx";
import { HoverCard, LikelyCard, isWeak } from "../components/Likely.tsx";
import { Dropdown, MenuItem } from "../components/Menu.tsx";
import { ReliabilityMeter } from "../components/ReliabilityMeter.tsx";
import { toFilterStrings, useHashParam, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const PILL_W = 40; // px, a "57%" pill

/** The competitor-average series: a light lavender pill with purple text, like Tracksuit's. */
const AVG = "competitor-average";
const AVG_COLOR = "#d6cdf3";
const colorOf = (id: string) => (id === AVG ? AVG_COLOR : BRANDS.find((b) => b.id === id)?.color ?? "#999");
const nameOf = (id: string) => (id === AVG ? "Competitor average" : BRANDS.find((b) => b.id === id)?.name ?? id);

/** Mean of the shown competitors per statement (needs at least two competitors to mean anything). */
export function competitorAverage(rows: StatementItem[], accountId: string): StatementItem[] {
  const rivals = rows.filter((r) => r.brand_id !== accountId);
  if (new Set(rivals.map((r) => r.brand_id)).size < 2) return [];
  return [...new Set(rivals.map((r) => r.statement))].map((statement) => {
    const xs = rivals.filter((r) => r.statement === statement);
    const percent = xs.reduce((sum, r) => sum + r.value.percent, 0) / xs.length;
    return {
      ...xs[0],
      brand_id: AVG as StatementItem["brand_id"],
      brand_name: "Competitor average",
      value: { ...xs[0].value, percent },
      // An average of brands, not a sample of people: no likely range or hollow dot for it.
      sample: { indicator: "RELIABLE", size: xs.length },
    };
  });
}
const GAP = 2;

/** Packs pills so none overlap, keeping their order: centres in px, within [PILL_W/2, width - PILL_W/2]. */
export function packPills(xs: number[], width: number): number[] {
  const half = PILL_W / 2;
  const out = xs.map((x) => Math.min(Math.max(x, half), width - half));
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1] + PILL_W + GAP);
  for (let i = out.length - 1; i >= 0; i--) {
    const limit = i === out.length - 1 ? width - half : out[i + 1] - PILL_W - GAP;
    out[i] = Math.min(out[i], limit);
  }
  return out;
}

/** Width of an element in px, kept up to date. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

const GATES = [
  { id: "PROMPTED_AWARENESS", label: "Awareness", who: "Those who are aware of the brand when prompted" },
  { id: "CONSIDERATION", label: "Consideration", who: "Those who would consider the brand" },
  { id: "INVESTIGATION", label: "Investigation", who: "Those who have looked into the brand" },
  { id: "USAGE", label: "Usage", who: "Those who use the brand" },
  { id: "PREFERENCE", label: "Preference", who: "Those who prefer the brand" },
  { id: "WHOLE_CATEGORY", label: "Whole category", who: "All category buyers" },
];

export function Statements() {
  const { state } = useView();
  const [gate, setGate] = useState("PROMPTED_AWARENESS");
  const metricParam = useHashParam("metric"); // links from Ask AI
  useEffect(() => {
    if (metricParam && GATES.some((g) => g.id === metricParam)) setGate(metricParam);
  }, [metricParam]);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([CATEGORY_VIEW.account_brand_id, AVG]);
  const data = useAsync(
    () => api2.statements(state.viewId, { start_period: WAVES[state.range.from], end_period: WAVES[state.range.to], filters: toFilterStrings(state.filters), metric: gate }),
    [state.viewId, state.range.from, state.range.to, JSON.stringify(state.filters), gate],
  );
  const g = GATES.find((x) => x.id === gate)!;
  const shown = (data.data ?? []).filter((d) => state.brands.includes(d.brand_id));
  const avgRows = competitorAverage(shown, CATEGORY_VIEW.account_brand_id);
  const series = [...shown, ...avgRows];
  const max = Math.min(1, Math.ceil((Math.max(0.3, ...shown.map((d) => d.value.percent)) + 0.05) * 10) / 10);
  // One brand's likely range at a time, as on the Timeline: the legend row you hover, else the first highlighted brand.
  const [hoverBrand, setHoverBrand] = useState<string | null>(null);
  const focus = hoverBrand && picked.includes(hoverBrand) ? hoverBrand : picked.find((id) => (state.brands as string[]).includes(id));
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const f = toFilterStrings(state.filters).map((s) => s.split(":")[1]);
  const { ref: stripRef, width } = useWidth<HTMLDivElement>();
  const filteredBy = [rangeLabel(state.range.from, state.range.to), f.length ? f.join(", ") : "All demographics", CATEGORY_VIEW.category.name, CATEGORY_VIEW.geography.name];

  return (
    <div className="space-y-5">
      <FilterBar
        extra={
          <Dropdown label="Metric" value={g.label} width="w-56">
            {(close) => GATES.map((x) => (
              <MenuItem key={x.id} selected={x.id === gate} onClick={() => { setGate(x.id); close(); }}>{x.label}</MenuItem>
            ))}
          </Dropdown>
        }
      />

      <section className="rounded-3xl bg-lavender-100 p-4 sm:p-6">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mb-4 flex items-center gap-2 text-left text-xl">
          <ChevronRight className={`size-5 shrink-0 transition ${open ? "rotate-90" : ""}`} aria-hidden />
          {g.who} believe it…
        </button>
        {open && (
          <p className="-mt-2 mb-4 max-w-3xl pl-7 text-sm text-ink-soft">
            {gate === "WHOLE_CATEGORY"
              ? "Everyone in the category was asked which statements they associate with each brand."
              : `Each dot is a brand: of the people at this stage for that brand, the share who agree with the statement. Brands are compared like for like, so a smaller brand isn't penalised for being less known.`}
          </p>
        )}

        <div className="rounded-2xl bg-[#fbf9f5] p-4 sm:p-5">
          <FilteredBy
            className="mb-4"
            parts={filteredBy}
            reliability={<ReliabilityMeter metric={(METRICS as readonly string[]).includes(gate) ? (gate as Metric) : "PROMPTED_AWARENESS"} />}
          />
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_220px]">
            <div className="space-y-7" ref={stripRef}>
              <div className="flex justify-between text-[10px] text-ink-soft"><span>0%</span><span>{pct(max)}</span></div>
              {STATEMENTS.map((st) => {
                const rows = series.filter((d) => d.statement === st);
                const dots = rows.filter((r) => !picked.includes(r.brand_id));
                const pills = rows.filter((r) => picked.includes(r.brand_id)).sort((a, b) => a.value.percent - b.value.percent);
                const trueX = (v: number) => (v / max) * width;
                const packed = packPills(pills.map((r) => trueX(r.value.percent)), width);
                const cardFor = (r: (typeof rows)[number]) => {
                  const name = nameOf(r.brand_id);
                  if ((r.brand_id as string) === AVG) return <><b>{name}</b> {pct(r.value.percent)} <span className="text-ink-soft">· mean of {r.sample.size} brands</span></>;
                  return isWeak(r.sample)
                    ? <LikelyCard title={name} value={r.value.percent} ci={r.precision.ci} people={r.sample.size} />
                    : <><b>{name}</b> {pct(r.value.percent)} <span className="text-ink-soft">· {r.sample.size} people</span></>;
                };
                return (
                  <div key={st}>
                    <p className="mb-2.5 text-sm">{st}</p>
                    <div className="relative h-2.5 rounded-full bg-[#ebe7f1]">
                      {/* The focus brand's likely range first, under the dots, when it rests on under 200 people. */}
                      {rows.filter((r) => r.brand_id === focus && isWeak(r.sample)).map((r) => {
                        const [lo, hi] = r.precision.ci;
                        const color = colorOf(r.brand_id);
                        return (
                          <span
                            key={`range-${r.brand_id}`}
                            className="pointer-events-none absolute inset-y-0 rounded-full"
                            style={{ left: `${(lo / max) * 100}%`, width: `${((Math.min(hi, max) - lo) / max) * 100}%`, background: color, opacity: 0.28 }}
                            aria-hidden
                          />
                        );
                      })}
                      {/* Other brands: small dots at their values (hollow = under 200 people). */}
                      {dots.map((r) => {
                        const color = colorOf(r.brand_id);
                        return (
                          <HoverCard key={r.brand_id} className="absolute top-1/2 z-[1] -translate-x-1/2 -translate-y-1/2 outline-none hover:z-30 focus:z-30" style={{ left: trueX(r.value.percent) }} card={cardFor(r)}>
                            <span
                              className="block size-3 rounded-full ring-2 ring-[#fbf9f5]"
                              style={isWeak(r.sample) ? { background: "#fbf9f5", boxShadow: `inset 0 0 0 2px ${color}` } : { background: color }}
                            />
                          </HoverCard>
                        );
                      })}
                      {/* Highlighted brands: labelled pills, packed so numbers never overlap. A pill moved off its
                          value leaves a small dot on the strip at the true value. */}
                      {pills.map((r, i) => {
                        const color = colorOf(r.brand_id);
                        const moved = Math.abs(packed[i] - trueX(r.value.percent)) > 4;
                        return (
                          <span key={r.brand_id}>
                            {moved && (
                              <span className="pointer-events-none absolute top-1/2 z-[2] size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-[#fbf9f5]" style={{ left: trueX(r.value.percent), background: color }} aria-hidden />
                            )}
                            <HoverCard className="absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 outline-none hover:z-30 focus:z-30" style={{ left: packed[i] }} card={cardFor(r)}>
                              <span
                                className="block rounded-full py-0.5 text-center text-[10px] font-semibold ring-2 ring-[#fbf9f5]"
                                style={{ width: PILL_W, background: color, color: (r.brand_id as string) === AVG ? "var(--color-lavender-700)" : "white" }}
                              >
                                {pct(r.value.percent)}
                              </span>
                            </HoverCard>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <div>
              <ul className="space-y-1.5">
                {[
                  ...BRANDS.filter((b) => b.id === CATEGORY_VIEW.account_brand_id && state.brands.includes(b.id)),
                  ...(avgRows.length ? [{ id: AVG, name: nameOf(AVG), color: AVG_COLOR }] : []),
                  ...BRANDS.filter((b) => b.id !== CATEGORY_VIEW.account_brand_id && state.brands.includes(b.id)),
                ].map((b) => {
                  const on = picked.includes(b.id);
                  return (
                    <li key={b.id}>
                      <button
                        type="button"
                        onClick={() => toggle(b.id)}
                        onMouseEnter={() => setHoverBrand(b.id)}
                        onMouseLeave={() => setHoverBrand(null)}
                        aria-pressed={on}
                        className={`flex w-full items-center gap-2 rounded-full px-3 py-1 text-left text-sm transition ${on ? "bg-lavender-100" : "bg-white hover:bg-lavender-50"}`}
                      >
                        <span className="size-3 shrink-0 rounded-full" style={{ background: b.color }} />
                        {b.name}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-3 px-1 text-[11px] leading-snug text-ink-soft">
                Click a brand to show its scores. Hollow dots: under 200 people. Shaded: {focus ? nameOf(focus) : "a highlighted brand"}'s likely range; hover a brand to switch.
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
