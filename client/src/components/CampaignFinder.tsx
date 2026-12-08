// Campaigns on the Timeline, shown like Tracksuit's milestones: a dashed line through the chart
// with a marker on top. "Find campaigns" opens a dropdown that web-searches one brand (optionally by
// keywords and months); finds appear there and as dashed markers, and only join the timeline when
// someone clicks Keep (in the dropdown or on the marker's card). Milestones added by
// hand (AddMilestone.tsx) are solid, and their card has Delete.
import { ExternalLink, Globe, Loader2, X } from "lucide-react";
import { useRef, useState } from "react";
import { BRANDS, isOfficialSource, waveLabel, type BrandId } from "../../../lib/domain.ts";
import { labs } from "../api.ts";
import { FindCampaignsPanel } from "./FindCampaignsPanel.tsx";
import { usePopover } from "./Menu.tsx";

/** A marker on the chart: a market event, or a web find waiting for review. */
export interface Mark {
  key: string; id: number; wave: number; brand_id: string; brand_name: string; kind: string; label: string;
  status: "logged" | "web" | "manual" | "pending"; url: string | null; sources: string[]; retailer: string | null; detail: string | null; dates: string | null;
}
export interface ActiveMark { mark: Mark; left: number; top: number; pinned: boolean }

export const KIND: Record<string, string> = { promotion: "Promotion", pricing: "Price change", campaign: "Campaign", product: "Product", seasonality: "Season" };
const colorOf = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

/**
 * "Find campaigns" pill for the chart header: a dropdown like Add milestone (brand, months, keywords,
 * then the finds). It stays mounted while closed, so a search can finish in the background and its
 * finds are still there when it's reopened; if it finishes closed, "N found" invites a look.
 */
export function FindCampaigns({ viewId, onSearched }: { viewId: string; onSearched: (brandId: string) => void }) {
  const { open, setOpen, ref } = usePopover();
  const [busy, setBusy] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const openRef = useRef(open);
  openRef.current = open;
  return (
    <div className="flex items-center gap-3">
      {!open && unseen > 0 && <span className="text-xs text-ink-soft">{unseen} found</span>}
      <div className="relative" ref={ref}>
        <button
          type="button"
          onClick={() => { setOpen((o) => !o); setUnseen(0); }}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="flex h-9 items-center gap-1.5 rounded-full border border-[#e4dfec] bg-white px-3.5 text-sm transition hover:border-lavender-300"
        >
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Globe className="size-4" aria-hidden />}
          Find campaigns
        </button>
        {/* On phones the pill wraps to the left of the row, so the dropdown opens from its left edge. */}
        <div className={open ? "max-sm:[&>[role=menu]]:right-auto max-sm:[&>[role=menu]]:left-0 max-sm:[&>[role=menu]]:max-w-[calc(100vw-4rem)]" : "hidden"}>
          <FindCampaignsPanel
            viewId={viewId}
            onBusy={(b, found = 0) => { setBusy(b); if (!b && !openRef.current) setUnseen(found); }}
            onChanged={onSearched}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Card under a marker. Hover: the name and when. Click: the full story (what they did, where,
 * when, source), plus Keep / Dismiss for a web find, or Delete for a milestone added by hand.
 */
export function MarkCard({ viewId, active, onClose, onReviewed }: { viewId: string; active: ActiveMark; onClose: () => void; onReviewed: () => void }) {
  const { mark: m, left, top, pinned } = active;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const review = async (action: "keep" | "dismiss") => {
    setBusy(true); setError(null);
    try {
      await labs.reviewCampaign(viewId, m.id, action);
      onReviewed();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true); setError(null);
    try {
      await labs.deleteMilestone(viewId, m.id);
      onReviewed();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const flip = left > 55;
  const when = m.dates ?? waveLabel(m.wave);
  const facts = [KIND[m.kind] ?? m.kind, m.retailer, when].filter(Boolean) as string[];

  return (
    <div
      role={pinned ? "dialog" : "tooltip"}
      aria-label={pinned ? m.label : undefined}
      className={`absolute z-20 rounded-xl bg-white text-xs shadow-[0_8px_24px_rgba(59,47,92,0.12)] ring-1 ring-[#e4dfec] ${pinned ? "w-80 p-4" : "pointer-events-none w-60 p-3"}`}
      style={{ top: `calc(${top}% + 12px)`, ...(flip ? { right: `${100 - left - 3}%` } : { left: `${left - 3}%` }) }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-ink-soft">
        <span className="size-2.5 rounded-full" style={{ background: colorOf(m.brand_id) }} />
        <span className="flex-1">{m.brand_name}</span>
        {pinned && <button type="button" onClick={onClose} aria-label="Close" className="-m-1 rounded p-1 hover:bg-lavender-50"><X className="size-3.5" /></button>}
      </div>
      <p className={`leading-snug ${pinned ? "text-base" : "text-sm"}`}>{m.label}</p>

      {!pinned ? (
        <p className="mt-1 text-ink-soft">{when} · click for details</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {facts.map((f) => <span key={f} className="rounded-full bg-lavender-100 px-2 py-0.5 text-[11px]">{f}</span>)}
          </div>
          {m.detail && <p className="mt-2.5 text-[13px] leading-relaxed text-ink">{m.detail}</p>}
          {m.sources.length > 0 && (
            <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-ink-soft">
              {m.sources.length > 1 ? "Sources:" : "Source:"}
              {m.sources.map((u) => (
                <a key={u} href={u} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 underline decoration-dotted hover:text-ink">
                  {host(u)}{isOfficialSource(m.brand_id as BrandId, u) && <span className="no-underline"> (official)</span>} <ExternalLink className="size-3" aria-hidden />
                </a>
              ))}
            </p>
          )}
          {m.status === "pending" && (
            <div className="mt-3 flex items-center gap-1.5 border-t border-[#efeaf5] pt-3">
              <button type="button" disabled={busy} onClick={() => review("keep")} className="rounded-full bg-ink px-3 py-1 font-medium text-white hover:bg-ink/90 disabled:opacity-60">Keep</button>
              <button type="button" disabled={busy} onClick={() => review("dismiss")} className="rounded-full px-3 py-1 font-medium ring-1 ring-[#e4dfec] hover:bg-lavender-50 disabled:opacity-60">Dismiss</button>
              <span className="ml-auto text-[11px] text-ink-soft">Found on the web</span>
            </div>
          )}
          {m.status === "manual" && (
            <div className="mt-3 flex items-center gap-1.5 border-t border-[#efeaf5] pt-3">
              <button type="button" disabled={busy} onClick={remove} className="rounded-full px-3 py-1 font-medium ring-1 ring-[#e4dfec] hover:bg-lavender-50 disabled:opacity-60">Delete</button>
              <span className="ml-auto text-[11px] text-ink-soft">Added by your team</span>
            </div>
          )}
        </>
      )}
      {error && <p className="mt-1.5 text-red-700">{error}</p>}
    </div>
  );
}
