// Performance guard for the profile endpoint: one aggregate per dimension, shared by every
// brand, and cached, with results identical to profiling each brand on its own.
import { describe, expect, it } from "vitest";
import { BRANDS, LATEST_WAVE, LATEST_YEAR_START, type BrandId } from "../lib/domain.ts";
import { getDb } from "./db.ts";
import { averagePoint, clearAggregateCache, conversion, funnelSeries, profile } from "./metrics.ts";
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
      // The Timeline's year, at each rolling average it offers beyond a month.
      for (const smoothing of [3, 6, 12]) funnelSeries({ start: LATEST_YEAR_START, end: LATEST_WAVE, smoothing, filters: {}, minimum_indicator: "INSUFFICIENT" });
    });
    expect(n).toBe(0);
  }, 20_000); // the whole start-up warm-up, ~2.5 s locally and slower on CI's runners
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
    const m = addMilestone({ brand_id: "audi", period: "2026-01", kind: "campaign", label: "Diagnosis cache test milestone (metrics test)" } as any);
    try {
      expect(await countQueriesAsync(() => diagnose(q, { narrate: false }), /FROM events/)).toBeGreaterThan(0);
    } finally {
      deleteMilestone(m.id);
    }
  });
});

describe("competitor average point", () => {
  const row = (w: number, x: number) => ({ w, aware: x, consider: x, investigate: x, usage: x, prefer: x });

  it("with one brand and equal weights, matches a brand's own point (n_eff is the number of people)", () => {
    const rows = [...Array(30)].map((_, i) => row(1, i < 12 ? 1 : 0));
    const pt = averagePoint(rows, "CONSIDERATION");
    expect(pt.value.percent).toBeCloseTo(0.4, 12);
    expect(pt.precision.n_eff).toBeCloseTo(30, 9);
    expect(pt.sample).toEqual({ size: 30, indicator: "INSUFFICIENT" });
  });

  it("is the weighted mean of each person's share of the competitors, with the variance of that mean", () => {
    const rows = [row(2, 0.5), row(1, 1), row(1, 0)];
    const pt = averagePoint(rows, "PROMPTED_AWARENESS");
    expect(pt.value.percent).toBeCloseTo(0.5, 12); // (2·0.5 + 1 + 0) / 4
    const variance = (4 * 0 + 1 * 0.25 + 1 * 0.25) / 16; // Σw²(x − x̄)² / (Σw)²
    expect(pt.precision.n_eff).toBeCloseTo((0.5 * 0.5) / variance, 9);
    expect(pt.precision.moe).toBeCloseTo(1.959964 * Math.sqrt(variance), 6);
  });

  it("falls back to the Kish base when everyone answers alike, and is empty with no one", () => {
    expect(averagePoint([row(1, 0.3), row(3, 0.3)], "USAGE").precision.n_eff).toBeCloseTo(16 / 10, 9);
    expect(averagePoint([], "USAGE")).toMatchObject({ value: { percent: 0 }, sample: { size: 0 } });
  });
});
