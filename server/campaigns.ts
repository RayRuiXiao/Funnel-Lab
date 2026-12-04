// Campaign finder: searches the web for a brand's real promotions and campaigns in this market
// (discounts at any retailer or online, price changes, ad campaigns, launches) and files them as
// suggestions on the timeline. A person keeps or dismisses each one;
// only kept ones become events, which the Timeline shows and "why" answers can line up against.
//
// Guards against made-up results: every suggestion must cite a page the web search actually
// returned, and must fall inside the survey's months. Anything else is dropped and counted.

import { z } from "zod";
import { BRANDS, WAVES, type BrandId } from "../lib/domain.ts";
import { getDb } from "./db.ts";
import { ApiError } from "./errors.ts";
import { openRouterComplete } from "./llm.ts";

export const CAMPAIGN_KINDS = ["promotion", "pricing", "campaign", "product"] as const;
const MAX_RESULTS = 6;

export interface Suggestion {
  id: number;
  brand_id: BrandId;
  brand_name: string;
  period: string; // wave date, e.g. 2026-07-01
  kind: (typeof CAMPAIGN_KINDS)[number];
  label: string;
  retailer: string;
  url: string;
  detail: string | null;
  dates: string | null;
  status: "pending" | "kept" | "dismissed";
  found_at: string;
  event_id: number | null;
}
type Row = Omit<Suggestion, "brand_name" | "period"> & { wave: number };

const brandName = (id: string) => BRANDS.find((b) => b.id === id)?.name ?? id;
const toSuggestion = ({ wave, ...r }: Row): Suggestion => ({ ...r, brand_name: brandName(r.brand_id), period: WAVES[wave] });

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

const item = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  kind: z.enum(CAMPAIGN_KINDS),
  label: z.string().min(3).transform((s) => s.trim().slice(0, 120)),
  retailer: z.string().min(2).transform((s) => s.trim().slice(0, 40)),
  url: z.string().url(),
  detail: z.string().optional().transform((s) => s?.trim().slice(0, 300) || null),
  dates: z.string().optional().transform((s) => s?.trim().slice(0, 40) || null),
});

/** Pulls a JSON array out of a reply that may wrap it in prose or a code fence. */
export function parseItems(text: string): unknown[] {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const v = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export interface SearchResult {
  found: Suggestion[];
  dropped: { no_source: number; outside_survey: number; duplicate: number; unreadable: number };
  query: string;
}

export async function findCampaigns(brandId: BrandId): Promise<SearchResult> {
  const name = brandName(brandId);
  const from = WAVES[0].slice(0, 7);
  const to = WAVES.at(-1)!.slice(0, 7);
  const query = `${name} New Zealand promotions, discounts, sales, price changes and marketing campaigns ${from} to ${to}`;
  const res = await openRouterComplete(
    {
      messages: [
        {
          role: "system",
          content:
            "You find real promotions and marketing campaigns for skincare brands in New Zealand, for a brand tracker's timeline. " +
            "Search the web, then reply with ONLY a JSON array, no other text. Each item: " +
            '{"month":"YYYY-MM","kind":"promotion|pricing|campaign|product","label":"what happened, under 90 characters","retailer":"where it ran: the store or site, or Media for advertising","detail":"what they did in one or two plain sentences: the offer or message, which products, which channels","dates":"when it ran as the source says, e.g. 3–16 Jul 2026","url":"the exact source page you used"}. ' +
            `Only include items the sources state, that ran between ${from} and ${to}, in New Zealand. Use the month it ran. ` +
            "promotion = a discount or sale at a retailer; pricing = a lasting price change; campaign = advertising; product = a launch or reformulation. " +
            "At most 8 items. If nothing qualifies, reply [].",
        },
        { role: "user", content: query },
      ],
      max_tokens: 2500,
      plugins: [{ id: "web", max_results: MAX_RESULTS }],
    },
    90_000,
  );
  const msg = res.choices[0]?.message;
  const cited = new Set((msg?.annotations ?? []).flatMap((a) => (a.url_citation?.url ? [pageKey(a.url_citation.url)] : [])).filter(Boolean));
  const dropped = { no_source: 0, outside_survey: 0, duplicate: 0, unreadable: 0 };

  const db = getDb();
  const exists = db.prepare("SELECT 1 FROM campaign_suggestions WHERE brand_id = ? AND wave = ? AND url = ?");
  const insert = db.prepare(
    "INSERT INTO campaign_suggestions (found_at, wave, brand_id, kind, label, retailer, url, detail, dates) VALUES (?,?,?,?,?,?,?,?,?) RETURNING *",
  );
  const found: Suggestion[] = [];
  const now = new Date().toISOString();
  for (const raw of parseItems(msg?.content ?? "")) {
    const p = item.safeParse(raw);
    if (!p.success) { dropped.unreadable++; continue; }
    const { month, kind, label, retailer, url, detail, dates } = p.data;
    const key = pageKey(url);
    if (!key || !cited.has(key)) { dropped.no_source++; continue; }
    const wave = WAVES.findIndex((w) => w.startsWith(month));
    if (wave < 0) { dropped.outside_survey++; continue; }
    if (exists.get(brandId, wave, url)) { dropped.duplicate++; continue; }
    found.push(toSuggestion(insert.get(now, wave, brandId, kind, label, retailer, url, detail, dates) as unknown as Row));
  }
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
    .prepare("INSERT INTO events (wave, brand_id, kind, label, source, url, retailer, detail, dates) VALUES (?,?,?,?, 'web', ?,?,?,?) RETURNING id")
    .get(row.wave, row.brand_id, row.kind, row.label, row.url, row.retailer, row.detail, row.dates) as { id: number };
  db.prepare("UPDATE campaign_suggestions SET status = 'kept', event_id = ? WHERE id = ?").run(ev.id, id);
  return toSuggestion({ ...row, status: "kept", event_id: ev.id });
}
