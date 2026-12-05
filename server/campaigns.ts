// Campaign finder: finds a brand's real campaigns in this market (range or brand-wide promotions at
// major retailers, price changes, advertising, launches) and files them as suggestions on the
// timeline. A person keeps or dismisses each one; only kept ones become events, which the Timeline
// shows and "why" answers can line up against.
//
// Three web searches per click:
//   1. Find: two short, focused searches in parallel (offers and giveaways; launches, prices and
//      advertising). One long catch-all query made the search engine return broad pages and miss
//      things like a "test drive to win" giveaway. Each returns candidate campaigns with what,
//      where, when and its sources.
//   2. Verify: an independent search that checks each candidate really ran, in mainstream New
//      Zealand channels, and collects at least two sources for it.
// The server then enforces the rules rather than trusting the model: verified, a real campaign
// (not a markdown on one product), a mainstream channel, 2+ sources on different sites that the
// searches actually returned, and a month inside the survey. Everything else is dropped and counted.

import { z } from "zod";
import { BRANDS, WAVES, type BrandId } from "../lib/domain.ts";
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
type Row = Omit<Suggestion, "brand_name" | "period" | "sources"> & { wave: number; sources: string | null };

const brandName = (id: string) => BRANDS.find((b) => b.id === id)?.name ?? id;
const toSuggestion = ({ wave, sources, ...r }: Row): Suggestion => ({
  ...r, sources: sources ? (JSON.parse(sources) as string[]) : [r.url], brand_name: brandName(r.brand_id), period: WAVES[wave],
});

/** host (without www) + path (without trailing slash): two links to the same page compare equal. */
function pageKey(url: string): string | null {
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
  dates: text(40),
  sources: z.array(z.string()).default([]),
});
type Candidate = z.infer<typeof candidate>;

const verdict = z.object({
  index: z.number().int().min(0),
  verified: z.boolean(),
  channel: z.enum(CHANNELS).optional(),
  scope: z.enum(SCOPES).optional(),
  dates: text(40),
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

async function search(system: string, user: string) {
  const res = await openRouterComplete(
    { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 3000, plugins: [{ id: "web", max_results: MAX_RESULTS }] },
    90_000,
  );
  const msg = res.choices[0]?.message;
  const cited = (msg?.annotations ?? []).flatMap((a) => (a.url_citation?.url ? [a.url_citation.url] : []));
  return { items: parseItems(msg?.content ?? ""), cited };
}

export interface SearchResult {
  found: Suggestion[];
  dropped: { not_verified: number; not_a_campaign: number; too_few_sources: number; outside_survey: number; duplicate: number; unreadable: number };
  query: string;
}

export async function findCampaigns(brandId: BrandId): Promise<SearchResult> {
  const name = brandName(brandId);
  const from = WAVES[0].slice(0, 7);
  const to = WAVES.at(-1)!.slice(0, 7);
  const years = [...new Set([from, to].map((m) => m.slice(0, 4)))].join("–");
  const queries = [
    `${name} New Zealand ${years} offers, giveaways and competitions: test drive to win, drive-away deals, finance offers`,
    `${name} New Zealand ${years} new model launches, price changes and advertising campaigns`,
  ];
  const query = queries.join(" | ");
  const dropped: SearchResult["dropped"] = { not_verified: 0, not_a_campaign: 0, too_few_sources: 0, outside_survey: 0, duplicate: 0, unreadable: 0 };

  // 1. Find candidates: both focused searches at once.
  const finds = await Promise.all(queries.map((q) => search(
    "You find real marketing campaigns for car brands in New Zealand, for a brand tracker's timeline. " + RULES + " " +
      "Search the web, then reply with ONLY a JSON array, no other text. Each item: " +
      '{"month":"YYYY-MM when it started","kind":"promotion|pricing|campaign|product","label":"what happened, under 90 characters",' +
      '"retailer":"where it ran","channel":"major retailer|brand|media|small or overseas shop","scope":"brand-wide|range|single product",' +
      '"detail":"what they did in one or two plain sentences: the offer or message, which models, which channels, any prices","dates":"when it ran, e.g. 3–16 Jul 2026",' +
      '"sources":["every page you used"]}. ' +
      `Only campaigns that ran in New Zealand between ${from} and ${to}. Prefer ones reported by two or more sites. At most 8 items. If nothing qualifies, reply [].`,
    q,
  )));
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const raw of finds.flatMap((f) => f.items)) {
    const p = candidate.safeParse(raw);
    if (!p.success) { dropped.unreadable++; continue; }
    const key = `${p.data.month}|${p.data.label.toLowerCase()}`;
    if (seen.has(key)) continue; // both searches found it
    seen.add(key);
    if (candidates.length < MAX_CANDIDATES) candidates.push(p.data);
  }
  if (!candidates.length) return { found: [], dropped, query };

  // 2. Verify each candidate with an independent search, collecting 2+ sources.
  const verify = await search(
    "You fact-check marketing campaigns for a brand tracker. " + RULES + " " +
      "For each numbered campaign, search the web and decide whether it really ran in New Zealand, as described, in a mainstream channel. " +
      `Find at least ${MIN_SOURCES} pages on different websites that confirm it (the brand's press release or site, auto media, national news). ` +
      "Reply with ONLY a JSON array, no other text, one item per campaign: " +
      '{"index":0,"verified":true|false,"channel":"major retailer|brand|media|small or overseas shop","scope":"brand-wide|range|single product","dates":"when it ran","sources":["each confirming page"]}. ' +
      "Set verified to false if you can't confirm it, if it was only one dealership's deal on one car, or if it only appeared on unofficial or overseas sites.",
    candidates.map((c, i) => `${i}. ${name}: ${c.label} (${c.retailer}, ${c.dates ?? c.month})`).join("\n"),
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
  const exists = db.prepare("SELECT 1 FROM campaign_suggestions WHERE brand_id = ? AND wave = ? AND lower(label) = lower(?)");
  const insert = db.prepare(
    "INSERT INTO campaign_suggestions (found_at, wave, brand_id, kind, label, retailer, url, sources, detail, dates) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING *",
  );
  const found: Suggestion[] = [];
  const now = new Date().toISOString();
  candidates.forEach((c, i) => {
    const v = verdicts.get(i);
    if (!v?.verified) { dropped.not_verified++; return; }
    const scope = v.scope ?? c.scope;
    const channel = v.channel ?? c.channel;
    if (scope === "single product" || channel === "small or overseas shop") { dropped.not_a_campaign++; return; }
    // Sources: only pages a search actually returned, at most one per website.
    const byHost = new Map<string, string>();
    for (const s of [...v.sources, ...c.sources]) {
      const k = pageKey(s);
      const h = hostOf(s);
      if (k && h && cited.has(k) && !byHost.has(h)) byHost.set(h, cited.get(k)!);
    }
    const sources = [...byHost.values()];
    if (sources.length < MIN_SOURCES) { dropped.too_few_sources++; return; }
    const wave = WAVES.findIndex((w) => w.startsWith(c.month));
    if (wave < 0) { dropped.outside_survey++; return; }
    if (exists.get(brandId, wave, c.label)) { dropped.duplicate++; return; }
    const row = insert.get(now, wave, brandId, c.kind, c.label, c.retailer, sources[0], JSON.stringify(sources), c.detail, v.dates ?? c.dates);
    found.push(toSuggestion(row as unknown as Row));
  });
  return { found, dropped, query };
}

export function listSuggestions(status?: Suggestion["status"]): Suggestion[] {
  const sql = `SELECT * FROM campaign_suggestions ${status ? "WHERE status = ?" : ""} ORDER BY wave, brand_id, id`;
  const rows = (status ? getDb().prepare(sql).all(status) : getDb().prepare(sql).all()) as unknown as Row[];
  return rows.map(toSuggestion);
}

/** Keep: copy into events (source 'web') so it shows on the timeline. Dismiss: hide it. */
export function reviewSuggestion(id: number, action: "keep" | "dismiss"): Suggestion {
  const db = getDb();
  const row = db.prepare("SELECT * FROM campaign_suggestions WHERE id = ?").get(id) as unknown as Row | undefined;
  if (!row) throw new ApiError(404, "suggestion_not_found", `No campaign suggestion with id ${id}.`);
  if (row.status !== "pending") throw new ApiError(409, "already_reviewed", `This suggestion was already ${row.status}.`);
  if (action === "dismiss") {
    db.prepare("UPDATE campaign_suggestions SET status = 'dismissed' WHERE id = ?").run(id);
    return toSuggestion({ ...row, status: "dismissed" });
  }
  const ev = db
    .prepare("INSERT INTO events (wave, brand_id, kind, label, source, url, sources, retailer, detail, dates) VALUES (?,?,?,?, 'web', ?,?,?,?,?) RETURNING id")
    .get(row.wave, row.brand_id, row.kind, row.label, row.url, row.sources ?? JSON.stringify([row.url]), row.retailer, row.detail, row.dates) as { id: number };
  db.prepare("UPDATE campaign_suggestions SET status = 'kept', event_id = ? WHERE id = ?").run(ev.id, id);
  return toSuggestion({ ...row, status: "kept", event_id: ev.id });
}
