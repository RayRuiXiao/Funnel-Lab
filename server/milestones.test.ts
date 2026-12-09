// Milestones added by hand on the Timeline: create, list and delete, validation, and the rule
// that only hand-added events can be deleted.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "./app.ts";
import { getDb } from "./db.ts";
import { resetLimits } from "./limits.ts";

const LABS = "/v2/labs/category-views/cv_new_cars_nz";
const BRAND = "audi"; // Jan 2026 for Audi: outside every window the other test files diagnose

const req = async (path: string, init?: { method: string; body?: object; visitor?: string }) => {
  const res = await app.request(LABS + path, init && {
    method: init.method,
    headers: { "content-type": "application/json", ...(init.visitor ? { "x-forwarded-for": init.visitor } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};
const add = (body: object) => req("/events", { method: "POST", body });
const remove = (id: number | string, visitor?: string) => req(`/events/${id}`, { method: "DELETE", visitor });
const list = async () => (await req("/events")).body.items as any[];
// Every milestone this file adds carries TAG, so it deletes only its own (other test files add Audi milestones too).
const TAG = "(milestones test)";
const valid = { brand_id: BRAND, period: "2026-01", kind: "campaign", label: `Audi Q6 e-tron test-drive weekend ${TAG}` };
const CALENDAR = "Audi calendar event (test)"; // a market calendar event of our own, so other test files' events are untouched

beforeEach(() => resetLimits());
afterAll(() => {
  getDb().prepare("DELETE FROM events WHERE source = 'manual' AND label LIKE ?").run(`%${TAG}`);
  getDb().prepare("DELETE FROM events WHERE source = 'logged' AND label LIKE ?").run(`${CALENDAR}%`);
});

describe("manual milestones", () => {
  it("creates one, lists it with the other events, then deletes it", async () => {
    const created = await add({ ...valid, detail: "  Free test drives at every dealer.  ", retailer: "Audi dealers", dates: "" });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(Number), brand_id: BRAND, brand_name: "Audi", period: "2026-01-01", kind: "campaign", label: valid.label,
      source: "manual", detail: "Free test drives at every dealer.", retailer: "Audi dealers", dates: null, url: null, sources: [], hidden: false,
    });

    const items = await list();
    expect(items).toContainEqual(created.body);
    expect(items.some((e) => e.source === "logged")).toBe(true);

    const deleted = await remove(created.body.id);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ id: created.body.id, source: "manual" });
    expect((await list()).some((e) => e.id === created.body.id)).toBe(false);
    // Not deleted again by its id: the test files share one database, and SQLite gives the next event the
    // highest free id, so another file's new event (a kept web find, say) may already have it.
    expect((await remove(999999)).status).toBe(404);
  });

  it("takes YYYY-MM-01 as well as YYYY-MM", async () => {
    const r = await add({ ...valid, period: "2026-01-01", kind: "seasonality", label: `Back to school ${TAG}` });
    expect(r.status).toBe(201);
    expect(r.body.period).toBe("2026-01-01");
  });

  it("rejects an unknown brand, a month outside the survey and bad fields with 422", async () => {
    for (const bad of [
      { ...valid, brand_id: "nivea" },
      { ...valid, period: "2024-03" }, // before the survey
      { ...valid, period: "2026-12" }, // after it
      { ...valid, period: "March" },
      { ...valid, kind: "rumour" },
      { ...valid, label: "   " },
      { ...valid, label: "x".repeat(121) },
    ]) {
      const r = await add(bad);
      expect(r.status, JSON.stringify(bad)).toBe(422);
      expect(r.body.error_code).toBe("validation_failed");
    }
    expect((await add({ ...valid, period: "2024-03" })).body.message).toMatch(/outside the survey \(2025-12 – 2026-11\)/);
    expect((await remove("abc")).status).toBe(422);
  });

  it("refuses to delete logged events (409)", async () => {
    const logged = (await list()).find((e) => e.source === "logged");
    const r = await remove(logged.id);
    expect(r.status).toBe(409);
    expect(r.body.error_code).toBe("logged_event");
    expect((await list()).some((e) => e.id === logged.id)).toBe(true);
  });

  it("takes calendar events and milestones off the timeline and puts them back; they stay listed", async () => {
    const cal = getDb().prepare("INSERT INTO events (wave, brand_id, kind, label, source) VALUES (1, ?, 'campaign', ?, 'logged') RETURNING id").get(BRAND, CALENDAR) as { id: number };
    const manual = (await add({ ...valid, label: `Audi hidden-then-shown milestone ${TAG}` })).body;
    const patch = (id: number, body: object) => req(`/events/${id}`, { method: "PATCH", body });
    const listAll = async () => (await req("/events?include_hidden=true")).body.items as any[];
    for (const id of [cal.id, manual.id]) {
      const off = await patch(id, { hidden: true });
      expect(off.status).toBe(200);
      expect(off.body.hidden).toBe(true);
      expect((await list()).some((e) => e.id === id)).toBe(false); // off the timeline
      expect((await listAll()).find((e) => e.id === id)?.hidden).toBe(true); // still listed
      const on = await patch(id, { hidden: false });
      expect(on.body.hidden).toBe(false);
      expect((await list()).some((e) => e.id === id)).toBe(true);
    }
    expect((await patch(cal.id, { hidden: "yes" })).status).toBe(422);
    expect((await patch(999999, { hidden: true })).status).toBe(404);
  });

  it("corrects any event's name, details and links: the market calendar's and a milestone's", async () => {
    const SITE = "https://www.audi.co.nz/q6/";
    const cal = getDb().prepare("INSERT INTO events (wave, brand_id, kind, label, source, url) VALUES (1, ?, 'campaign', ?, 'logged', ?) RETURNING id").get(BRAND, CALENDAR, SITE) as { id: number };
    const manual = (await add({ ...valid, label: `Audi milestone to correct ${TAG}` })).body;
    const patch = (id: number, body: object) => req(`/events/${id}`, { method: "PATCH", body });
    const IG = "https://www.instagram.com/p/audi_nz_q6/";
    const fixed = await patch(cal.id, { label: `${CALENDAR}, corrected`, detail: " Launch event in Auckland. ", sources: [SITE, IG, IG.slice(0, -1)] });
    expect(fixed.status).toBe(200);
    expect(fixed.body).toMatchObject({ label: `${CALENDAR}, corrected`, detail: "Launch event in Auckland.", url: SITE, sources: [SITE, IG], source: "logged", hidden: false });
    expect((await list()).find((e) => e.id === cal.id)).toMatchObject({ label: `${CALENDAR}, corrected`, sources: [SITE, IG] });
    // Only what's sent changes, hiding can go with it, and a milestone can lose its links and details.
    expect((await patch(manual.id, { sources: [IG], hidden: true })).body).toMatchObject({ label: `Audi milestone to correct ${TAG}`, sources: [IG], url: IG, hidden: true });
    expect((await patch(manual.id, { sources: [], detail: null })).body).toMatchObject({ label: `Audi milestone to correct ${TAG}`, sources: [], url: null, detail: null, hidden: true });
    for (const bad of [{}, { label: " " }, { label: "x".repeat(121) }, { detail: "x".repeat(501) }, { sources: ["ftp://audi.co.nz/q6"] }, { sources: Array(9).fill(IG) }]) {
      expect((await patch(cal.id, bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect((await patch(999999, { label: "x" })).status).toBe(404);
  });

  it("caps changes per visitor", async () => {
    for (let i = 0; i < 60; i++) expect((await remove(999999, "203.0.113.7")).status).toBe(404);
    const r = await remove(999999, "203.0.113.7");
    expect(r.status).toBe(429);
    expect(r.body.error_code).toBe("rate_limited");
    expect((await remove(999999, "203.0.113.8")).status).toBe(404); // someone else isn't affected
  });
});
