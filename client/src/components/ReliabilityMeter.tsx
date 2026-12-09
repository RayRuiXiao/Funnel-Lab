// Reliability meter + fixer (Funnel Lab extension).
// A traffic light that answers "can I act on this cut?" in words, and — when the
// answer is no — offers the fixes that would make it reliable.

import { CalendarRange, CheckCircle2, ChevronRight, Filter, Rocket, Users, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { METRIC_LABEL, rangeLabel, type BrandId, type Dimension, type Indicator, type Metric } from "../../../lib/domain.ts";
import { labs, pct, type BoostLead, type Fix, type ReliabilityReport } from "../api.ts";
import { periodOf, periodPatch, smoothingOf, toFilterStrings, usePeriod, useView, type PeriodKind } from "../state.ts";
import { useAsync } from "../useAsync.ts";
import { RangeEnd, barPos } from "./Likely.tsx";

// Reliable is the Why? badges' green (mint-600) on light tints of it, so the two read as one family.
// `soft`: how the chip's "· 1,939 people" is set back; the green keeps full strength (it's lighter text).
const TONE = {
  green: { dot: "bg-mint-600", chip: "border-mint-600-edge bg-mint-600-tint text-mint-600", soft: "" },
  amber: { dot: "bg-amber-500", chip: "border-amber-200 bg-amber-50 text-amber-800", soft: "opacity-80" },
  red: { dot: "bg-red-500", chip: "border-red-200 bg-red-50 text-red-700", soft: "opacity-80" },
};
const toneOf = (i: Indicator) => (i === "RELIABLE" ? "green" : i === "DIRECTIONAL" ? "amber" : "red");
const ICON = { extend_period: CalendarRange, widen_filter: Users, remove_filter: Filter, boost: Rocket };

/** A longer period means a longer date range on snapshot pages, a longer rolling average on the Timeline. */
export function fixTitle(f: Fix, kind: PeriodKind): string {
  const m = f.apply?.smoothing;
  if (f.kind !== "extend_period" || !m) return f.title;
  return kind === "trend" ? `Use a ${m}-month rolling average` : `Widen the date range to ${m} months`;
}

/** The value as a bar with its likely range, drawn like the charts' ranges. */
function RangeBar({ value, range }: { value: number; range: [number, number] }) {
  return (
    <div className="relative mt-2 h-5 rounded-full bg-white">
      <div className="h-5 rounded-full bg-lavender-500" style={{ width: barPos(value, "1.25rem") }} />
      <RangeEnd value={value} ci={range} color="var(--color-lavender-500)" origin="1.25rem" />
    </div>
  );
}

/** One chip per filter. Household income shows as "Income band" (no money amounts); hover shows the band. */
function GroupChips({ filters, className = "" }: { filters: string[]; className?: string }) {
  if (!filters.length) return <span className={`text-sm ${className}`}>All category buyers</span>;
  return (
    <span className={`flex flex-wrap gap-1.5 ${className}`}>
      {filters.map((f) => {
        const [dim, value] = f.split(":");
        const income = dim === "Household income";
        return <span key={f} title={income ? value : undefined} className="rounded-full bg-lavender-100 px-2.5 py-0.5 text-xs">{income ? "Income band" : value}</span>;
      })}
    </span>
  );
}

function BoostDialog({ report, onClose }: { report: ReliabilityReport; onClose: () => void }) {
  const { state } = useView();
  const period = usePeriod();
  const fix = report.fixes.find((f) => f.kind === "boost")!;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [lead, setLead] = useState<BoostLead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const b = fix.boost!;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      setLead(await labs.createBoostLead(state.viewId, { filters: report.filters, end_period: periodOf(period).end_period, smoothing: smoothingOf(period), note: note || undefined }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4" role="dialog" aria-modal="true" aria-labelledby="boost-title">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
        <div className="mb-1 flex items-start justify-between">
          <h3 id="boost-title" className="text-xl">Request a boost</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 hover:bg-lavender-50"><X className="size-4" /></button>
        </div>
        <GroupChips filters={report.filters} className="mb-4" />
        {lead ? (
          <div className="space-y-3 text-sm">
            <p className="flex items-center gap-2 font-semibold text-emerald-700"><CheckCircle2 className="size-5" /> Request #{lead.id} sent</p>
            <p className="text-ink-soft">{lead.next_step}</p>
            <button type="button" onClick={onClose} className="w-full rounded-full bg-lavender-500 py-2.5 font-semibold text-white">Done</button>
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <div className="rounded-xl bg-lavender-50 px-4 py-3">
              <p className="text-2xl font-semibold">{b.extra_completes_per_month[0]}–{b.extra_completes_per_month[1]} <span className="text-sm font-normal">extra people a month</span></p>
              <p className="text-ink-soft">to read <b>Reliable</b> in {b.months_until_readable} months</p>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-[13px] text-ink-soft">{b.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            <label className="block text-xs text-ink-soft">
              What's it for? (optional)
              <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} className="mt-1 w-full rounded-xl border border-[#e4dfec] p-2.5 text-sm text-ink outline-none focus:border-lavender-500 focus:ring-2 focus:ring-lavender-100" placeholder="e.g. Q1 Auckland EV test-drive campaign" />
            </label>
            {error && <p className="text-xs text-red-ok">{error}</p>}
            <button type="button" disabled={busy} onClick={send} className="w-full rounded-full bg-lavender-500 py-2.5 font-semibold text-white disabled:opacity-60">
              {busy ? "Sending…" : "Request boost"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A page with its own period control (Comparison): the period lengths it can show, and how its "longer period" fix reads. */
export interface PagePeriods { months: readonly number[]; title: (months: number) => string }

/** A fix the page can use: a longer period only when the page offers that length. */
export const usableFix = (f: Fix, periods?: PagePeriods) =>
  f.kind !== "extend_period" || !periods || (f.apply?.smoothing !== undefined && periods.months.includes(f.apply.smoothing));

const PANEL_W = 352; // px: the panel's width (22rem)

/**
 * The reliability chip at the right of a chart card's "Filtered by" line ("● Reliable · 1,939 people ›"),
 * opening the details and fixes. `metric`: the metric the page shows (Timeline's "Show trends for",
 * Statements' Metric); pages that show every stage use Consideration. `brand`: the brand the page
 * shows (the Timeline's Full funnel brand), else the client brand. `periods`: for a page with its own
 * period control (Comparison), so the meter never offers a period the page can't show.
 */
export function ReliabilityMeter({ metric = "CONSIDERATION", brand, periods }: { metric?: Metric; brand?: BrandId; periods?: PagePeriods }) {
  const { state, set, kind } = useView();
  const period = usePeriod();
  const [open, setOpen] = useState(false);
  const [boosting, setBoosting] = useState(false);
  // The panel opens under the chip, its right edge under the chip's (the chip sits at the card's right
  // edge), moved in as needed to stay fully on screen; narrower than 22rem on a phone.
  const [place, setPlace] = useState({ left: 0, width: PANEL_W });
  const ref = useRef<HTMLDivElement>(null);
  const measure = () => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const vw = document.documentElement.clientWidth;
    const width = Math.min(PANEL_W, vw - 32);
    const left = Math.min(Math.max(16, box.right - width), vw - 16 - width);
    setPlace({ left: left - box.left, width });
  };
  const filters = toFilterStrings(state.filters);
  // The server ranks its best few fixes among the lengths the page can show, so an unusable one never pushes out a usable one.
  const max = periods?.months.length ? `${Math.max(...periods.months)}mo` : undefined;
  const report = useAsync(
    () => labs.reliability(state.viewId, { filters, metric, brand_id: brand, end_period: periodOf(period).end_period, smoothing: smoothingOf(period), max_smoothing: max }),
    [state.viewId, period.end, period.months, filters.join("|"), metric, brand, max],
  );
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && !boosting && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !boosting && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", measure);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", measure);
    };
  }, [open, boosting]);

  const r = report.data;
  if (!r) return <span className="inline-block h-6 w-40 animate-pulse rounded-full bg-lavender-50" aria-hidden />;
  const tone = r.status.tone;
  const fixes = r.fixes.filter((f) => usableFix(f, periods));
  const title = (f: Fix) => (periods && f.kind === "extend_period" && f.apply?.smoothing ? periods.title(f.apply.smoothing) : fixTitle(f, kind));
  const toggle = () => {
    if (!open) measure();
    setOpen((o) => !o);
  };

  const apply = (fix: Fix) => {
    if (fix.kind === "boost") return setBoosting(true);
    // A longer period: more months in the date range, or a longer rolling average on the Timeline.
    const patch: Parameters<typeof set>[0] = fix.apply?.smoothing ? periodPatch(state, kind, undefined, fix.apply.smoothing) : {};
    if (fix.apply?.filters) {
      const f: Record<string, string[]> = {};
      for (const s of fix.apply.filters) {
        const i = s.indexOf(":");
        (f[s.slice(0, i)] ??= []).push(s.slice(i + 1));
      }
      patch.filters = f as Partial<Record<Dimension, string[]>>;
    }
    set(patch);
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={toggle}
        className={`flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11px] transition hover:brightness-95 ${TONE[tone].chip}`}
        aria-expanded={open}
        aria-label={`Reliability: ${r.status.label}, ${r.sample.size.toLocaleString()} people. Show details`}
        title="How far you can trust these numbers"
      >
        <span className={`size-2 rounded-full ${TONE[tone].dot}`} aria-hidden />
        <span className="font-semibold">{r.status.label}</span>
        {/* Left out on a medium-width card, where the chip shares a line with the "Filtered by" text (see FilteredBy). */}
        <span className={`hidden @max-md:inline @xl:inline ${TONE[tone].soft}`}>· {r.sample.size.toLocaleString()} people</span>
        <ChevronRight className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Reliability"
          style={{ left: place.left, width: place.width }}
          className="absolute top-full z-30 mt-1.5 rounded-2xl border border-[#e4dfec] bg-[#fbf9f5] p-4 text-left text-ink shadow-[0_8px_24px_rgba(59,47,92,0.12)]"
        >
          <p className="mb-2.5 text-xs text-ink-soft">
            <b className="font-semibold text-ink">{r.status.label}</b> · {r.status.meaning}
          </p>
          <GroupChips filters={r.filters} />
          <p className="mt-1.5 text-xs text-ink-soft">{r.sample.size.toLocaleString()} people · {rangeLabel(Math.max(0, period.end - period.months + 1), period.end)}</p>

          <div className="mt-3 rounded-xl bg-lavender-50/60 p-3">
            <p className="text-sm">
              {METRIC_LABEL[r.metric]} <b>{pct(r.value)}</b> <span className="text-ink-soft">· likely {pct(r.range[0])}–{pct(r.range[1])}</span>
            </p>
            <RangeBar value={r.value} range={r.range} />
          </div>

          {fixes.length > 0 && (
            <>
              <p className="mt-4 mb-1.5 text-xs font-semibold">Make it reliable</p>
              <ul className="space-y-1.5">
                {fixes.map((f) => {
                  const Icon = ICON[f.kind];
                  const t = f.result ? toneOf(f.result.indicator) : "amber";
                  return (
                    <li key={f.title}>
                      <button type="button" onClick={() => apply(f)} className="flex w-full items-start gap-2.5 rounded-xl border border-lavender-100 p-2.5 text-left hover:border-lavender-300 hover:bg-lavender-50/50">
                        <Icon className="mt-0.5 size-4 shrink-0 text-lavender-700" aria-hidden />
                        <span className="flex-1">
                          <span className="block text-sm font-medium">{title(f)}</span>
                          <span className="block text-[11px] text-ink-soft">{f.detail}</span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className={`flex items-center gap-1 rounded-full border px-1.5 text-[10px] font-semibold ${TONE[t].chip}`}>
                            <span className={`size-1.5 rounded-full ${TONE[t].dot}`} />{f.result?.indicator === "RELIABLE" ? "Reliable" : "Directional"}
                          </span>
                          <span className="text-[10px] text-ink-soft">{f.cost === "free" ? "Free" : `Paid · ${f.boost?.months_until_readable} mo`}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <p className="mt-3 text-[10px] text-ink-soft">Reliable: 200+ people · Directional: 100–199 · Too thin: under 100</p>
        </div>
      )}
      {boosting && <BoostDialog report={r} onClose={() => { setBoosting(false); setOpen(false); }} />}
    </div>
  );
}
