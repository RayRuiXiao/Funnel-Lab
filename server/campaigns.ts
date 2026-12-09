// Campaign finder: finds a brand's real campaigns in this market (range or brand-wide promotions at
// major retailers, price changes, advertising, launches) and files them as suggestions on the
// timeline. A person keeps or dismisses each one; only kept ones become events, which the Timeline
// shows and "why" answers can line up against.
//
// Three web searches per click:
//   1. Find: two short, focused searches in parallel (offers and giveaways; launches, prices and
//      advertising). One long catch-all query made the search engine return broad pages and miss
//      things like a "test drive to win" giveaway. Each returns candidate campaigns with what,
//      where, when and its sources. With keywords ("win a Prelude"), both searches are about those
//      words instead: the exact phrase, and the phrase with the pages that confirm a campaign
//      (terms and conditions, launch news). A time frame narrows both.
//   2. Verify: an independent search that checks each candidate really ran, in mainstream New
//      Zealand channels, and collects at least two sources for it.
// The server then enforces the rules rather than trusting the model: verified, a real campaign
// (not one dealer's deal on one car), a mainstream channel, trusted sources, and a month inside the
// survey. Trusted means one official brand source (its NZ website or NZ social account) or at least
// two independent sites, and every source must be a page the searches actually returned. Everything
// else is dropped and counted. Each search and each click is logged, so a miss can be traced to the
// search (the right pages never came back) or the model (it saw them and judged nothing qualified).

import { z } from "zod";
import { BRANDS, LATEST_YEAR_START, WAVES, isOfficialSource, type BrandId } from "../lib/domain.ts";
import { eventsChanged } from "./cache.ts";
import { getDb } from "./db.ts";
import { ApiError } from "./errors.ts";
import { openRouterComplete } from "./llm.ts";

export const CAMPAIGN_KINDS = ["promotion", "pricing", "campaign", "product"] as const;
const MAX_RESULTS = 10;
export const MIN_SOURCES = 2;
/** Web searches one "Find campaigns" click uses (two focused finds + verify). */
export const SEARCHES_PER_FIND = 3;
const MAX_CANDIDATES = 12;

export interface Suggestion {
  id: number;
  brand_id: BrandId;
  brand_name: string;
  period: string; // wave date, e.g. 2026-07-01
  kind: (typeof CAMPAIGN_KINDS)[number];
  label: string;
  retailer: string;
  url: string; // first source
  sources: string[]; // every source, on different sites
  detail: string | null;
  dates: string | null;
  status: "pending" | "kept" | "dismissed";
  found_at: string;
  event_id: number | null;
}
type Row = Omit<Suggestion, "brand_name" | "period" | "sources"> & { wave: number; sources: string | null; found_label: string | null };

const brandName = (id: string) => BRANDS.find((b) => b.id === id)?.name ?? id;
const toSuggestion = ({ wave, sources, found_label: _found, ...r }: Row): Suggestion => ({
  ...r, sources: sources ? (JSON.parse(sources) as string[]) : [r.url], brand_name: brandName(r.brand_id), period: WAVES[wave],
});

/** host (without www) + path (without trailing slash): two links to the same page compare equal. */
export function pageKey(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}
const hostOf = (url: string) => pageKey(url)?.split("/")[0] ?? null;

const CHANNELS = ["major retailer", "brand", "media", "small or overseas shop"] as const;
const SCOPES = ["brand-wide", "range", "single product"] as const;
const text = (max: number) => z.string().optional().transform((s) => s?.trim().slice(0, max) || null);

const candidate = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  kind: z.enum(CAMPAIGN_KINDS),
  label: z.string().min(3).transform((s) => s.trim().slice(0, 120)),
  retailer: z.string().min(2).transform((s) => s.trim().slice(0, 60)),
  channel: z.enum(CHANNELS),
  scope: z.enum(SCOPES),
  detail: text(300),
  dates: text(60),
  sources: z.array(z.string()).default([]),
});
type Candidate = z.infer<typeof candidate>;

const verdict = z.object({
  index: z.number().int().min(0),
  verified: z.boolean(),
  channel: z.enum(CHANNELS).optional(),
  scope: z.enum(SCOPES).optional(),
  dates: text(60),
  sources: z.array(z.string()).default([]),
});

/** Pulls a JSON array out of a reply that may wrap it in prose or a code fence. */
export function parseItems(raw: string): unknown[] {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const v = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const RULES =
  "A campaign is one of: a model launch or deliveries starting; a lasting price change; an offer across a model line or the whole brand " +
  "(drive-away deals, end-of-year or EOFY sales, finance offers, giveaways and contests); an advertising or sponsorship campaign; or a fleet deal. " +
  "A one-off deal from a single dealership on one car is NOT a campaign (scope: single product); a model launch or an offer on a model line is scope: range. " +
  "Mainstream channels are the brand's own New Zealand site, social accounts and authorised dealer network (channel: major retailer), and national media " +
  "including motoring media such as NZ Autocar, Driven and Stuff Motoring (channel: media). Private sellers, marketplaces, coupon sites and overseas sites are NOT mainstream " +
  "(channel: small or overseas shop).";

/** One line of JSON per event in the server logs (Render shows them), skipped in tests. */
const log = (event: Record<string, unknown>) => {
  if (!process.env.VITEST) console.log(JSON.stringify({ at: "campaign-finder", ...event }));
};

// The default model thinks before it answers. With a tight token budget it once spent all of it
// thinking and wrote nothing (finish_reason "length", empty reply), so every search came back empty:
// keep its thinking short and leave plenty of room for the JSON.
const REASONING = { enabled: false } as const;
const MAX_TOKENS = 8000;

async function search(system: string, user: string, stage: string) {
  const res = await openRouterComplete(
    { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: MAX_TOKENS, reasoning: REASONING, plugins: [{ id: "web", max_results: MAX_RESULTS }] },
    90_000,
  );
  const msg = res.choices[0]?.message;
  const cited = (msg?.annotations ?? []).flatMap((a) => (a.url_citation?.url ? [a.url_citation.url] : []));
  const items = parseItems(msg?.content ?? "");
  // What the search returned and what the model made of it: tells a search miss from a model miss.
  log({ stage, query: user.slice(0, 200), pages: cited, items: items.length, reply_chars: msg?.content?.length ?? 0, finish: res.choices[0]?.finish_reason, model: res.model });
  return { items, cited };
}

/** Words that say what a campaign was (not the brand's name or filler), for matching two descriptions. */
const words = (label: string, brand: string) =>
  new Set(label.toLowerCase().replace(/[^a-z0-9$ ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !brand.toLowerCase().split(" ").includes(w) && !["the", "and", "for", "new", "all"].includes(w)));
/**
 * The same campaign twice: same month, and mostly the same words; or some of the same words and a
 * shared source page. (A shared page alone isn't enough: one offers page can list several campaigns.)
 */
export function sameCampaign(a: Pick<Candidate, "month" | "label" | "sources">, b: Pick<Candidate, "month" | "label" | "sources">, brand: string) {
  if (a.month !== b.month) return false;
  const wa = words(a.label, brand);
  const wb = words(b.label, brand);
  const overlap = [...wa].filter((w) => wb.has(w)).length / Math.max(1, Math.min(wa.size, wb.size));
  const pages = new Set(a.sources.map(pageKey));
  const sharedPage = b.sources.some((u) => pageKey(u) && pages.has(pageKey(u)));
  return overlap >= 0.6 || (sharedPage && overlap >= 0.4);
}

export interface SearchResult {
  found: Suggestion[];
  dropped: { not_verified: number; not_a_campaign: number; too_few_sources: number; outside_survey: number; unreadable: number };
  query: string;
}

/**
 * What to look for: optional words (a model, an offer, a theme) and months (YYYY-MM, inside the survey).
 * Without months it searches the dashboard's year, the latest 12 months; earlier survey months can be asked for.
 */
export interface FindOptions { keywords?: string; from?: string; to?: string }

export async function findCampaigns(brandId: BrandId, opts: FindOptions = {}): Promise<SearchResult> {
  const name = brandName(brandId);
  const from = opts.from ?? WAVES[LATEST_YEAR_START].slice(0, 7);
  const to = opts.to ?? WAVES.at(-1)!.slice(0, 7);
  const years = [...new Set([from, to].map((m) => m.slice(0, 4)))].join("–");
  const keywords = opts.keywords?.trim() || null;
  const queries = keywords
    ? [
        `${name} New Zealand ${years} "${keywords}"`,
        `${name} NZ ${keywords} ${years}: promotion terms and conditions, launch news, advertising`,
      ]
    : [
        `${name} New Zealand ${years} offers, giveaways and competitions: test drive to win, drive-away deals, finance offers`,
        `${name} New Zealand ${years} new model launches, price changes and advertising campaigns`,
      ];
  const query = queries.join(" | ");
  const dropped: SearchResult["dropped"] = { not_verified: 0, not_a_campaign: 0, too_few_sources: 0, outside_survey: 0, unreadable: 0 };

  // 1. Find candidates: both focused searches at once.
  const finds = await Promise.all(queries.map((q, i) => search(
    "You find real marketing campaigns for car brands in New Zealand, for a brand tracker's timeline. " + RULES + " " +
      "Search the web, then reply with ONLY a JSON array, no other text. Each item: " +
      '{"month":"YYYY-MM when it started","kind":"promotion|pricing|campaign|product","label":"what happened, under 90 characters",' +
      '"retailer":"where it ran","channel":"major retailer|brand|media|small or overseas shop","scope":"brand-wide|range|single product",' +
      '"detail":"what they did in one or two plain sentences: the offer or message, which models, which channels, any prices","dates":"when it ran, e.g. 3–16 Jul 2026",' +
      '"sources":["every page you used"]}. ' +
      `Only campaigns that started in New Zealand between ${from} and ${to}. ` +
      (keywords ? `Only campaigns that match "${keywords}" (a model, an offer or a theme). ` : "") +
      "Prefer ones on the brand's official NZ site or social accounts, or reported by two or more independent sites. " +
      "A promotion's terms and conditions page on the brand's NZ site is strong evidence: take the dates from it. At most 8 items. If nothing qualifies, reply [].",
    q,
    keywords ? (i === 0 ? "find: keywords" : "find: keywords in context") : i === 0 ? "find: offers" : "find: launches",
  )));
  const candidates: Candidate[] = [];
  for (const raw of finds.flatMap((f) => f.items)) {
    const p = candidate.safeParse(raw);
    if (!p.success) { dropped.unreadable++; continue; }
    // Both searches often find the same campaign under different wording: merge it, keeping every source.
    const twin = candidates.find((c) => sameCampaign(c, p.data, name));
    if (twin) { twin.sources = [...new Set([...twin.sources, ...p.data.sources])]; continue; }
    if (candidates.length < MAX_CANDIDATES) candidates.push(p.data);
  }
  if (!candidates.length) {
    log({ brand: brandId, keywords, from, to, result: "nothing found by either search", dropped });
    return { found: [], dropped, query };
  }

  // 2. Verify each candidate with an independent search, collecting 2+ sources.
  const verify = await search(
    "You fact-check marketing campaigns for a brand tracker. " + RULES + " " +
      "For each numbered campaign, search the web and decide whether it really ran in New Zealand, as described, in a mainstream channel. " +
      `Confirm it with the brand's own New Zealand website or NZ social account if you can; otherwise find at least ${MIN_SOURCES} pages on different independent websites (motoring media, national news, dealer groups). ` +
      "Reply with ONLY a JSON array, no other text, one item per campaign: " +
      '{"index":0,"verified":true|false,"channel":"major retailer|brand|media|small or overseas shop","scope":"brand-wide|range|single product","dates":"when it ran","sources":["each confirming page"]}. ' +
      "Set verified to false if you can't confirm it, if it was only one dealership's deal on one car, or if it only appeared on unofficial or overseas sites.",
    candidates.map((c, i) => `${i}. ${name}: ${c.label} (${c.retailer}, ${c.dates ?? c.month})`).join("\n"),
    "verify",
  );
  const verdicts = new Map<number, z.infer<typeof verdict>>();
  for (const raw of verify.items) {
    const v = verdict.safeParse(raw);
    if (v.success) verdicts.set(v.data.index, v.data);
  }

  // 3. Enforce the rules on the server.
  const cited = new Map<string, string>(); // pageKey → url, for every page either search returned
  for (const u of [...finds.flatMap((f) => f.cited), ...verify.cited]) { const k = pageKey(u); if (k && !cited.has(k)) cited.set(k, u); }
  const db = getDb();
  // A find someone has since edited is still known by the label it was found under.
  const existing = db.prepare(
    "SELECT * FROM campaign_suggestions WHERE brand_id = ? AND wave = ? AND (lower(label) = lower(?) OR lower(found_label) = lower(?)) AND status != 'dismissed'",
  );
  const insert = db.prepare(
    "INSERT INTO campaign_suggestions (found_at, wave, brand_id, kind, label, retailer, url, sources, detail, dates, found_label) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *",
  );
  const found: Suggestion[] = [];
  const rejected: { label: string; reason: keyof SearchResult["dropped"] }[] = [];
  const drop = (label: string, reason: keyof SearchResult["dropped"]) => { dropped[reason]++; rejected.push({ label, reason }); };
  const now = new Date().toISOString();
  candidates.forEach((c, i) => {
    const v = verdicts.get(i);
    if (!v?.verified) return drop(c.label, "not_verified");
    const scope = v.scope ?? c.scope;
    const channel = v.channel ?? c.channel;
    if (scope === "single product" || channel === "small or overseas shop") return drop(c.label, "not_a_campaign");
    // Sources: only pages a search actually returned, at most one per website.
    const byHost = new Map<string, string>();
    for (const s of [...v.sources, ...c.sources]) {
      const k = pageKey(s);
      const h = hostOf(s);
      if (k && h && cited.has(k) && !byHost.has(h)) byHost.set(h, cited.get(k)!);
    }
    // Official sources first, so the card's first link is the brand's own page when there is one.
    const sources = [...byHost.values()].sort((a, b) => Number(isOfficialSource(brandId, b)) - Number(isOfficialSource(brandId, a)));
    const official = sources.some((u) => isOfficialSource(brandId, u));
    const independent = sources.filter((u) => !isOfficialSource(brandId, u)).length;
    if (!official && independent < MIN_SOURCES) return drop(c.label, "too_few_sources");
    const wave = WAVES.findIndex((w) => w.startsWith(c.month));
    if (wave < 0 || c.month < from || c.month > to) return drop(c.label, "outside_survey"); // or outside the chosen time frame
    // Found before: show it again as it stands (kept or not), rather than hiding it as a duplicate.
    const known = existing.get(brandId, wave, c.label, c.label) as unknown as Row | undefined;
    if (known) { if (!found.some((f) => f.id === known.id)) found.push(toSuggestion(known)); return; }
    const row = insert.get(now, wave, brandId, c.kind, c.label, c.retailer, sources[0], JSON.stringify(sources), c.detail, v.dates ?? c.dates, c.label);
    found.push(toSuggestion(row as unknown as Row));
  });
  log({ brand: brandId, keywords, from, to, candidates: candidates.length, verdicts: verdicts.size, found: found.map((f) => f.label), rejected });
  return { found, dropped, query };
}

export function listSuggestions(status?: Suggestion["status"]): Suggestion[] {
  const sql = `SELECT * FROM campaign_suggestions ${status ? "WHERE status = ?" : ""} ORDER BY wave, brand_id, id`;
  const rows = (status ? getDb().prepare(sql).all(status) : getDb().prepare(sql).all()) as unknown as Row[];
  return rows.map(toSuggestion);
}

/**
 * Removes a find for good: the record, and its timeline event if it was kept. Unlike dismiss, nothing
 * of it stays behind, so a later search can find it again.
 */
export function removeSuggestion(id: number): Suggestion {
  const db = getDb();
  const row = db.prepare("SELECT * FROM campaign_suggestions WHERE id = ?").get(id) as unknown as Row | undefined;
  if (!row) throw new ApiError(404, "suggestion_not_found", `No campaign suggestion with id ${id}.`);
  db.prepare("DELETE FROM campaign_suggestions WHERE id = ?").run(id);
  if (row.event_id) {
    db.prepare("DELETE FROM events WHERE id = ? AND source = 'web'").run(row.event_id);
    eventsChanged();
  }
  return toSuggestion(row);
}

/**
 * Keep: copy into events (source 'web') so it shows on the timeline, with any `links` the person
 * added (e.g. the brand's Instagram post, which web search can't find) after the found sources.
 * Dismiss: hide it.
 */
export function reviewSuggestion(id: number, action: "keep" | "dismiss", links: string[] = []): Suggestion {
  const db = getDb();
  const row = db.prepare("SELECT * FROM campaign_suggestions WHERE id = ?").get(id) as unknown as Row | undefined;
  if (!row) throw new ApiError(404, "suggestion_not_found", `No campaign suggestion with id ${id}.`);
  if (row.status !== "pending") throw new ApiError(409, "already_reviewed", `This suggestion was already ${row.status}.`);
  if (action === "dismiss") {
    db.prepare("UPDATE campaign_suggestions SET status = 'dismissed' WHERE id = ?").run(id);
    return toSuggestion({ ...row, status: "dismissed" });
  }
  const found = row.sources ? (JSON.parse(row.sources) as string[]) : [row.url];
  const keys = new Set(found.map(pageKey));
  const sources = [...found, ...links.filter((u) => { const k = pageKey(u); return k && !keys.has(k) && keys.add(k); })];
  const ev = db
    .prepare("INSERT INTO events (wave, brand_id, kind, label, source, url, sources, retailer, detail, dates) VALUES (?,?,?,?, 'web', ?,?,?,?,?) RETURNING id")
    .get(row.wave, row.brand_id, row.kind, row.label, row.url, JSON.stringify(sources), row.retailer, row.detail, row.dates) as { id: number };
  db.prepare("UPDATE campaign_suggestions SET status = 'kept', event_id = ?, sources = ? WHERE id = ?").run(ev.id, JSON.stringify(sources), id);
  eventsChanged();
  return toSuggestion({ ...row, status: "kept", event_id: ev.id, sources: JSON.stringify(sources) });
}

export interface FindEdit { label?: string; detail?: string | null; sources?: string[] }

/**
 * Corrects what the search wrote: the name, the details or the links (the first link becomes `url`).
 * A kept find's timeline event changes with it.
 */
export function editSuggestion(id: number, edit: FindEdit): Suggestion {
  const db = getDb();
  const row = db.prepare("SELECT * FROM campaign_suggestions WHERE id = ?").get(id) as unknown as Row | undefined;
  if (!row) throw new ApiError(404, "suggestion_not_found", `No campaign suggestion with id ${id}.`);
  const keys = new Set<string>();
  const sources = edit.sources?.filter((u) => { const k = pageKey(u); return k && !keys.has(k) && keys.add(k); });
  const next = {
    label: edit.label ?? row.label,
    detail: edit.detail === undefined ? row.detail : edit.detail || null,
    sources: sources ? JSON.stringify(sources) : row.sources,
    url: sources ? sources[0] : row.url,
  };
  db.prepare("UPDATE campaign_suggestions SET label = ?, detail = ?, sources = ?, url = ? WHERE id = ?").run(next.label, next.detail, next.sources, next.url, id);
  if (row.event_id) {
    db.prepare("UPDATE events SET label = ?, detail = ?, sources = ?, url = ? WHERE id = ? AND source = 'web'").run(next.label, next.detail, next.sources, next.url, row.event_id);
    eventsChanged();
  }
  return toSuggestion({ ...row, ...next });
}
