// Milestones added by hand on the Timeline, as in Tracksuit: "Add milestones for yourself,
// competitors or the category." They're stored as events with source 'manual', so the Timeline,
// diagnosis and Ask AI use them like any other event, and cite them first. Only manual ones can be deleted;
// any event's name, details and links can be corrected (editEvent).

import { BRANDS, WAVES, type BrandId } from "../lib/domain.ts";
import { eventsChanged } from "./cache.ts";
import { pageKey } from "./campaigns.ts";
import { getDb } from "./db.ts";
import { ApiError } from "./errors.ts";
import { eventById } from "./metrics.ts";

export const EVENT_KINDS = ["promotion", "pricing", "campaign", "product", "seasonality"] as const;
export const LABEL_MAX = 120;

export interface NewMilestone {
  brand_id: BrandId;
  period: string; // YYYY-MM or YYYY-MM-01
  kind: (typeof EVENT_KINDS)[number];
  label: string;
  detail?: string;
  dates?: string;
  retailer?: string;
}

const month = (wave: string) => wave.slice(0, 7);

export function addMilestone(m: NewMilestone) {
  if (!BRANDS.some((b) => b.id === m.brand_id)) throw new ApiError(422, "validation_failed", `brand_id: unknown brand "${m.brand_id}"`);
  const wave = WAVES.indexOf(`${month(m.period)}-01`);
  if (wave < 0) {
    throw new ApiError(422, "validation_failed", `period: ${m.period} is outside the survey (${month(WAVES[0])} – ${month(WAVES.at(-1)!)})`);
  }
  const row = getDb()
    .prepare("INSERT INTO events (wave, brand_id, kind, label, source, retailer, detail, dates) VALUES (?,?,?,?, 'manual', ?,?,?) RETURNING id")
    .get(wave, m.brand_id, m.kind, m.label, m.retailer || null, m.detail || null, m.dates || null) as { id: number };
  eventsChanged();
  return eventById(row.id)!;
}

/**
 * Deletes a milestone added by hand for good. A campaign kept from the web comes off the timeline and
 * goes back to the finds (not kept), where it can be added again or deleted. Market calendar events
 * can't be deleted, only taken off the timeline (setHidden): 409.
 */
export function deleteMilestone(id: number) {
  const e = eventById(id);
  if (!e) throw new ApiError(404, "event_not_found", `No event with id ${id}.`);
  if (e.source === "logged") throw new ApiError(409, "logged_event", "This event is on the market calendar: take it off the timeline instead of deleting it.");
  const db = getDb();
  db.prepare("DELETE FROM events WHERE id = ?").run(id);
  if (e.source === "web") db.prepare("UPDATE campaign_suggestions SET status = 'pending', event_id = NULL WHERE event_id = ?").run(id);
  eventsChanged();
  return e;
}

/**
 * Takes a market calendar event or a milestone added by hand off the timeline (hidden), or puts it
 * back. It stays listed in Find campaigns › All campaigns either way. Campaigns kept from the web
 * come off with DELETE instead (they go back to the finds): 409.
 */
export function setHidden(id: number, hidden: boolean) {
  const e = eventById(id);
  if (!e) throw new ApiError(404, "event_not_found", `No event with id ${id}.`);
  if (e.source === "web") throw new ApiError(409, "web_event", "A campaign kept from the web comes off the timeline with DELETE; it goes back to the finds.");
  getDb().prepare("UPDATE events SET hidden = ? WHERE id = ?").run(hidden ? 1 : 0, id);
  eventsChanged();
  return eventById(id)!;
}

export interface EventEdit { label?: string; detail?: string | null; sources?: string[] }

/**
 * Corrects any event's name, details or links (the first link becomes `url`): one on the market
 * calendar, a milestone added by hand, or a campaign kept from the web, whose find changes with it
 * (and, like a find, keeps at least one link).
 */
export function editEvent(id: number, edit: EventEdit) {
  const e = eventById(id);
  if (!e) throw new ApiError(404, "event_not_found", `No event with id ${id}.`);
  const keys = new Set<string>();
  const sources = edit.sources?.filter((u) => { const k = pageKey(u); return k && !keys.has(k) && keys.add(k); }) ?? e.sources;
  if (e.source === "web" && !sources.length) throw new ApiError(422, "validation_failed", "sources: keep at least one link");
  const label = edit.label ?? e.label;
  const detail = edit.detail === undefined ? e.detail : edit.detail || null;
  const json = sources.length ? JSON.stringify(sources) : null;
  const db = getDb();
  db.prepare("UPDATE events SET label = ?, detail = ?, sources = ?, url = ? WHERE id = ?").run(label, detail, json, sources[0] ?? null, id);
  if (e.source === "web") {
    db.prepare("UPDATE campaign_suggestions SET label = ?, detail = ?, sources = ?, url = ? WHERE event_id = ?").run(label, detail, json, sources[0], id);
  }
  eventsChanged();
  return eventById(id)!;
}
