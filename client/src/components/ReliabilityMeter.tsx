// Reliability meter + fixer (Funnel Lab extension).
// A traffic light that answers "can I act on this cut?" in words, and — when the
// answer is no — offers the fixes that would make it solid.

import { CalendarRange, CheckCircle2, ChevronRight, Filter, Rocket, Users, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { METRIC_LABEL, brandName, CATEGORY_VIEW, type Dimension, type Indicator } from "../../../lib/domain.ts";
import { labs, pct, type BoostLead, type Fix, type ReliabilityReport } from "../api.ts";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const TONE = {
  green: { dot: "bg-emerald-500", chip: "border-emerald-200 bg-emerald-50 text-emerald-800", bar: "bg-emerald-400" },
  amber: { dot: "bg-amber-500", chip: "border-amber-200 bg-amber-50 text-amber-800", bar: "bg-amber-400" },
  red: { dot: "bg-red-500", chip: "border-red-200 bg-red-50 text-red-700", bar: "bg-red-400" },
};
const toneOf = (i: Indicator) => (i === "RELIABLE" ? "green" : i === "DIRECTIONAL" ? "amber" : "red");
const ICON = { extend_period: CalendarRange, widen_filter: Users, remove_filter: Filter, boost: Rocket };

/** Visual of the plausible range on a 0–100% track. */
function RangeBar({ value, range, tone }: { value: number; range: [number, number]; tone: keyof typeof TONE }) {
  return (
    <div className="relative mt-2 h-3 rounded-full bg-lavender-50" aria-hidden>
      <div className={`absolute h-3 rounded-full opacity-40 ${TONE[tone].bar}`} style={{ left: `${range[0] * 100}%`, width: `${(range[1] - range[0]) * 100}%` }} />
      <div className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-ink" style={{ left: `${value * 100}%` }} />
    </div>
  );
}

/** "Household income:$100,000 - $149,999" → "Income $100k–$149k", so it never reads as a price. Other filters show their value. */
function groupChip(filter: string) {
  const [dim, value] = filter.split(":");
  if (dim !== "Household income") return value;
  const short = value.replace(/\$(\d{1,3}),\d{3}/g, "$$$1k").replace(" - ", "–").replace("Less than", "Under");
  return `Income ${short}`;
}

function BoostDialog({ report, onClose }: { report: ReliabilityReport; onClose: () => void }) {
  const { state } = useView();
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
      setLead(await labs.createBoostLead(state.viewId, { filters: report.filters, end_period: periodOf(state).end_period, smoothing: `${state.smoothing}mo`, note: note || undefined }));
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
        <div className="mb-4 flex flex-wrap gap-1.5">
          {report.filters.map((f) => <span key={f} className="rounded-full bg-lavender-100 px-2.5 py-0.5 text-xs">{groupChip(f)}</span>)}
        </div>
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
              <p className="text-ink-soft">to read <b>Solid</b> in {b.months_until_readable} months</p>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-[13px] text-ink-soft">{b.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            <label className="block text-xs text-ink-soft">
              What's it for? (optional)
              <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} className="mt-1 w-full rounded-xl border border-[#e4dfec] p-2.5 text-sm text-ink" placeholder="e.g. Q1 Auckland student campaign" />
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

export function ReliabilityMeter() {
  const { state, set } = useView();
  const [open, setOpen] = useState(false);
  const [boosting, setBoosting] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const filters = toFilterStrings(state.filters);
  const report = useAsync(
    () => labs.reliability(state.viewId, { filters, metric: "CONSIDERATION", end_period: periodOf(state).end_period, smoothing: `${state.smoothing}mo` }),
    [state.viewId, state.endWave, state.smoothing, filters.join("|")],
  );
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && !boosting && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [boosting]);

  const r = report.data;
  if (!r) return <div className="h-11 w-44 animate-pulse rounded-lg bg-lavender-50" />;
  const tone = r.status.tone;

  const apply = (fix: Fix) => {
    if (fix.kind === "boost") return setBoosting(true);
    const patch: Parameters<typeof set>[0] = {};
    if (fix.apply?.smoothing) patch.smoothing = fix.apply.smoothing;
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
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-left shadow-sm ${TONE[tone].chip}`}
        aria-expanded={open}
        aria-label={`Reliability: ${r.status.label}. Show details`}
      >
        <span className={`size-2.5 rounded-full ${TONE[tone].dot}`} />
        <span>
          <span className="block text-[10px] opacity-80">Reliability · {r.sample.size.toLocaleString()} people</span>
          <span className="block text-sm font-semibold">{r.status.label}</span>
        </span>
        <ChevronRight className={`size-4 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>

      {open && (
        <div className="absolute right-0 z-30 mt-1 w-[22rem] rounded-2xl border border-lavender-100 bg-white p-4 shadow-xl">
          <p className="text-[10px] font-semibold tracking-widest text-ink-soft">CAN I ACT ON THIS CUT?</p>
          <p className="mt-1 font-semibold">{r.group}</p>
          <p className="text-xs text-ink-soft">{r.period} · {r.sample.size.toLocaleString()} people · {r.status.meaning}</p>

          <div className="mt-3 rounded-xl bg-lavender-50/60 p-3">
            <p className="text-xs">
              {brandName(CATEGORY_VIEW.account_brand_id)} {METRIC_LABEL[r.metric].toLowerCase()}: <b>{pct(r.value)}</b>, realistically <b>{pct(r.range[0])}–{pct(r.range[1])}</b>
            </p>
            <RangeBar value={r.value} range={r.range} tone={tone} />
            <p className="mt-2 text-[11px] text-ink-soft">Moves smaller than ~{Math.max(1, Math.round(r.smallest_detectable_change * 100))} pts can't be told apart from noise.</p>
          </div>

          {r.fixes.length > 0 && (
            <>
              <p className="mt-4 mb-1.5 text-xs font-semibold">Ways to make this solid</p>
              <ul className="space-y-1.5">
                {r.fixes.map((f) => {
                  const Icon = ICON[f.kind];
                  const t = f.result ? toneOf(f.result.indicator) : "amber";
                  return (
                    <li key={f.title}>
                      <button type="button" onClick={() => apply(f)} className="flex w-full items-start gap-2.5 rounded-xl border border-lavender-100 p-2.5 text-left hover:border-lavender-300 hover:bg-lavender-50/50">
                        <Icon className="mt-0.5 size-4 shrink-0 text-lavender-700" aria-hidden />
                        <span className="flex-1">
                          <span className="block text-sm font-medium">{f.title}</span>
                          <span className="block text-[11px] text-ink-soft">{f.detail}</span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className={`flex items-center gap-1 rounded-full border px-1.5 text-[10px] font-semibold ${TONE[t].chip}`}>
                            <span className={`size-1.5 rounded-full ${TONE[t].dot}`} />{f.result?.indicator === "RELIABLE" ? "Solid" : "Directional"}
                          </span>
                          <span className="text-[10px] text-ink-soft">{f.cost === "free" ? "Free · instant" : `Paid · ${f.boost?.months_until_readable} mo`}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <p className="mt-3 text-[10px] text-ink-soft">Bands follow Tracksuit's API: Solid = 200+ people, Directional = 100–199, Too thin = under 100. Ranges are 95% intervals that account for weighting.</p>
        </div>
      )}
      {boosting && <BoostDialog report={r} onClose={() => { setBoosting(false); setOpen(false); }} />}
    </div>
  );
}
