// "Add milestone" on the Timeline, as in Tracksuit: log activity for yourself, a competitor or the
// category so it sits on the chart next to the metric. Saved at once as a solid marker; its card
// has Delete.
import { Loader2, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ACCOUNT_BRAND, BRANDS, WAVES, monthLabel } from "../../../lib/domain.ts";
import { labs } from "../api.ts";
import { KIND } from "./CampaignFinder.tsx";
import { Dropdown, MenuItem, Panel, usePopover } from "./Menu.tsx";

const KINDS = ["campaign", "promotion", "pricing", "product", "seasonality"] as const;
const field = "h-10 w-full rounded-xl border border-[#e4dfec] bg-white px-3.5 text-sm placeholder:text-ink-soft/70 focus:border-lavender-500 focus:outline-none";

/**
 * `months`: the waves on the chart, so a new milestone is always visible. Defaults to the latest.
 * `brand`: the brand it starts on (the Timeline's Full funnel brand); else your own.
 */
export function AddMilestone({ viewId, months, brand: initial = ACCOUNT_BRAND, onAdded }: { viewId: string; months: number[]; brand?: string; onAdded: (brandId: string) => void }) {
  const { open, setOpen, ref } = usePopover();
  const [brand, setBrand] = useState<string>(initial);
  const [picked, setPicked] = useState<number | null>(null);
  const [kind, setKind] = useState<string>("campaign");
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const month = picked !== null && months.includes(picked) ? picked : months.at(-1)!;
  const dot = (id: string) => <span className="size-2.5 shrink-0 rounded-full" style={{ background: BRANDS.find((b) => b.id === id)?.color }} />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim() || busy) return;
    setBusy(true); setError(null);
    try {
      await labs.addMilestone(viewId, { brand_id: brand, period: WAVES[month].slice(0, 7), kind, label: label.trim(), detail: note.trim() || undefined });
      setLabel(""); setNote(""); setOpen(false);
      onAdded(brand);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => { setOpen((o) => !o); setError(null); }}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="flex h-9 items-center gap-1.5 rounded-full border border-[#e4dfec] bg-white px-3.5 text-sm transition hover:border-lavender-300"
      >
        <Plus className="size-4" aria-hidden />
        Add milestone
      </button>
      {open && (
        <Panel width="w-76" align="right">
          <form onSubmit={submit} className="space-y-2 px-3 py-1.5" aria-label="Add milestone">
            <Dropdown label="Brand" value={BRANDS.find((b) => b.id === brand)!.name} width="w-full">
              {(close) => BRANDS.map((b) => (
                <MenuItem key={b.id} selected={b.id === brand} onClick={() => { setBrand(b.id); close(); }}>{dot(b.id)}{b.name}</MenuItem>
              ))}
            </Dropdown>
            <div className="flex gap-2">
              <Dropdown label="Month" value={monthLabel(month)} width="w-36" shrink>
                {(close) => (
                  <div className="max-h-56 overflow-y-auto">
                    {[...months].reverse().map((w) => (
                      <MenuItem key={w} selected={w === month} onClick={() => { setPicked(w); close(); }}>{monthLabel(w)}</MenuItem>
                    ))}
                  </div>
                )}
              </Dropdown>
              <Dropdown label="Type" value={KIND[kind]} width="w-40" align="right" shrink>
                {(close) => KINDS.map((k) => (
                  <MenuItem key={k} selected={k === kind} onClick={() => { setKind(k); close(); }}>{KIND[k]}</MenuItem>
                ))}
              </Dropdown>
            </div>
            <input className={field} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="Name" aria-label="Name" autoFocus />
            <input className={field} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Note (optional)" aria-label="Note" />
            {error && <p className="px-1 text-xs text-red-700">{error}</p>}
            <div className="flex justify-end gap-1.5 pt-0.5">
              <button type="button" onClick={() => setOpen(false)} className="rounded-full px-3.5 py-1.5 text-sm ring-1 ring-[#e4dfec] hover:bg-lavender-50">Cancel</button>
              <button type="submit" disabled={busy || !label.trim()} className="flex items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-sm font-medium text-white hover:bg-ink/90 disabled:opacity-50">
                {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                Add
              </button>
            </div>
          </form>
        </Panel>
      )}
    </div>
  );
}
