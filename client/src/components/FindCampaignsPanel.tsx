// "Find campaigns" dropdown, built like Add milestone: a brand, a month or a range of months (From /
// To), and optional keywords ("new model giveaway"), then a web search. Finds show underneath with what,
// when and their sources; add a link the search can't reach (the brand's Instagram post), then Keep
// puts it on the timeline. Nothing found on the web reaches the timeline without Keep.
// "All campaigns" lists every find: keep the ones waiting, or remove any for good (a removed find can
// be found again by a later search).
import { Check, ExternalLink, Globe, Loader2, Plus, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { BRANDS, CATEGORY_VIEW, WAVES, isOfficialSource, waveLabel, type BrandId } from "../../../lib/domain.ts";
import { labs, type CampaignSearch, type CampaignSuggestion } from "../api.ts";
import { KIND } from "./CampaignFinder.tsx";
import { Dropdown, MenuItem, Panel } from "./Menu.tsx";

const LAST = WAVES.length - 1;
const MONTHS = WAVES.map((_, i) => i);
const month = (i: number) => WAVES[i].slice(0, 7);
const DROPPED: Record<string, string> = {
  not_verified: "couldn't be confirmed", not_a_campaign: "not a campaign", too_few_sources: "too few trusted sources",
  outside_survey: "outside the months", duplicate: "already found", unreadable: "unreadable",
};
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
const colorOf = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";
const dot = (id: string) => <span className="size-2.5 shrink-0 rounded-full" style={{ background: colorOf(id) }} />;

/** The dropdown's contents (the pill and open/close live in FindCampaigns). */
export function FindCampaignsPanel({ viewId, onBusy, onChanged }: {
  viewId: string;
  /** Tells the pill a search is running (the dropdown may be closed meanwhile). */
  onBusy: (busy: boolean, found?: number) => void;
  /** A search finished or a find was kept: reload the timeline and highlight the brand. */
  onChanged: (brandId: string) => void;
}) {
  const [brand, setBrand] = useState<BrandId>(CATEGORY_VIEW.account_brand_id as BrandId);
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(LAST);
  const [keywords, setKeywords] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(CampaignSearch & { brand: BrandId }) | null>(null);
  const [tab, setTab] = useState<"search" | "all">("search");
  const [all, setAll] = useState<CampaignSuggestion[] | null>(null);
  const [listRev, setListRev] = useState(0);
  const whole = from === 0 && to === LAST;
  // Loaded at the start (for the tab's count), after every change, and each time the tab is opened.
  useEffect(() => {
    let live = true;
    labs.campaigns(viewId).then((l) => live && setAll(l)).catch(() => live && setAll([]));
    return () => { live = false; };
  }, [viewId, listRev, tab]);
  /** A find was kept or removed: reload the timeline and the list. */
  const changed = (brandId: string) => { onChanged(brandId); setListRev((r) => r + 1); };

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null); setResult(null); onBusy(true);
    let found = 0;
    try {
      const r = await labs.findCampaigns(viewId, { brand_id: brand, keywords: keywords.trim() || undefined, ...(whole ? {} : { from: month(from), to: month(to) }) });
      found = r.found.length;
      setResult({ ...r, brand });
      changed(brand);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false); onBusy(false, found);
    }
  };

  // Month lists scroll rather than run past the dropdown.
  const months = (selected: number, pick: (i: number) => void) => (close: () => void) => (
    <div className="max-h-56 overflow-y-auto">
      {MONTHS.map((i) => (
        <MenuItem key={i} selected={i === selected} onClick={() => { pick(i); close(); }}>{waveLabel(i)}</MenuItem>
      ))}
    </div>
  );
  const left = result ? Object.entries(result.dropped).filter(([, n]) => n > 0) : [];
  const leftCount = left.reduce((s, [, n]) => s + n, 0);

  const sorted = [...(all ?? [])].sort((a, b) => a.brand_name.localeCompare(b.brand_name) || a.period.localeCompare(b.period) || a.id - b.id);

  return (
    <Panel width="w-96" align="right">
      <div className="mx-3 mb-1.5 mt-0.5 flex rounded-full bg-[#efecf3] p-0.5 text-xs" role="tablist">
        {([["search", "Search"], ["all", `All campaigns${all ? ` (${all.length})` : ""}`]] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex-1 rounded-full px-3 py-1.5 transition ${tab === id ? "bg-white font-semibold shadow-sm" : "text-ink-soft hover:text-ink"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "all" && (
        <div className="px-3 pb-1.5">
          {all === null ? (
            <p className="py-2 text-xs text-ink-soft">Loading…</p>
          ) : sorted.length === 0 ? (
            <p className="py-2 text-xs text-ink-soft">No campaigns yet. Search to find some.</p>
          ) : (
            <div className="max-h-[55vh] space-y-2 overflow-y-auto pr-0.5">
              {sorted.map((f) => <FindCard key={f.id} viewId={viewId} find={f} showBrand onChanged={() => changed(f.brand_id)} />)}
            </div>
          )}
        </div>
      )}

      <div className={tab === "search" ? undefined : "hidden"}>
      <form onSubmit={search} className="space-y-2 px-3 py-1.5" aria-label="Find campaigns">
        <Dropdown label="Brand" value={BRANDS.find((b) => b.id === brand)!.name} width="w-full">
          {(close) => (
            <div className="max-h-64 overflow-y-auto">
              {BRANDS.map((b) => (
                <MenuItem key={b.id} selected={b.id === brand} onClick={() => { setBrand(b.id); close(); }}>{dot(b.id)}{b.name}</MenuItem>
              ))}
            </div>
          )}
        </Dropdown>
        {/* One month (the same in both) or a range. Moving one past the other moves both. */}
        <div className="flex gap-2">
          <Dropdown label="From" value={waveLabel(from)} width="w-36" shrink>
            {months(from, (i) => { setFrom(i); if (i > to) setTo(i); })}
          </Dropdown>
          <Dropdown label="To" value={waveLabel(to)} width="w-36" align="right" shrink>
            {months(to, (i) => { setTo(i); if (i < from) setFrom(i); })}
          </Dropdown>
        </div>
        <label className="flex h-12 flex-col justify-center rounded-xl border border-[#e4dfec] bg-white px-3.5 transition focus-within:border-lavender-500 hover:border-lavender-300">
          <span className="text-[10px] leading-tight text-ink-soft">Keywords (optional)</span>
          <input
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
            maxLength={80}
            placeholder="e.g. new model giveaway, price drop, etc."
            style={{ outline: "none" }}
            className="min-w-0 bg-transparent text-sm leading-snug placeholder:text-ink-soft/60"
          />
        </label>
        <div className="flex items-center justify-end gap-2 pt-0.5">
          {busy && <span className="flex-1 text-[11px] leading-snug text-ink-soft">Searching the web, then checking each find…</span>}
          <button type="submit" disabled={busy} className="flex items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-sm font-medium text-white hover:bg-ink/90 disabled:opacity-60">
            {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Globe className="size-3.5" aria-hidden />}
            {busy ? "Searching…" : "Search"}
          </button>
        </div>
        {error && <p className="rounded-lg bg-red-100 px-3 py-2 text-xs text-red-ok">{error}</p>}
      </form>

      {result && (
        <div className="mx-3 mb-1.5 mt-1 border-t border-[#ece7f3] pt-2.5">
          <p className="mb-2 px-0.5 text-[13px]">
            <b className="font-semibold">{result.found.length ? `${result.found.length} found` : "Nothing new found"}</b>
            <span className="text-ink-soft"> for {BRANDS.find((b) => b.id === result.brand)?.name}</span>
            {leftCount > 0 && <span className="text-ink-soft" title={left.map(([k, n]) => `${n} ${DROPPED[k] ?? k}`).join(", ")}> · {leftCount} left out</span>}
          </p>
          {result.found.length ? (
            <div className="max-h-[45vh] space-y-2 overflow-y-auto pr-0.5">
              {result.found.map((f) => <FindCard key={f.id} viewId={viewId} find={f} onChanged={() => changed(f.brand_id)} />)}
            </div>
          ) : (
            <p className="px-0.5 text-xs text-ink-soft">Try other keywords or more months.</p>
          )}
        </div>
      )}
      </div>
    </Panel>
  );
}

/**
 * One find: what, when, sources (official first), extra links. Not kept yet: Keep or Remove. Kept (on
 * the timeline): Remove. Remove deletes it for good, so a later search can find it again.
 */
function FindCard({ viewId, find: f, onChanged, showBrand }: { viewId: string; find: CampaignSuggestion; onChanged: () => void; showBrand?: boolean }) {
  const [status, setStatus] = useState<"pending" | "kept" | "removed">(f.status === "kept" ? "kept" : "pending");
  const [busy, setBusy] = useState(false);
  const [links, setLinks] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const addLink = (e: FormEvent) => {
    e.preventDefault();
    try {
      const u = new URL(draft.trim());
      if (!/^https?:$/.test(u.protocol)) throw new Error();
      if (![...f.sources, ...links].some((x) => x.replace(/\/+$/, "") === u.href.replace(/\/+$/, ""))) setLinks([...links, u.href]);
      setDraft(""); setAdding(false); setError(null);
    } catch {
      setError("Paste a full web link, starting https://");
    }
  };
  const act = async (action: "keep" | "remove") => {
    setBusy(true); setError(null);
    try {
      if (action === "keep") await labs.reviewCampaign(viewId, f.id, "keep", links);
      else await labs.removeCampaign(viewId, f.id);
      setStatus(action === "keep" ? "kept" : "removed");
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const open = status === "pending";

  return (
    <div className={`rounded-xl bg-white p-3 text-sm ring-1 ring-[#e4dfec] ${status === "removed" ? "opacity-50" : ""}`}>
      <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-soft">
        {dot(f.brand_id)}
        {showBrand && <span className="text-ink">{f.brand_name}</span>}
        <span className="rounded-full bg-lavender-100 px-2 py-px text-ink">{KIND[f.kind] ?? f.kind}</span>
        <span>{f.dates ?? waveLabel(WAVES.indexOf(f.period))}</span>
      </div>
      <p className="leading-snug">{f.label}</p>
      {f.detail && <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-ink-soft" title={f.detail}>{f.detail}</p>}

      <div className="mt-2 flex flex-wrap items-center gap-1">
        {[...f.sources, ...links].map((u) => (
          <a key={u} href={u} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 rounded-full bg-[#f4f1f9] px-2 py-px text-[11px] hover:bg-lavender-100">
            {host(u)}{isOfficialSource(f.brand_id as BrandId, u) && <span className="text-lavender-700">· official</span>}{links.includes(u) && <span className="text-ink-soft">· added</span>}
            <ExternalLink className="size-3" aria-hidden />
          </a>
        ))}
        {open && links.length < 3 && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1 rounded-full px-2 py-px text-[11px] text-lavender-700 hover:bg-lavender-50">
            <Plus className="size-3" aria-hidden /> Add link
          </button>
        )}
      </div>
      {adding && (
        <form onSubmit={addLink} className="mt-2 flex gap-1.5">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Paste a link, e.g. an Instagram post"
            aria-label="Link to add"
            className="h-8 min-w-0 flex-1 rounded-full border border-[#e4dfec] bg-white px-3 text-xs focus:border-lavender-500 focus:outline-none"
          />
          <button type="submit" className="rounded-full bg-lavender-100 px-3 text-xs font-medium hover:bg-lavender-300/60">Add</button>
          <button type="button" onClick={() => { setAdding(false); setDraft(""); setError(null); }} aria-label="Cancel" className="rounded-full px-1.5 hover:bg-lavender-50"><X className="size-3.5" /></button>
        </form>
      )}

      <div className="mt-2.5 flex items-center gap-1.5 border-t border-[#efeaf5] pt-2.5">
        {status === "removed" ? (
          <span className="text-xs text-ink-soft">Removed</span>
        ) : (
          <>
            {open ? (
              <button type="button" disabled={busy} onClick={() => act("keep")} className="rounded-full bg-ink px-3 py-1 text-xs font-medium text-white hover:bg-ink/90 disabled:opacity-60">Keep</button>
            ) : (
              <span className="mr-1 flex items-center gap-1 text-xs font-medium text-mint-600"><Check className="size-3.5" aria-hidden /> On the timeline</span>
            )}
            <button type="button" disabled={busy} onClick={() => act("remove")} className="rounded-full px-3 py-1 text-xs font-medium ring-1 ring-[#e4dfec] hover:bg-lavender-50 disabled:opacity-60">Remove</button>
          </>
        )}
        {error && <span className="ml-auto text-xs text-red-ok">{error}</span>}
      </div>
    </div>
  );
}
