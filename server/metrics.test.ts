// Performance guard for the profile endpoint: one aggregate per dimension, shared by every
// brand, and cached, with results identical to profiling each brand on its own.
import { describe, expect, it } from "vitest";
import { BRANDS, LATEST_WAVE, type BrandId } from "../lib/domain.ts";
import { getDb } from "./db.ts";
import { clearAggregateCache, conversion, funnelSeries, profile } from "./metrics.ts";
import { warmCache } from "./warm.ts";
import { diagnose } from "./diagnose.ts";
import { addMilestone, deleteMilestone } from "./milestones.ts";

/** Counts aggregate queries against brand_responses while `fn` runs. */
function countQueries(fn: () => void, table = /brand_responses/) {
  const db = getDb();
  const prepare = db.prepare.bind(db);
  let n = 0;
  (db as any).prepare = (sql: string) => {
    const st = prepare(sql);
    const all = st.all.bind(st);
    (st as any).all = (...a: unknown[]) => { if (table.test(sql)) n++; return all(...(a as never[])); };
    return st;
  };
  try { fn(); } finally { (db as any).prepare = prepare; }
  return n;
}

describe("profile performance", () => {
  const w = { start: LATEST_WAVE - 2, end: LATEST_WAVE };
  const brands = BRANDS.map((b) => b.id as BrandId);

  it("runs one query per dimension for all brands, then serves repeats from the cache", () => {
    clearAggregateCache();
    expect(countQueries(() => profile(brands, "PROMPTED_AWARENESS", w))).toBe(4);
    expect(countQueries(() => profile(brands, "CONSIDERATION", w))).toBe(0); // same cuts, other column
  });

  it("gives the same rows as profiling each brand on its own", () => {
    clearAggregateCache();
    const together = profile(brands, "PREFERENCE", w);
    clearAggregateCache();
    const separately = brands.flatMap((b) => profile([b], "PREFERENCE", w));
    expect(together).toEqual(separately);
  });

  it("after start-up warming, the default pages run no queries at all", async () => {
    clearAggregateCache();
    await warmCache(() => {});
    const latest = { start: LATEST_WAVE - 2, end: LATEST_WAVE };
    const n = countQueries(() => {
      profile(brands, "PROMPTED_AWARENESS", latest);
      conversion(latest, {});
      funnelSeries({ start: 0, end: LATEST_WAVE, smoothing: 3, filters: {}, minimum_indicator: "INSUFFICIENT" });
    });
    expect(n).toBe(0);
  });
});

/** Async variant: counts queries (any table matching `table`) while an async call runs. */
async function countQueriesAsync(fn: () => Promise<unknown>, table: RegExp) {
  let n = 0;
  const db = getDb();
  const prepare = db.prepare.bind(db);
  (db as any).prepare = (sql: string) => { if (table.test(sql)) n++; return prepare(sql); };
  try { await fn(); } finally { (db as any).prepare = prepare; }
  return n;
}

describe("diagnosis cache", () => {
  it("answers a repeated question from memory, and recomputes once a milestone is added", async () => {
    // Audi, January 2026: outside the windows other test files diagnose (as in milestones.test.ts).
    const q = { brand_id: "tesla" as BrandId, metric: "CONSIDERATION" as const };
    await diagnose(q, { narrate: false });
    expect(await countQueriesAsync(() => diagnose(q, { narrate: false }), /FROM events/)).toBe(0);
    const m = addMilestone({ brand_id: "audi", period: "2026-01", kind: "campaign", label: "Cache test milestone" } as any);
    try {
      expect(await countQueriesAsync(() => diagnose(q, { narrate: false }), /FROM events/)).toBeGreaterThan(0);
    } finally {
      deleteMilestone(m.id);
    }
  });
});
