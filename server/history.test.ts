// The survey's earlier year, Dec 2024 – Nov 2025, added before the original Dec 2025 – Nov 2026.
// 1. Nothing in Dec 2025 – Nov 2026 changed: the same respondents, answers, weights and AI-perception rows
//    (fingerprinted from the database as it was before the earlier year existed), and exact values the
//    other tests and the demo's stories rely on.
// 2. The earlier year is complete and calm: every month surveyed, no planted story, runs smoothly into
//    Dec 2025, and gives the dashboard's year full rolling averages and a year-on-year comparison.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BRANDS, LATEST_YEAR_START, WAVES } from "../lib/domain.ts";
import { app } from "./app.ts";
import { getDb } from "./db.ts";

const VIEW = "/v2/category-views/cv_new_cars_nz";
const LABS = "/v2/labs/category-views/cv_new_cars_nz";
const get = async (path: string, q: Record<string, string> = {}) => (await (await app.request(`${path}?${new URLSearchParams(q)}`)).json()) as any;
const funnel = (q: Record<string, string>) => get(`${VIEW}/funnel`, { minimum_indicator: "INSUFFICIENT", ...q }).then((b) => b.items as any[]);
const sha256 = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const rows = (sql: string) => getDb().prepare(sql).all(LATEST_YEAR_START) as Record<string, unknown>[];
const asPeriod = (r: Record<string, unknown>): Record<string, unknown> => ({ ...r, wave: WAVES[r.wave as number] });

describe("Dec 2025 – Nov 2026 is exactly as it was before the earlier year was added", () => {
  it("has the same respondents, answers and weights, row for row (ids 1–7,782)", () => {
    const resp = rows("SELECT id, wave, gender, age, region, income, weight FROM respondents WHERE wave >= ? ORDER BY id").map(asPeriod);
    expect([resp.length, resp[0].id, resp.at(-1)!.id]).toEqual([7782, 1, 7782]);
    expect(sha256(resp)).toBe("de39522ef88c88c262a9a64ff6cd110e05d5e6cb676a0c26ae2499ce10ed150d");
    const brand = rows("SELECT b.* FROM brand_responses b JOIN respondents r ON r.id = b.respondent_id WHERE r.wave >= ? ORDER BY b.respondent_id, b.brand_id");
    expect(sha256(brand)).toBe("2c1ea01bcff8aac47cd2a109017a7d87fc2b246e3bdecdd5bea1e686f56f1a28");
    const stmt = rows("SELECT s.* FROM statement_responses s JOIN respondents r ON r.id = s.respondent_id WHERE r.wave >= ? ORDER BY s.respondent_id, s.brand_id, s.statement");
    expect(sha256(stmt)).toBe("75e2b9c0e9779d8631f25fc84601a777c9c7518e812a0eb216a9a0090577795f");
    const ai = rows("SELECT * FROM ai_perception WHERE wave >= ? ORDER BY wave, brand_id, model").map(asPeriod);
    expect(sha256(ai)).toBe("d2e2d20160d0ce447e3be3506a29c1d58f4969f1b9080108ff41972a0e0c6cce");
  });

  it("gives every single-month funnel point the same value, base and precision", async () => {
    const items = await funnel({ start_period: "2025-12-01", end_period: "2026-11-01", smoothing: "1mo" });
    // Rounded to 12 significant digits: the rows are pinned exactly above, and a sum's last bits depend on
    // the order SQLite adds rows in, which isn't part of what's being checked.
    const r = (x: number) => Number(x.toPrecision(12));
    const points = items
      .map((i) => [i.period, i.brand_id, i.metric, r(i.value.percent), r(i.value.weight), r(i.value.base_weight), i.sample.size, r(i.precision.n_eff)])
      .sort((a, b) => (a[0] + a[1] + a[2]).localeCompare(b[0] + b[1] + b[2]));
    expect(points).toHaveLength(12 * 11 * 5);
    expect(sha256(points)).toBe("ad92de6caf53806bbfd30504f04f9d2323a53c1a678a42a43563b6e15fcce916");
  });

  it("keeps the stories' numbers (to 12 decimal places)", async () => {
    const same = (x: number, pinned: number) => expect(x).toBeCloseTo(pinned, 12);
    const at = async (period: string, smoothing: string, brand: string, metric: string, filters: string[] = []) =>
      (await funnel({ start_period: period, end_period: period, smoothing, brand_ids: JSON.stringify([brand]), metrics: JSON.stringify([metric]), filters: JSON.stringify(filters) }))[0];
    // The price war: Tesla's consideration, overall and among middle incomes in Auckland; BYD's gain.
    same((await at("2026-08-01", "3mo", "tesla", "CONSIDERATION")).value.percent, 0.26620370383871933);
    const nov = await at("2026-11-01", "3mo", "tesla", "CONSIDERATION");
    same(nov.value.percent, 0.20014405585260228);
    expect(nov.sample.size).toBe(1939);
    const war = ["Region:Auckland", "Household income:$50,000 - $99,999", "Household income:$100,000 - $149,999"];
    same((await at("2026-08-01", "3mo", "tesla", "CONSIDERATION", war)).value.percent, 0.3224947164008305);
    same((await at("2026-11-01", "3mo", "tesla", "CONSIDERATION", war)).value.percent, 0.12430631053799805);
    same((await at("2026-11-01", "3mo", "byd", "CONSIDERATION")).value.percent, 0.28605402755123344);
    // Honda's Prelude giveaway among 18–34s.
    const young = ["Age:18 to 24 years", "Age:25 to 34 years"];
    same((await at("2026-03-01", "1mo", "honda", "INVESTIGATION", young)).value.percent, 0.19920834740873214);
    same((await at("2026-06-01", "1mo", "honda", "INVESTIGATION", young)).value.percent, 0.30824661546098014);
    // Value for money, and what AI assistants started saying in August.
    const value = await get(`${VIEW}/statements`, { start_period: "2026-09-01", end_period: "2026-11-01", brand_ids: '["tesla"]' });
    same(value.items.find((i: any) => i.statement === "Is good value for money").value.percent, 0.22673418175592067);
    const ai = (await get(`${LABS}/ai-perception`, { brand_ids: '["tesla"]' })).items.find((r: any) => r.period === "2026-08-01");
    same(ai.sentiment, 0.35239449915113963);
    expect(ai.associations).toEqual(["premium-priced", "electric", "Autopilot", "Model Y", "pricier than BYD"]);
  });
});

describe("the earlier year, Dec 2024 – Nov 2025", () => {
  const earlier = WAVES.slice(0, LATEST_YEAR_START);

  it("surveys every month, like the year after it", async () => {
    expect(earlier[0]).toBe("2024-12-01");
    const sizes = (await funnel({ start_period: WAVES[0], end_period: earlier.at(-1)!, smoothing: "1mo", brand_ids: '["tesla"]', metrics: '["CONSIDERATION"]' }))
      .map((i) => i.sample.size);
    expect(sizes).toHaveLength(12);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(600);
    expect(Math.max(...sizes)).toBeLessThan(680);
  });

  it("gives the dashboard's first months full rolling averages, and changes to compare", async () => {
    const monthly = (await funnel({ start_period: WAVES[0], end_period: "2025-12-01", smoothing: "1mo", brand_ids: '["tesla"]', metrics: '["CONSIDERATION"]' }))
      .map((i) => i.sample.size);
    for (const months of [3, 6, 12]) {
      const [dec] = await funnel({ start_period: "2025-12-01", end_period: "2025-12-01", smoothing: `${months}mo`, brand_ids: '["tesla"]', metrics: '["CONSIDERATION"]' });
      expect(dec.sample.size).toBe(monthly.slice(-months).reduce((a, b) => a + b, 0)); // every month of the average, none missing
    }
    const [first] = await funnel({ start_period: "2025-12-01", end_period: "2025-12-01", smoothing: "3mo", brand_ids: '["tesla"]', metrics: '["CONSIDERATION"]' });
    expect(first.change.vs_period).toBe("2025-09-01");
  });

  it("is calm: no story, small moves, few significant changes", async () => {
    const items = await funnel({ start_period: "2025-02-01", end_period: "2026-02-01", smoothing: "3mo" });
    const series = new Map<string, any[]>();
    for (const i of items) series.set(`${i.brand_id} ${i.metric}`, [...(series.get(`${i.brand_id} ${i.metric}`) ?? []), i]);
    const changes: boolean[] = [];
    for (const [name, pts] of series) {
      const year = pts.filter((p) => p.period < "2025-12-01");
      const mean = year.reduce((s, p) => s + p.value.percent, 0) / year.length;
      for (const p of year) expect(Math.abs(p.value.percent - mean), `${name} ${p.period}`).toBeLessThan(0.04);
      // It runs into the original year smoothly: Sep–Nov 2025 against Dec 2025 – Feb 2026.
      const [nov, feb] = ["2025-11-01", "2026-02-01"].map((m) => pts.find((p) => p.period === m).value.percent);
      expect(Math.abs(feb - nov), name).toBeLessThan(0.04);
      // Each 3-month average against the 3 months before it, from May 2025 (the first with 3 months before).
      changes.push(...year.filter((p) => p.period >= "2025-05-01").map((p) => p.change.is_significant as boolean));
    }
    expect(changes.filter(Boolean).length / changes.length).toBeLessThan(0.05); // no more than chance
  });

  it("has none of the stories: no price war, no giveaway, no change in what AI assistants say, no events", async () => {
    const value = async (from: string, to: string) =>
      (await get(`${VIEW}/statements`, { start_period: from, end_period: to, brand_ids: '["tesla"]' })).items.find((i: any) => i.statement === "Is good value for money").value.percent;
    for (const [from, to] of [["2024-12-01", "2025-02-01"], ["2025-03-01", "2025-05-01"], ["2025-06-01", "2025-08-01"], ["2025-09-01", "2025-11-01"]]) {
      expect(await value(from, to)).toBeGreaterThan(0.27); // Sep–Nov 2026, in the price war: 23%
    }
    const young = await funnel({
      start_period: WAVES[0], end_period: "2025-11-01", smoothing: "1mo", brand_ids: '["honda"]', metrics: '["INVESTIGATION"]',
      filters: '["Age:18 to 24 years","Age:25 to 34 years"]',
    });
    for (const m of young) expect(m.value.percent, m.period).toBeLessThan(0.27); // May–Jul 2026, in the giveaway: 30–31%
    const ai = (await get(`${LABS}/ai-perception`, { brand_ids: '["tesla","byd"]' })).items as any[];
    const before = (brand: string, month: string) => ai.filter((r) => r.brand_id === brand && r.period < month);
    expect(before("tesla", "2026-08-01").flatMap((r) => r.associations)).not.toContain("pricier than BYD");
    expect(before("byd", "2026-09-01").flatMap((r) => r.associations)).not.toContain("best-value EV");
    expect(ai.filter((r) => r.period < "2025-12-01")).toHaveLength(24);
    expect(ai.filter((r) => r.period < "2025-12-01").every((r) => r.sample_answer === null)).toBe(true);
    const events = (await get(`${LABS}/events`)).items as any[];
    expect(events.filter((e) => e.source === "logged").every((e) => e.period >= "2025-12-01")).toBe(true);
  });

  // Its seed was searched for (scripts/seed-search.ts) so that its noise doesn't read as stories where the
  // dashboard reaches into it. With the first seed, Kia had 12 of 25 "real" 6-month rises and Tesla's
  // consideration fell 9 points from Dec 2024 to Jan 2025 (p = 0.001).
  it("shows no stories nobody planted where the dashboard reaches into it", async () => {
    const six = await funnel({ start_period: "2025-12-01", end_period: "2026-05-01", smoothing: "6mo" });
    const real = six.filter((i) => i.change.is_significant);
    expect(six).toHaveLength(330);
    expect(real.length).toBeLessThanOrEqual(20); // chance alone is about 16 of 330; BYD and Jaecoo grow on purpose
    for (const b of BRANDS.map((x) => x.id).filter((id) => id !== "byd" && id !== "jaecoo")) {
      expect(real.filter((i) => i.brand_id === b).length, b).toBeLessThanOrEqual(3);
    }
    // Month on month, Tesla, BYD and Honda move no more than chance allows (|z| < 3), except usage,
    // investigation and preference into or out of a peak buying month, which the season moves on purpose.
    const peak = (period: string) => ["12", "01", "03"].includes(period.slice(5, 7));
    const months = await funnel({ start_period: "2025-01-01", end_period: "2025-12-01", smoothing: "1mo", brand_ids: '["tesla","byd","honda"]' });
    for (const m of months) {
      const seasonal = m.metric !== "PROMPTED_AWARENESS" && m.metric !== "CONSIDERATION" && peak(m.period) !== peak(m.change.vs_period);
      if (!seasonal) expect(m.change.p_value, `${m.brand_id} ${m.metric} ${m.change.vs_period} → ${m.period}`).toBeGreaterThan(0.0027);
    }
    const ids = async (q: Record<string, string>) => (await get(`${LABS}/diagnosis`, { narrate: "false", ...q })).hypotheses.map((h: any) => h.id);
    expect(await ids({ metric: "CONSIDERATION", end_period: "2025-01-01", smoothing: "1mo" })).toEqual(["noise"]);
    expect(await ids({ brand_id: "kia", metric: "CONSIDERATION", end_period: "2026-03-01", smoothing: "6mo" })).toEqual(["noise"]);
  });

  it("makes a year-on-year comparison possible: Tesla's consideration, Sep–Nov 2026 against Sep–Nov 2025", async () => {
    const d = await get(`${LABS}/diagnosis`, { narrate: "false", from_period: "2025-11-01", end_period: "2026-11-01" });
    expect(d.plain.period).toMatch(/^Sept?–Nov 2026 vs Sept?–Nov 2025$/); // "Sept" or "Sep", by the runtime's locale data
    expect(d.headline.significant).toBe(true);
    expect(d.headline.diff).toBeLessThan(-0.03);
    expect(d.statement_drivers[0].statement).toBe("Is good value for money");
  });
});
