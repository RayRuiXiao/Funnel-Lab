// "Find campaigns" dropdown, built like Add milestone, with two tabs:
//   Search         a brand, a month or a range of months (From / To) and optional keywords ("new model
//                  giveaway"), then a web search. Finds show underneath with what, when and their
//                  sources; add a link the search can't reach (the brand's Instagram post), then Add
//                  puts it on the timeline. Nothing found on the web reaches the timeline without Add.
//   All campaigns  everything: web finds, the market calendar and milestones added by hand, filtered by
//                  brand (all selected at first). Add puts an item on the timeline, Remove takes it off
//                  (it stays listed, so it can be added back), Delete clears a web find or a hand-added
//                  milestone for good.
import { Check, ExternalLink, Globe, Loader2, Plus, X } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { BRANDS, CATEGORY_VIEW, WAVES, isOfficialSource, monthLabel, type BrandId } from "../../../lib/domain.ts";
import { labs, type CampaignSearch, type CampaignSuggestion, type MarketEvent } from "../api.ts";
import { KIND } from "./CampaignFinder.tsx";
import { Dropdown, MenuItem, Panel } from "./Menu.tsx";

const LAST = WAVES.length - 1;
const MONTHS = WAVES.map((_, i) => i);
const month = (i: number) => WAVES[i].slice(0, 7);
const DROPPED: Record<string, string> = {
  not_verified: "couldn't be confirmed", not_a_campaign: "not a campaign", too_few_sources: "too few trusted sources",
  outside_survey: "outside the months", unreadable: "unreadable",
};
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
const colorOf = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";
const dot = (id: string) => <span className="size-2.5 shrink-0 rounded-full" style={{ background: colorOf(id) }} />;
const button = {
  dark: "rounded-full bg-ink px-3 py-1 text-xs font-medium text-white hover:bg-ink/90 disabled:opacity-60",
  plain: "rounded-full px-3 py-1 text-xs font-medium ring-1 ring-[#e4dfec] hover:bg-lavender-50 disabled:opacity-60",
};
const onTimeline = <span className="mr-1 flex items-center gap-1 text-xs font-medium text-mint-600"><Check className="size-3.5" aria-hidden /> On the timeline</span>;

/** The dropdown's contents (the pill and open/close live in FindCampaigns). */
export function FindCampaignsPanel({ viewId, onBusy, onChanged }: {
  viewId: string;
  /** Tells the pill a search is running (the dropdown may be closed meanwhile). */
  onBusy: (busy: boolean, found?: number) => void;
  /** Something was found, added, removed or deleted: reload the timeline and highlight the brand. */
  onChanged: (brandId: string) => void;
}) {
  const [tab, setTab] = useState<"search" | "all">("search");
  const [count, setCount] = useState<number | null>(null);
  const [listRev, setListRev] = useState(0);
  const changed = (brandId: string) => { onChanged(brandId); setListRev((r) => r + 1); };

  return (
    <Panel width="w-96" align="right">
      <div className="mx-3 mb-1.5 mt-0.5 flex rounded-full bg-[#efecf3] p-0.5 text-xs" role="tablist">
        {([["search", "Search"], ["all", `All campaigns${count !== null ? ` (${count})` : ""}`]] as const).map(([id, label]) => (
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
      {/* Both stay mounted, so a search's results and the brand filter survive switching tabs. */}
      <div className={tab === "search" ? undefined : "hidden"}><SearchTab viewId={viewId} onBusy={onBusy} onChanged={changed} /></div>
      <div className={tab === "all" ? undefined : "hidden"}>
        <AllCampaigns viewId={viewId} reload={`${listRev}|${tab}`} onCount={setCount} onChanged={changed} />
      </div>
    </Panel>
  );
}

function SearchTab({ viewId, onBusy, onChanged }: { viewId: string; onBusy: (busy: boolean, found?: number) => void; onChanged: (brandId: string) => void }) {
  const [brand, setBrand] = useState<BrandId>(CATEGORY_VIEW.account_brand_id as BrandId);
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(LAST);
  const [keywords, setKeywords] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(CampaignSearch & { brand: BrandId }) | null>(null);
  const whole = from === 0 && to === LAST;

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null); setResult(null); onBusy(true);
    let found = 0;
    try {
      const r = await labs.findCampaigns(viewId, { brand_id: brand, keywords: keywords.trim() || undefined, ...(whole ? {} : { from: month(from), to: month(to) }) });
      found = r.found.length;
      setResult({ ...r, brand });
      onChanged(brand);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false); onBusy(false, found);
    }
  };

  // Month lists scroll rather than run on.
  const months = (selected: number, pick: (i: number) => void) => (close: () => void) => (
    <div className="max-h-56 overflow-y-auto">
      {MONTHS.map((i) => (
        <MenuItem key={i} selected={i === selected} onClick={() => { pick(i); close(); }}>{monthLabel(i)}</MenuItem>
      ))}
    </div>
  );
  const left = result ? Object.entries(result.dropped).filter(([, n]) => n > 0) : [];
  const leftCount = left.reduce((s, [, n]) => s + n, 0);

  return (
    <>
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
          <Dropdown label="From" value={monthLabel(from)} width="w-36" shrink>
            {months(from, (i) => { setFrom(i); if (i > to) setTo(i); })}
          </Dropdown>
          <Dropdown label="To" value={monthLabel(to)} width="w-36" align="right" shrink>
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
            <b className="font-semibold">{result.found.length ? `${result.found.length} found` : "Nothing found"}</b>
            <span className="text-ink-soft"> for {BRANDS.find((b) => b.id === result.brand)?.name}</span>
            {leftCount > 0 && <span className="text-ink-soft" title={left.map(([k, n]) => `${n} ${DROPPED[k] ?? k}`).join(", ")}> · {leftCount} left out</span>}
          </p>
          {result.found.length ? (
            <div className="max-h-[45vh] space-y-2 overflow-y-auto pr-0.5">
              {result.found.map((f) => <FindCard key={f.id} viewId={viewId} find={f} onChanged={() => onChanged(f.brand_id)} />)}
            </div>
          ) : (
            <p className="px-0.5 text-xs text-ink-soft">Try other keywords or more months.</p>
          )}
        </div>
      )}
    </>
  );
}

type Item =
  | { type: "find"; key: string; brand_id: string; period: string; find: CampaignSuggestion }
  | { type: "event"; key: string; brand_id: string; period: string; event: MarketEvent };

/** Everything that is or could be on the timeline, filtered by brand (every brand selected at first). */
function AllCampaigns({ viewId, reload, onCount, onChanged }: { viewId: string; reload: string; onCount: (n: number) => void; onChanged: (brandId: string) => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<Set<string>>(() => new Set(BRANDS.map((b) => b.id)));

  // Loaded at the start (for the tab's count), after every change, and each time the tab is opened.
  useEffect(() => {
    let live = true;
    Promise.all([labs.campaigns(viewId), labs.events(viewId, true)])
      .then(([finds, events]) => {
        if (!live) return;
        const all: Item[] = [
          // Keys carry the state, so a card refreshes when something else (a marker's card) changes it.
          ...finds.map((f) => ({ type: "find" as const, key: `f${f.id}:${f.status}`, brand_id: f.brand_id, period: f.period, find: f })),
          // Kept web finds are already in `finds`; the rest are the market calendar and hand-added milestones.
          ...events.filter((e) => e.source !== "web").map((e) => ({ type: "event" as const, key: `e${e.id}:${e.hidden}`, brand_id: e.brand_id, period: e.period, event: e })),
        ].sort((a, b) => a.period.localeCompare(b.period) || a.brand_id.localeCompare(b.brand_id));
        setItems(all); setError(null); onCount(all.length);
      })
      .catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [viewId, reload, onCount]);

  const allShown = shown.size === BRANDS.length;
  const toggle = (id: string) => setShown((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const visible = (items ?? []).filter((i) => shown.has(i.brand_id));
  const chip = (on: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] ring-1 transition ${on ? "bg-white font-medium text-ink ring-lavender-300" : "bg-transparent text-ink-soft ring-[#e4dfec] hover:bg-white/60"}`;

  return (
    <div className="px-3 pb-1.5">
      <div className="mb-2 flex flex-wrap gap-1" aria-label="Brands">
        <button type="button" aria-pressed={allShown} onClick={() => setShown(new Set(BRANDS.map((b) => b.id)))} className={chip(allShown)}>All</button>
        {BRANDS.map((b) => (
          <button key={b.id} type="button" aria-pressed={shown.has(b.id)} onClick={() => toggle(b.id)} className={chip(shown.has(b.id))}>
            <span className={`size-2 rounded-full ${shown.has(b.id) ? "" : "opacity-40"}`} style={{ background: b.color }} />{b.name}
          </button>
        ))}
      </div>
      {error ? (
        <p className="py-2 text-xs text-red-ok">{error}</p>
      ) : items === null ? (
        <p className="py-2 text-xs text-ink-soft">Loading…</p>
      ) : visible.length === 0 ? (
        <p className="py-2 text-xs text-ink-soft">{shown.size ? "No campaigns for these brands yet." : "Pick a brand to see its campaigns."}</p>
      ) : (
        <div className="max-h-[50vh] space-y-2 overflow-y-auto pr-0.5">
          {visible.map((i) => (i.type === "find"
            ? <FindCard key={i.key} viewId={viewId} find={i.find} showBrand onChanged={() => onChanged(i.brand_id)} />
            : <EventCard key={i.key} viewId={viewId} event={i.event} onChanged={() => onChanged(i.brand_id)} />))}
        </div>
      )}
    </div>
  );
}

/** The card both kinds of item share: brand, type, when, what, details, sources, then the actions. */
function Card({ brandId, brandName, kind, when, label, detail, sources, extra = [], origin, faded, children }: {
  brandId: string; brandName?: string; kind: string; when: string; label: string; detail: string | null; sources: string[];
  extra?: string[]; origin?: string; faded?: boolean; children: ReactNode;
}) {
  return (
    <div className={`rounded-xl bg-white p-3 text-sm ring-1 ring-[#e4dfec] ${faded ? "opacity-50" : ""}`}>
      <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-soft">
        {dot(brandId)}
        {brandName && <span className="text-ink">{brandName}</span>}
        <span className="rounded-full bg-lavender-100 px-2 py-px text-ink">{KIND[kind] ?? kind}</span>
        <span>{when}</span>
        {origin && <span className="ml-auto">{origin}</span>}
      </div>
      <p className="leading-snug">{label}</p>
      {detail && <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-ink-soft" title={detail}>{detail}</p>}
      {(sources.length > 0 || extra.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {[...sources, ...extra].map((u) => (
            <a key={u} href={u} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 rounded-full bg-[#f4f1f9] px-2 py-px text-[11px] hover:bg-lavender-100">
              {host(u)}{isOfficialSource(brandId as BrandId, u) && <span className="text-lavender-700">· official</span>}{extra.includes(u) && <span className="text-ink-soft">· added</span>}
              <ExternalLink className="size-3" aria-hidden />
            </a>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * A web find. Not on the timeline: Add (with any links you paste) or Delete (for good; a later search
 * can find it again). On the timeline: Remove (it goes back to the finds, ready to add again).
 */
function FindCard({ viewId, find: f, onChanged, showBrand }: { viewId: string; find: CampaignSuggestion; onChanged: () => void; showBrand?: boolean }) {
  const [state, setState] = useState<"pending" | "kept" | "deleted">(f.status === "kept" ? "kept" : "pending");
  const [eventId, setEventId] = useState(f.event_id);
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
  const act = async (action: "add" | "remove" | "delete") => {
    setBusy(true); setError(null);
    try {
      if (action === "add") {
        const kept = await labs.reviewCampaign(viewId, f.id, "keep", links);
        setEventId(kept.event_id); setState("kept");
      } else if (action === "remove") {
        if (eventId) await labs.deleteMilestone(viewId, eventId); // a kept campaign: back to the finds
        setState("pending");
      } else {
        await labs.removeCampaign(viewId, f.id);
        setState("deleted");
      }
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      brandId={f.brand_id} brandName={showBrand ? f.brand_name : undefined} kind={f.kind} when={f.dates ?? monthLabel(WAVES.indexOf(f.period))}
      label={f.label} detail={f.detail} sources={f.sources} extra={links} origin="Web find" faded={state === "deleted"}
    >
      {state === "pending" && links.length < 3 && !adding && (
        <button type="button" onClick={() => setAdding(true)} className="mt-1 inline-flex items-center gap-1 rounded-full px-2 py-px text-[11px] text-lavender-700 hover:bg-lavender-50">
          <Plus className="size-3" aria-hidden /> Add link
        </button>
      )}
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
        {state === "deleted" ? (
          <span className="text-xs text-ink-soft">Deleted</span>
        ) : state === "kept" ? (
          <>{onTimeline}<button type="button" disabled={busy} onClick={() => act("remove")} className={button.plain}>Remove</button></>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => act("add")} className={button.dark}>Add</button>
            <button type="button" disabled={busy} onClick={() => act("delete")} className={button.plain}>Delete</button>
          </>
        )}
        {error && <span className="ml-auto text-xs text-red-ok">{error}</span>}
      </div>
    </Card>
  );
}

/**
 * A market calendar event or a milestone added by hand. Remove takes it off the timeline and Add puts
 * it back; a hand-added milestone that's off the timeline can also be deleted for good.
 */
function EventCard({ viewId, event: e, onChanged }: { viewId: string; event: MarketEvent; onChanged: () => void }) {
  const [hidden, setHidden] = useState(e.hidden);
  const [deleted, setDeleted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, after: () => void) => {
    setBusy(true); setError(null);
    try { await fn(); after(); onChanged(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card
      brandId={e.brand_id} brandName={e.brand_name} kind={e.kind} when={e.dates ?? monthLabel(WAVES.indexOf(e.period))}
      label={e.label} detail={e.detail} sources={e.sources} origin={e.source === "manual" ? "Added by your team" : "Market calendar"} faded={deleted}
    >
      <div className="mt-2.5 flex items-center gap-1.5 border-t border-[#efeaf5] pt-2.5">
        {deleted ? (
          <span className="text-xs text-ink-soft">Deleted</span>
        ) : !hidden ? (
          <>{onTimeline}<button type="button" disabled={busy} onClick={() => run(() => labs.setEventHidden(viewId, e.id, true), () => setHidden(true))} className={button.plain}>Remove</button></>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => run(() => labs.setEventHidden(viewId, e.id, false), () => setHidden(false))} className={button.dark}>Add</button>
            {e.source === "manual" && (
              <button type="button" disabled={busy} onClick={() => run(() => labs.deleteMilestone(viewId, e.id), () => setDeleted(true))} className={button.plain}>Delete</button>
            )}
          </>
        )}
        {error && <span className="ml-auto text-xs text-red-ok">{error}</span>}
      </div>
    </Card>
  );
}
