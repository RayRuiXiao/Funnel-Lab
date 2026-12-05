// Performance guard for the profile endpoint: one aggregate per dimension, shared by every
// brand, and cached, with results identical to profiling each brand on its own.
import { describe, expect, it } from "vitest";
import { BRANDS, LATEST_WAVE, type BrandId } from "../lib/domain.ts";
import { getDb } from "./db.ts";
import { clearAggregateCache, profile } from "./metrics.ts";

/** Counts aggregate queries against brand_responses while `fn` runs. */
function countQueries(fn: () => void) {
  const db = getDb();
  const prepare = db.prepare.bind(db);
  let n = 0;
  (db as any).prepare = (sql: string) => {
    const st = prepare(sql);
    const all = st.all.bind(st);
    (st as any).all = (...a: unknown[]) => { if (/brand_responses/.test(sql)) n++; return all(...(a as never[])); };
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
});
