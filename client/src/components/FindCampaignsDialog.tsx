// "Find campaigns" pop-up: pick a brand, optionally narrow by keywords ("win a Prelude") and a rough
// time frame, then web-search. Each find shows what it was, when and its sources; add a link the
// search can't reach (the brand's Instagram post), then Keep puts it on the timeline. Nothing found on
// the web reaches the timeline without Keep. The pop-up keeps its state while closed, so a search can
// finish in the background and be reviewed later.
import { Check, ExternalLink, Globe, Loader2, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { BRANDS, CATEGORY_VIEW, WAVES, isOfficialSource, waveLabel, type BrandId } from "../../../lib/domain.ts";
import { labs, type CampaignSearch, type CampaignSuggestion } from "../api.ts";
import { KIND } from "./CampaignFinder.tsx";
import { Dropdown, MenuItem } from "./Menu.tsx";

const LAST = WAVES.length - 1;
const month = (i: number) => WAVES[i].slice(0, 7);
const span = (a: number, b: number) => `${waveLabel(a)} – ${waveLabel(b)}`;
const yearStart = WAVES.findIndex((w) => w.startsWith(WAVES[LAST].slice(0, 4)));
/** Rough time frames, all inside the survey. */
const TIME_FRAMES = [
  { id: "any", label: "Any time", sub: span(0, LAST) },
  { id: "year", label: WAVES[LAST].slice(0, 4), sub: span(yearStart, LAST), from: month(yearStart), to: month(LAST) },
  { id: "6mo", label: "Last 6 months", sub: span(LAST - 5, LAST), from: month(LAST - 5), to: month(LAST) },
  { id: "3mo", label: "Last 3 months", sub: span(LAST - 2, LAST), from: month(LAST - 2), to: month(LAST) },
] as const;

const DROPPED: Record<string, string> = {
  not_verified: "couldn't be confirmed", not_a_campaign: "not a campaign", too_few_sources: "too few trusted sources",
  outside_survey: "outside the time frame", duplicate: "already found", unreadable: "unreadable",
};
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
const colorOf = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";
const field = "h-11 w-full rounded-xl border border-[#e4dfec] bg-white px-3.5 text-sm placeholder:text-ink-soft/70 focus:border-lavender-500 focus:outline-none";

export function FindCampaignsDialog({ viewId, open, onClose, onBusy, onChanged }: {
  viewId: string; open: boolean; onClose: () => void;
  /** Tells the pill a search is running (the pop-up may be closed meanwhile). */
  onBusy: (busy: boolean, found?: number) => void;
  /** A search finished or a find was kept: reload the timeline and highlight the brand. */
  onChanged: (brandId: string) => void;
}) {
  const [brand, setBrand] = useState<BrandId>(CATEGORY_VIEW.account_brand_id as BrandId);
  const [keywords, setKeywords] = useState("");
  const [frame, setFrame] = useState<(typeof TIME_FRAMES)[number]["id"]>("any");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(CampaignSearch & { brand: BrandId }) | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const tf = TIME_FRAMES.find((t) => t.id === frame)!;
  const name = BRANDS.find((b) => b.id === brand)!.name;

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null); setResult(null); onBusy(true);
    let found = 0;
    try {
      const r = await labs.findCampaigns(viewId, { brand_id: brand, keywords: keywords.trim() || undefined, ...("from" in tf ? { from: tf.from, to: tf.to } : {}) });
      found = r.found.length;
      setResult({ ...r, brand });
      onChanged(brand);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false); onBusy(false, found);
    }
  };

  const left = result ? Object.entries(result.dropped).filter(([, n]) => n > 0) : [];
  const leftCount = left.reduce((s, [, n]) => s + n, 0);

  return (
    <div
      className={open ? "fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4" : "hidden"}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="find-title" className="max-h-[calc(100vh-2rem)] w-full max-w-xl overflow-y-auto rounded-3xl bg-[#fbf9f5] p-5 shadow-xl sm:p-6">
        <div className="mb-1 flex items-start justify-between gap-3">
          <h3 id="find-title" className="flex items-center gap-2 text-xl"><Globe className="size-5 text-lavender-700" aria-hidden /> Find campaigns</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-1.5 hover:bg-lavender-100"><X className="size-4" /></button>
        </div>
        <p className="mb-4 text-sm text-ink-soft">Search the web for a brand's campaigns in New Zealand. You choose what goes on the timeline.</p>

        <form onSubmit={search} className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <Dropdown label="Brand" value={name} width="w-full" shrink>
              {(close) => BRANDS.map((b) => (
                <MenuItem key={b.id} selected={b.id === brand} onClick={() => { setBrand(b.id); close(); }}>
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: b.color }} />{b.name}
                </MenuItem>
              ))}
            </Dropdown>
            <Dropdown label="Time frame" value={tf.id === "any" ? `Any time` : `${tf.label} · ${tf.sub}`} width="w-60" align="right" shrink>
              {(close) => TIME_FRAMES.map((t) => (
                <MenuItem key={t.id} selected={t.id === frame} onClick={() => { setFrame(t.id); close(); }}>
                  <span className="flex-1">{t.label}</span><span className="text-[11px] text-ink-soft">{t.sub}</span>
                </MenuItem>
              ))}
            </Dropdown>
          </div>
          <input
            ref={input}
            className={field}
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
            maxLength={80}
            placeholder="Keywords (optional), e.g. win a Prelude"
            aria-label="Keywords"
          />
          <div className="flex items-center justify-end gap-3 pt-0.5">
            {busy && <span className="flex-1 text-xs text-ink-soft">Searching the web, then checking each find. About a minute.</span>}
            <button type="submit" disabled={busy} className="flex items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-sm font-medium text-white hover:bg-ink/90 disabled:opacity-60">
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Globe className="size-4" aria-hidden />}
              {busy ? "Searching…" : "Search"}
            </button>
          </div>
        </form>

        {error && <p className="mt-3 rounded-xl bg-red-100 px-3 py-2 text-xs text-red-ok">{error}</p>}

        {result && (
          <div className="mt-5 border-t border-[#ece7f3] pt-4">
            <p className="mb-3 text-sm">
              <b className="font-semibold">{result.found.length ? `${result.found.length} found` : "Nothing new found"}</b>
              <span className="text-ink-soft"> for {BRANDS.find((b) => b.id === result.brand)?.name}</span>
              {leftCount > 0 && (
                <span className="text-ink-soft" title={left.map(([k, n]) => `${n} ${DROPPED[k] ?? k}`).join(", ")}> · {leftCount} left out</span>
              )}
            </p>
            <div className="space-y-2.5">
              {result.found.map((f) => <FindCard key={f.id} viewId={viewId} find={f} onKept={() => onChanged(f.brand_id)} />)}
            </div>
            {!result.found.length && <p className="text-xs text-ink-soft">Try other keywords or a wider time frame.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

/** One find: what, when, sources (official first), extra links, Keep / Dismiss. */
function FindCard({ viewId, find: f, onKept }: { viewId: string; find: CampaignSuggestion; onKept: () => void }) {
  const [status, setStatus] = useState<"pending" | "kept" | "dismissed" | "busy">(f.status);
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
  const review = async (action: "keep" | "dismiss") => {
    setStatus("busy"); setError(null);
    try {
      await labs.reviewCampaign(viewId, f.id, action, links);
      setStatus(action === "keep" ? "kept" : "dismissed");
      if (action === "keep") onKept();
    } catch (err) {
      setError((err as Error).message);
      setStatus("pending");
    }
  };
  const open = status === "pending" || status === "busy";
  const official = (u: string) => isOfficialSource(f.brand_id as BrandId, u);

  return (
    <div className={`rounded-2xl bg-white p-4 text-sm ring-1 ring-[#e4dfec] ${status === "dismissed" ? "opacity-50" : ""}`}>
      <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-soft">
        <span className="size-2.5 rounded-full" style={{ background: colorOf(f.brand_id) }} />
        <span>{f.brand_name}</span>
        <span className="rounded-full bg-lavender-100 px-2 py-0.5 text-[11px] text-ink">{KIND[f.kind] ?? f.kind}</span>
        <span>{f.dates ?? waveLabel(WAVES.indexOf(f.period))}</span>
      </div>
      <p className="text-[15px] leading-snug">{f.label}</p>
      {f.detail && <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">{f.detail}</p>}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {[...f.sources, ...links].map((u) => (
          <a key={u} href={u} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 rounded-full bg-[#f4f1f9] px-2.5 py-0.5 text-[11px] hover:bg-lavender-100">
            {host(u)}{official(u) && <span className="text-lavender-700">· official</span>}{links.includes(u) && <span className="text-ink-soft">· added</span>}
            <ExternalLink className="size-3" aria-hidden />
          </a>
        ))}
        {open && links.length < 3 && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-lavender-700 hover:bg-lavender-50">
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
            placeholder="Paste a link, e.g. the brand's Instagram post"
            aria-label="Link to add"
            className="h-9 min-w-0 flex-1 rounded-full border border-[#e4dfec] bg-white px-3 text-xs focus:border-lavender-500 focus:outline-none"
          />
          <button type="submit" className="rounded-full bg-lavender-100 px-3 text-xs font-medium hover:bg-lavender-300/60">Add</button>
          <button type="button" onClick={() => { setAdding(false); setDraft(""); setError(null); }} aria-label="Cancel" className="rounded-full px-2 hover:bg-lavender-50"><X className="size-3.5" /></button>
        </form>
      )}

      <div className="mt-3 flex items-center gap-1.5 border-t border-[#efeaf5] pt-3">
        {open ? (
          <>
            <button type="button" disabled={status === "busy"} onClick={() => review("keep")} className="rounded-full bg-ink px-3.5 py-1 text-xs font-medium text-white hover:bg-ink/90 disabled:opacity-60">Keep</button>
            <button type="button" disabled={status === "busy"} onClick={() => review("dismiss")} className="rounded-full px-3.5 py-1 text-xs font-medium ring-1 ring-[#e4dfec] hover:bg-lavender-50 disabled:opacity-60">Dismiss</button>
          </>
        ) : status === "kept" ? (
          <span className="flex items-center gap-1 text-xs font-medium text-mint-600"><Check className="size-3.5" aria-hidden /> On the timeline</span>
        ) : (
          <span className="text-xs text-ink-soft">Dismissed</span>
        )}
        {error && <span className="ml-auto text-xs text-red-ok">{error}</span>}
      </div>
    </div>
  );
}
