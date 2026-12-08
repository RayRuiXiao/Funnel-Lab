// Milestones added by hand on the Timeline, as in Tracksuit: "Add milestones for yourself,
// competitors or the category." They're stored as events with source 'manual', so the Timeline,
// diagnosis and Ask AI use them like any other event, and cite them first. Only manual ones can be deleted.

import { BRANDS, WAVES, type BrandId } from "../lib/domain.ts";
import { eventsChanged } from "./cache.ts";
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
 * Deletes a milestone added by hand, or a web find someone kept. A kept find's search record goes
 * too, so a later search can find it again. Market calendar events can't be deleted: 409.
 */
export function deleteMilestone(id: number) {
  const e = eventById(id);
  if (!e) throw new ApiError(404, "event_not_found", `No event with id ${id}.`);
  if (e.source === "logged") throw new ApiError(409, "logged_event", "This event is on the market calendar, which can't be changed here.");
  const db = getDb();
  db.prepare("DELETE FROM events WHERE id = ?").run(id);
  if (e.source === "web") db.prepare("DELETE FROM campaign_suggestions WHERE event_id = ?").run(id);
  eventsChanged();
  return e;
}
