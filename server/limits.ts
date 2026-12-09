// Spending guards for a public deployment. Each model call costs money on the host's key, so
// calls are capped per visitor per hour and for the whole server per day. Boost requests write to
// the database, so they get a per-visitor cap too. Counts live in memory: a restart resets them,
// which is fine for one small instance. The provider-side spending limit is the real backstop.

import type { Context } from "hono";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const num = (v: string | undefined, fallback: number) => (v && Number.isFinite(Number(v)) ? Number(v) : fallback);

export const limits = () => ({
  modelPerVisitorPerHour: num(process.env.MODEL_CALLS_PER_VISITOR_PER_HOUR, 30),
  modelPerDay: num(process.env.MODEL_CALLS_PER_DAY, 300),
  boostsPerVisitorPerHour: num(process.env.BOOSTS_PER_VISITOR_PER_HOUR, 10),
  webSearchesPerDay: num(process.env.WEB_SEARCHES_PER_DAY, 100),
  summariesPerVisitorPerHour: num(process.env.SUMMARIES_PER_VISITOR_PER_HOUR, 120),
});

const hits = new Map<string, number[]>();

/** Records a hit and says whether it's within `max` per `windowMs`. */
function take(key: string, max: number, windowMs: number, now = Date.now()) {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  const ok = recent.length < max;
  if (ok) recent.push(now);
  hits.set(key, recent);
  return ok;
}

/** The visitor's address. Behind a host's proxy it's the first x-forwarded-for entry. */
export function visitor(c: Context) {
  return c.req.header("x-forwarded-for")?.split(",")[0].trim() || c.req.header("x-real-ip") || "local";
}

export type Verdict = { ok: true } | { ok: false; reason: string };

/** One model call (a chat turn or a written summary). Checks the visitor cap, then the daily cap. */
export function takeModelCall(who: string): Verdict {
  const l = limits();
  if (!take(`model:${who}`, l.modelPerVisitorPerHour, HOUR)) {
    return { ok: false, reason: `You've reached ${l.modelPerVisitorPerHour} assistant answers this hour. Try again later.` };
  }
  if (!take("model:*", l.modelPerDay, DAY)) {
    return { ok: false, reason: "The assistant has reached today's limit for this demo. Everything else still works." };
  }
  return { ok: true };
}

export function takeBoost(who: string): Verdict {
  const max = limits().boostsPerVisitorPerHour;
  return take(`boost:${who}`, max, HOUR) ? { ok: true } : { ok: false, reason: `You've sent ${max} boost requests this hour. Try again later.` };
}

/** `n` web searches, for the whole server per day (each costs a few cents on the host's key). All or none. */
export function takeWebSearch(n = 1, now = Date.now()): Verdict {
  const recent = (hits.get("web:*") ?? []).filter((t) => now - t < DAY);
  if (recent.length + n > limits().webSearchesPerDay) return { ok: false, reason: "Web search has reached today's limit for this demo." };
  hits.set("web:*", [...recent, ...Array(n).fill(now)]);
  return { ok: true };
}

/** Keeping or dismissing a found campaign writes to the shared timeline, so it's capped per visitor. */
export function takeCampaignEdit(who: string): Verdict {
  return take(`campaign:${who}`, 60, HOUR) ? { ok: true } : { ok: false, reason: "You've reviewed 60 campaigns this hour. Try again later." };
}

/** Adding or deleting a milestone writes to the shared timeline too: capped per visitor. */
export function takeMilestoneEdit(who: string): Verdict {
  return take(`milestone:${who}`, 60, HOUR) ? { ok: true } : { ok: false, reason: "You've changed 60 milestones this hour. Try again later." };
}

/**
 * A Timeline summary. Its model call is a separate takeModelCall (over that limit the template is
 * used); this cap stops one visitor running summaries without end.
 */
export function takeSummary(who: string): Verdict {
  const max = limits().summariesPerVisitorPerHour;
  return take(`summary:${who}`, max, HOUR) ? { ok: true } : { ok: false, reason: `You've run ${max} summaries this hour. Try again later.` };
}

/** Tests only. */
export const resetLimits = () => hits.clear();
