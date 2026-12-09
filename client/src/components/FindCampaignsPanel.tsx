// "Find campaigns" dropdown, built like Add milestone, with two tabs:
//   Search         a brand, a month or a range of months (From / To) and optional keywords ("new model
//                  giveaway"), then a web search. Finds show underneath with what, when and their
//                  sources; Add puts one on the timeline. Nothing found reaches it without Add.
//   All campaigns  everything that is or could be on the timeline, grouped by month. Brand chips filter
//                  it: from All, a click shows just that brand; more clicks add brands. Add puts an item
//                  on the timeline, Remove takes it off (it stays listed, so it can be added back), Delete
//                  clears a web find or a hand-added milestone for good.
// Every card has Edit, to correct its name, details and links (e.g. add the brand's Instagram post).
import { Check, ExternalLink, Globe, Loader2, Pencil, X } from "lucide-react";
import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { BRANDS, CATEGORY_VIEW, LATEST_YEAR_START, WAVES, isOfficialSource, monthLabel, type BrandId } from "../../../lib/domain.ts";
import { labs, type CampaignEdit, type CampaignSearch, type CampaignSuggestion, type MarketEvent } from "../api.ts";
import { KIND } from "./CampaignFinder.tsx";
import { Dropdown, MenuItem, Panel } from "./Menu.tsx";

const LAST = WAVES.length - 1;
const MONTHS = WAVES.map((_, i) => i);
const month = (i: number) => WAVES[i].slice(0, 7);
const longMonth = (period: string) => new Date(period + "T00:00:00").toLocaleString("en-NZ", { month: "long", year: "numeric" });
const DROPPED: Record<string, string> = {
  not_verified: "couldn't be confirmed", not_a_campaign: "not a campaign", too_few_sources: "too few trusted sources",
  outside_survey: "outside the months", unreadable: "unreadable",
};
const MAX_LINKS = 8;
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
const colorOf = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";
const dot = (id: string, dim = false) => <span className={`size-2.5 shrink-0 rounded-full ${dim ? "opacity-35" : ""}`} style={{ background: colorOf(id) }} />;
const button = {
  dark: "h-8 rounded-full bg-ink px-4 text-xs font-medium text-white transition hover:bg-ink/90 disabled:opacity-50",
  plain: "h-8 rounded-full bg-white px-3.5 text-xs font-medium ring-1 ring-[#e4dfec] transition hover:bg-lavender-50 disabled:opacity-50",
};
const added = <span className="flex items-center gap-1 text-xs font-medium text-mint-600"><Check className="size-3.5" aria-hidden /> Added</span>;
/** A labelled box like the dropdowns: small label above, the field below. */
const field = "block rounded-xl border border-[#e4dfec] bg-white px-3.5 py-2 transition focus-within:border-lavender-500 hover:border-lavender-300";
const fieldLabel = "block text-[10px] leading-tight text-ink-soft";
const fieldInput = "w-full min-w-0 resize-none bg-transparent text-sm leading-snug placeholder:text-ink-soft/60";

/** The dropdown's contents (the pill and open/close live in FindCampaigns). */
export function FindCampaignsPanel({ viewId, brand, onBusy, onChanged }: {
  viewId: string;
  /** The brand Search follows (the Timeline's Full funnel brand); else it starts on your own. */
  brand?: BrandId;
  /** Tells the pill a search is running (the dropdown may be closed meanwhile). */
  onBusy: (busy: boolean, found?: number) => void;
  /** Something was found, added, edited, removed or deleted: reload the timeline and highlight the brand. */
  onChanged: (brandId: string) => void;
}) {
  const [tab, setTab] = useState<"search" | "all">("search");
  const [count, setCount] = useState<number | null>(null);
  const [listRev, setListRev] = useState(0);
  const changed = (brandId: string) => { onChanged(brandId); setListRev((r) => r + 1); };

  return (
    <Panel width="w-[36rem]" align="right">
      <div className="mx-4 mb-3 mt-2 flex rounded-full bg-[#efecf3] p-1 text-sm" role="tablist">
        {([["search", "Search"], ["all", `All campaigns${count !== null ? ` (${count})` : ""}`]] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex-1 whitespace-nowrap rounded-full px-2 py-1.5 transition max-sm:text-[13px] sm:px-3 ${tab === id ? "bg-white font-semibold shadow-sm" : "text-ink-soft hover:text-ink"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {/* Both stay mounted, so a search's results and the brand filter survive switching tabs. */}
      <div className={tab === "search" ? undefined : "hidden"}><SearchTab viewId={viewId} follow={brand} onBusy={onBusy} onChanged={changed} /></div>
      <div className={tab === "all" ? undefined : "hidden"}>
        <AllCampaigns viewId={viewId} reload={`${listRev}|${tab}`} onCount={setCount} onChanged={changed} />
      </div>
    </Panel>
  );
}

function SearchTab({ viewId, follow, onBusy, onChanged }: { viewId: string; follow?: BrandId; onBusy: (busy: boolean, found?: number) => void; onChanged: (brandId: string) => void }) {
  const [brand, setBrand] = useState<BrandId>(follow ?? (CATEGORY_VIEW.account_brand_id as BrandId));
  // The panel stays mounted (so a search can finish in the background), so it follows a new Full funnel brand here.
  useEffect(() => { if (follow) setBrand(follow); }, [follow]);
  const [from, setFrom] = useState(LATEST_YEAR_START); // the dashboard's year; earlier survey months can be picked
  const [to, setTo] = useState(LAST);
  const [keywords, setKeywords] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(CampaignSearch & { brand: BrandId }) | null>(null);
  const whole = from === LATEST_YEAR_START && to === LAST;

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
      <form onSubmit={search} className="space-y-2 px-4 pb-3" aria-label="Find campaigns">
        {/* Brand, then one month (the same in both) or a range. Moving one past the other moves both. */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1.3fr_1fr_1fr]">
          <div className="col-span-2 sm:col-span-1">
            <Dropdown label="Brand" value={BRANDS.find((b) => b.id === brand)!.name} width="w-full" shrink>
              {(close) => (
                <div className="max-h-64 overflow-y-auto">
                  {BRANDS.map((b) => (
                    <MenuItem key={b.id} selected={b.id === brand} onClick={() => { setBrand(b.id); close(); }}>{dot(b.id)}{b.name}</MenuItem>
                  ))}
                </div>
              )}
            </Dropdown>
          </div>
          <Dropdown label="From" value={monthLabel(from)} width="w-full" shrink>
            {months(from, (i) => { setFrom(i); if (i > to) setTo(i); })}
          </Dropdown>
          <Dropdown label="To" value={monthLabel(to)} width="w-full" align="right" shrink>
            {months(to, (i) => { setTo(i); if (i < from) setFrom(i); })}
          </Dropdown>
        </div>
        <div className="flex gap-2">
          <label className={`${field} flex h-12 min-w-0 flex-1 flex-col justify-center py-0`}>
            <span className={fieldLabel}>Keywords (optional)</span>
            <input
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              maxLength={80}
              placeholder="e.g. new model giveaway, price drop, etc."
              style={{ outline: "none" }}
              className={fieldInput}
            />
          </label>
          <button type="submit" disabled={busy} className="flex h-12 shrink-0 items-center gap-1.5 rounded-full bg-ink px-5 text-sm font-medium text-white transition hover:bg-ink/90 disabled:opacity-60">
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Globe className="size-4" aria-hidden />}
            {busy ? "Searching…" : "Search"}
          </button>
        </div>
        {busy && <p className="px-1 text-xs text-ink-soft">Searching the web, then checking each find…</p>}
        {error && <p className="rounded-lg bg-red-100 px-3 py-2 text-xs text-red-ok">{error}</p>}
      </form>

      {result && (
        <div className="border-t border-[#ece7f3] pt-3">
          <p className="mb-2 px-4 text-sm">
            <b className="font-semibold">{result.found.length ? `${result.found.length} found` : "Nothing found"}</b>
            <span className="text-ink-soft"> for {BRANDS.find((b) => b.id === result.brand)?.name}</span>
            {leftCount > 0 && <span className="text-ink-soft" title={left.map(([k, n]) => `${n} ${DROPPED[k] ?? k}`).join(", ")}> · {leftCount} left out</span>}
          </p>
          {result.found.length ? (
            <div className="max-h-[50vh] space-y-2 overflow-y-auto px-4 pb-2">
              {result.found.map((f) => <FindCard key={f.id} viewId={viewId} find={f} onChanged={() => onChanged(f.brand_id)} />)}
            </div>
          ) : (
            <p className="px-4 pb-2 text-xs text-ink-soft">Try other keywords or more months.</p>
          )}
        </div>
      )}
    </>
  );
}

type Item =
  | { type: "find"; key: string; brand_id: string; period: string; find: CampaignSuggestion }
  | { type: "event"; key: string; brand_id: string; period: string; event: MarketEvent };

/** Everything that is or could be on the timeline, by month, filtered by brand (all brands at first). */
function AllCampaigns({ viewId, reload, onCount, onChanged }: { viewId: string; reload: string; onCount: (n: number) => void; onChanged: (brandId: string) => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<Set<string> | null>(null); // null: every brand

  // Loaded at the start (for the tab's count), after every change, and each time the tab is opened.
  useEffect(() => {
    let live = true;
    Promise.all([labs.campaigns(viewId), labs.events(viewId, true)])
      .then(([finds, events]) => {
        if (!live) return;
        const all: Item[] = [
          // Keys carry the state and the text, so a card refreshes when something else changes it.
          ...finds.map((f) => ({ type: "find" as const, key: `f${f.id}:${f.status}:${f.label}|${f.detail ?? ""}|${f.sources.join(" ")}`, brand_id: f.brand_id, period: f.period, find: f })),
          // Kept web finds are already in `finds`.
          ...events.filter((e) => e.source !== "web").map((e) => ({ type: "event" as const, key: `e${e.id}:${e.hidden}:${e.label}|${e.detail ?? ""}|${e.sources.join(" ")}`, brand_id: e.brand_id, period: e.period, event: e })),
        ].sort((a, b) => a.period.localeCompare(b.period) || a.brand_id.localeCompare(b.brand_id));
        setItems(all); setError(null); onCount(all.length);
      })
      .catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [viewId, reload, onCount]);

  // From All, a brand shows just that brand; after that, clicks add or drop brands.
  const pick = (id: string) => setShown((s) => {
    if (!s) return new Set([id]);
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n.size === 0 || n.size === BRANDS.length ? null : n;
  });
  const visible = (items ?? []).filter((i) => !shown || shown.has(i.brand_id));
  const months = [...new Set(visible.map((i) => i.period))];
  const chip = (on: boolean) =>
    `inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs ring-1 transition ${on ? "bg-lavender-100 font-medium ring-lavender-300" : "bg-white ring-[#e4dfec] hover:ring-lavender-300"}`;

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 px-4 pb-3" role="group" aria-label="Brands">
        <button type="button" aria-pressed={!shown} onClick={() => setShown(null)} className={chip(!shown)}>All brands</button>
        {BRANDS.map((b) => (
          <button key={b.id} type="button" aria-pressed={!!shown?.has(b.id)} onClick={() => pick(b.id)} className={chip(!!shown?.has(b.id))}>
            {dot(b.id, !!shown && !shown.has(b.id))}{b.name}
          </button>
        ))}
      </div>
      {error ? (
        <p className="px-4 pb-3 text-xs text-red-ok">{error}</p>
      ) : items === null ? (
        <p className="px-4 pb-3 text-xs text-ink-soft">Loading…</p>
      ) : visible.length === 0 ? (
        <p className="px-4 pb-3 text-xs text-ink-soft">No campaigns for {shown && shown.size === 1 ? BRANDS.find((b) => shown.has(b.id))?.name : "these brands"} yet.</p>
      ) : (
        <div className="max-h-[min(55vh,32rem)] overflow-y-auto border-t border-[#ece7f3] px-4 pb-2">
          {months.map((m) => (
            <section key={m} aria-label={longMonth(m)}>
              <h3 className="sticky top-0 z-[1] bg-[#fbf9f5] pb-2 pt-3 text-xs font-semibold text-ink-soft">{longMonth(m)}</h3>
              <div className="space-y-2">
                {visible.filter((i) => i.period === m).map((i) => (i.type === "find"
                  ? <FindCard key={i.key} viewId={viewId} find={i.find} onChanged={() => onChanged(i.brand_id)} />
                  : <EventCard key={i.key} viewId={viewId} event={i.event} onChanged={() => onChanged(i.brand_id)} />))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/** The card both kinds of item share: brand, type and when, then what, details and sources, then actions. */
function Card({ brandId, brandName, kind, when, origin, faded, children }: {
  brandId: string; brandName: string; kind: string; when: string; origin?: ReactNode; faded?: boolean; children: ReactNode;
}) {
  return (
    <article className={`rounded-xl bg-white p-4 ring-1 ring-[#ebe6f2] ${faded ? "opacity-50" : ""}`}>
      <div className="flex items-center gap-1.5 text-xs text-ink-soft">
        {dot(brandId)}
        <span className="font-medium text-ink">{brandName}</span>
        <span aria-hidden>·</span>
        <span>{KIND[kind] ?? kind}</span>
        <span aria-hidden>·</span>
        <span className="min-w-0 truncate">{when}</span>
        {origin && <span className="ml-auto flex shrink-0 items-center gap-1 pl-2">{origin}</span>}
      </div>
      {children}
    </article>
  );
}

function Body({ brandId, label, detail, sources }: { brandId: string; label: string; detail: string | null; sources: string[] }) {
  return (
    <>
      <p className="mt-1.5 text-[15px] font-medium leading-snug">{label}</p>
      {detail && <p className="mt-1 line-clamp-3 text-sm leading-relaxed text-ink-soft" title={detail}>{detail}</p>}
      {sources.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {sources.map((u) => (
            <a key={u} href={u} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 rounded-full bg-[#f4f1f9] px-2.5 py-1 text-xs transition hover:bg-lavender-100">
              {host(u)}{isOfficialSource(brandId as BrandId, u) && <span className="text-lavender-700">· official</span>}
              <ExternalLink className="size-3 text-ink-soft" aria-hidden />
            </a>
          ))}
        </div>
      )}
    </>
  );
}

const editButton = (busy: boolean, onClick: () => void) => (
  <button type="button" disabled={busy} onClick={onClick} className={`${button.plain} flex items-center gap-1.5`}>
    <Pencil className="size-3" aria-hidden /> Edit
  </button>
);

const Actions = ({ status, error, children }: { status?: ReactNode; error: string | null; children: ReactNode }) => (
  <div className="mt-4 flex flex-wrap items-center gap-2">
    {status}
    {error && <span className="text-xs text-red-ok">{error}</span>}
    <div className="ml-auto flex gap-2">{children}</div>
  </div>
);

/**
 * A web find. Not on the timeline: Add, or Delete (for good; a later search can find it again). On the
 * timeline: Remove (it goes back to the finds). Edit either way.
 */
function FindCard({ viewId, find, onChanged }: { viewId: string; find: CampaignSuggestion; onChanged: () => void }) {
  const [f, setF] = useState(find);
  const [state, setState] = useState<"pending" | "kept" | "deleted">(find.status === "kept" ? "kept" : "pending");
  const [eventId, setEventId] = useState(find.event_id);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (action: "add" | "remove" | "delete") => {
    setBusy(true); setError(null);
    try {
      if (action === "add") {
        const kept = await labs.reviewCampaign(viewId, f.id, "keep");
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
      brandId={f.brand_id} brandName={f.brand_name} kind={f.kind} when={f.dates ?? monthLabel(WAVES.indexOf(f.period))} faded={state === "deleted"}
      origin={<><Globe className="size-3" aria-hidden /> Web find</>}
    >
      {editing ? (
        <EditForm
          value={f} needsLink
          onCancel={() => setEditing(false)}
          onSave={async (edit) => { setF(await labs.editCampaign(viewId, f.id, edit)); setEditing(false); onChanged(); }}
        />
      ) : (
        <>
          <Body brandId={f.brand_id} label={f.label} detail={f.detail} sources={f.sources} />
          {state === "deleted" ? (
            <p className="mt-4 text-xs text-ink-soft">Deleted</p>
          ) : (
            <Actions status={state === "kept" ? added : undefined} error={error}>
              {editButton(busy, () => setEditing(true))}
              {state === "kept" ? (
                <button type="button" disabled={busy} onClick={() => act("remove")} className={button.plain}>Remove</button>
              ) : (
                <>
                  <button type="button" disabled={busy} onClick={() => act("delete")} className={button.plain}>Delete</button>
                  <button type="button" disabled={busy} onClick={() => act("add")} className={button.dark}>Add</button>
                </>
              )}
            </Actions>
          )}
        </>
      )}
    </Card>
  );
}

/**
 * Correct what's written about a campaign: the name, the details, and the links (drop one, or paste one
 * the search missed). `needsLink`: a web find keeps at least one.
 */
function EditForm({ value: f, needsLink, onCancel, onSave }: {
  value: { label: string; detail: string | null; sources: string[] }; needsLink?: boolean; onCancel: () => void; onSave: (edit: CampaignEdit) => Promise<void>;
}) {
  const [label, setLabel] = useState(f.label);
  const [detail, setDetail] = useState(f.detail ?? "");
  const [links, setLinks] = useState(f.sources);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** The pasted link, checked, or null (with a message) when it isn't a web link. */
  const parse = (raw: string): string | null => {
    try {
      const u = new URL(raw.trim());
      if (/^https?:$/.test(u.protocol)) return u.href;
    } catch { /* falls through */ }
    setError("Paste a full web link, starting https://");
    return null;
  };
  const same = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
  const withDraft = (list: string[]): string[] | null => {
    if (!draft.trim()) return list;
    const u = parse(draft);
    if (!u) return null;
    return list.some((x) => same(x, u)) ? list : [...list, u];
  };
  const addLink = () => {
    const next = withDraft(links);
    if (next) { setLinks(next); setDraft(""); setError(null); }
  };
  const onLinkKey = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") { e.preventDefault(); addLink(); } };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const sources = withDraft(links); // a link pasted but not yet added still counts
    if (!sources) return;
    if (!label.trim()) return setError("Give it a name");
    if (needsLink && !sources.length) return setError("Keep at least one link");
    setBusy(true); setError(null);
    try {
      await onSave({ label: label.trim(), detail: detail.trim() || null, sources });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="mt-3 space-y-2" aria-label="Edit campaign">
      <label className={field}>
        <span className={fieldLabel}>Name</span>
        <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} autoFocus style={{ outline: "none" }} className={fieldInput} />
      </label>
      <label className={field}>
        <span className={fieldLabel}>Details</span>
        <textarea value={detail} onChange={(e) => setDetail(e.target.value)} rows={6} maxLength={500} placeholder="What they did, where and for whom" style={{ outline: "none" }} className={fieldInput} />
      </label>
      <div className={field}>
        <span className={fieldLabel}>Links</span>
        <ul className="mt-1 space-y-1">
          {links.map((u) => (
            <li key={u} className="flex items-center gap-2 text-sm">
              <span className="font-medium">{host(u)}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-ink-soft" title={u}>{u.replace(/^https?:\/\/(www\.)?[^/]+/, "") || "/"}</span>
              <button type="button" onClick={() => setLinks(links.filter((x) => x !== u))} aria-label={`Remove ${host(u)}`} className="-mr-1 rounded-full p-1 text-ink-soft hover:bg-lavender-50 hover:text-ink">
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
        {links.length < MAX_LINKS && (
          <div className="mt-1.5 flex items-center gap-2 border-t border-[#efeaf5] pt-1.5">
            <input
              value={draft}
              onChange={(e) => { setDraft(e.target.value); setError(null); }}
              onKeyDown={onLinkKey}
              placeholder="Paste a link, e.g. an Instagram post"
              aria-label="Link to add"
              style={{ outline: "none" }}
              className={`${fieldInput} flex-1`}
            />
            {draft.trim() && <button type="button" onClick={addLink} className="text-xs font-medium text-lavender-700 hover:text-ink">Add link</button>}
          </div>
        )}
      </div>
      <Actions error={error}>
        <button type="button" onClick={onCancel} className={button.plain}>Cancel</button>
        <button type="submit" disabled={busy} className={`${button.dark} flex items-center gap-1.5`}>
          {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden />} Save
        </button>
      </Actions>
    </form>
  );
}

/**
 * An event that's already on the board, or a milestone added by hand. Remove takes it off the timeline
 * and Add puts it back; a hand-added milestone that's off the timeline can also be deleted for good.
 * Edit either way.
 */
function EventCard({ viewId, event, onChanged }: { viewId: string; event: MarketEvent; onChanged: () => void }) {
  const [e, setE] = useState(event);
  const [editing, setEditing] = useState(false);
  const [hidden, setHidden] = useState(event.hidden);
  const [deleted, setDeleted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, after: () => void) => {
    setBusy(true); setError(null);
    try { await fn(); after(); onChanged(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card
      brandId={e.brand_id} brandName={e.brand_name} kind={e.kind} when={e.dates ?? monthLabel(WAVES.indexOf(e.period))} faded={deleted}
      origin={e.source === "manual" ? "By your team" : undefined}
    >
      {editing ? (
        <EditForm
          value={e}
          onCancel={() => setEditing(false)}
          onSave={async (edit) => { setE(await labs.editEvent(viewId, e.id, edit)); setEditing(false); onChanged(); }}
        />
      ) : (
        <Body brandId={e.brand_id} label={e.label} detail={e.detail} sources={e.sources} />
      )}
      {editing ? null : deleted ? (
        <p className="mt-4 text-xs text-ink-soft">Deleted</p>
      ) : (
        <Actions status={hidden ? undefined : added} error={error}>
          {editButton(busy, () => setEditing(true))}
          {!hidden ? (
            <button type="button" disabled={busy} onClick={() => run(() => labs.setEventHidden(viewId, e.id, true), () => setHidden(true))} className={button.plain}>Remove</button>
          ) : (
            <>
              {e.source === "manual" && (
                <button type="button" disabled={busy} onClick={() => run(() => labs.deleteMilestone(viewId, e.id), () => setDeleted(true))} className={button.plain}>Delete</button>
              )}
              <button type="button" disabled={busy} onClick={() => run(() => labs.setEventHidden(viewId, e.id, false), () => setHidden(false))} className={button.dark}>Add</button>
            </>
          )}
        </Actions>
      )}
    </Card>
  );
}
