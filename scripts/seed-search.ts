// Picks the earlier year's random seed (server/seed.ts EARLIER_YEAR_SEED). Dec 2025 – Nov 2026 never
// changes; only Dec 2024 – Nov 2025 is redrawn, so the search can only choose how that year's noise falls.
// A year of pure noise still throws up a few "real" changes by chance, and comparisons reaching into it
// (6- and 12-month averages, same period last year) would then show stories nobody planted. Each candidate
// is scored on comparisons where nothing was planted (no story yet, and no difference in seasonality):
//   • changes on the dashboard's months whose earlier window reaches into the earlier year (3, 6, 12 months),
//   • the same months a year earlier (3 and 6 months), and changes within the earlier year (3 and 6 months),
//     for every brand × funnel metric and every brand × statement;
//   • the largest month-on-month move (z) for Tesla, BYD and Honda from Dec 2024 to Dec 2025.
// Candidates must also stay within limits on what the 6-month Timeline shows by default (its first points,
// Dec 2025 – May 2026, against the 6 months before): near chance overall, no run of "real" changes for one
// brand, and no month-on-month jump beyond |z| = 3 for Tesla, BYD or Honda.
// Usage: npx tsx scripts/seed-search.ts [candidates=400]
import { DatabaseSync } from "node:sqlite";
import { BRANDS, LATEST_WAVE, LATEST_YEAR_START, METRICS, STATEMENTS, WAVES, type BrandId, type Metric } from "../lib/domain.ts";
import { kishNeff, twoProportionTest } from "../lib/stats.ts";
import { SCHEMA } from "../server/db.ts";
import { EARLIER_YEAR_SEED, LATEST_YEAR_SEED, assertStreamsApart, seedRespondents, streams } from "../server/seed.ts";

const CANDIDATES = Number(process.argv[2] ?? 400);
const FIRST_CANDIDATE = 20251202; // the seed first chosen for the earlier year (a year before 20261202)
const latestYear = WAVES.map((_, w) => w).filter((w) => w >= LATEST_YEAR_START);
const earlierYear = WAVES.map((_, w) => w).filter((w) => w < LATEST_YEAR_START);
const COL: Record<Metric, string> = { PROMPTED_AWARENESS: "aware", CONSIDERATION: "consider", INVESTIGATION: "investigate", USAGE: "usage", PREFERENCE: "prefer" };
const at = (month: string) => WAVES.indexOf(`${month}-01`);
const NEVER = Infinity;

/** The first wave a planted story (2026) touches each brand × metric, from server/seed.ts. */
function storyFrom(b: BrandId, m: Metric | "statement", st?: string): number {
  if (m === "statement") return st === "Is good value for money" && (b === "tesla" || b === "byd") ? at("2026-09") : b === "byd" ? at("2026-01") : b === "jaecoo" ? at("2026-02") : NEVER;
  if (b === "byd") return at("2026-01"); // awareness grows through 2026, and everything below it with it
  if (b === "jaecoo") return at("2026-02");
  if (b === "tesla") return m === "PROMPTED_AWARENESS" ? NEVER : at("2026-09");
  if (b === "honda") return m === "PROMPTED_AWARENESS" ? NEVER : at("2026-05");
  return NEVER;
}
/** End-of-year deals and the March year-end lift usage, so usage, investigation and preference follow the calendar. */
const SEASONAL_METRICS = new Set<string>(["USAGE", "INVESTIGATION", "PREFERENCE"]);
const SEASON: Record<string, number> = { "12": 0.3, "01": 0.2, "03": 0.3 };
const season = (start: number, end: number) => WAVES.slice(start, end + 1).reduce((s, d) => s + (SEASON[d.slice(5, 7)] ?? 0), 0);

interface Month { n: number; w: number; w2: number; x: Record<string, number> }
type Months = Map<string, Month>; // `${wave}|${brand}|${metric or statement}`

/** Per-month weighted sums for the funnel metrics (base: everyone) and statements (base: aware of the brand). */
function monthly(db: DatabaseSync): Months {
  const out: Months = new Map();
  const funnel = db.prepare(
    `SELECT r.wave, b.brand_id, COUNT(*) n, SUM(r.weight) w, SUM(r.weight*r.weight) w2, SUM(r.weight*b.aware) aware, SUM(r.weight*b.consider) consider,
            SUM(r.weight*b.investigate) investigate, SUM(r.weight*b.usage) usage, SUM(r.weight*b.prefer) prefer
     FROM brand_responses b JOIN respondents r ON r.id = b.respondent_id GROUP BY r.wave, b.brand_id`,
  ).all() as Record<string, number & string>[];
  for (const r of funnel) out.set(`${r.wave}|${r.brand_id}|funnel`, { n: r.n, w: r.w, w2: r.w2, x: r });
  const aware = db.prepare(
    `SELECT r.wave, b.brand_id, COUNT(*) n, SUM(r.weight) w, SUM(r.weight*r.weight) w2 FROM brand_responses b JOIN respondents r ON r.id = b.respondent_id
     WHERE b.aware = 1 GROUP BY r.wave, b.brand_id`,
  ).all() as Record<string, number & string>[];
  const agree = db.prepare(
    `SELECT r.wave, s.brand_id, s.statement, SUM(r.weight) w FROM statement_responses s JOIN respondents r ON r.id = s.respondent_id GROUP BY r.wave, s.brand_id, s.statement`,
  ).all() as Record<string, number & string>[];
  for (const r of aware) out.set(`${r.wave}|${r.brand_id}|statement`, { n: r.n, w: r.w, w2: r.w2, x: {} });
  for (const r of agree) out.get(`${r.wave}|${r.brand_id}|statement`)!.x[r.statement] = r.w;
  return out;
}

/** One year of respondents, generated in memory from a seed's streams. */
function generate(waves: number[], seed: number, firstId: number): Months {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  db.exec("BEGIN");
  seedRespondents(waves, streams(seed), firstId, {
    resp: db.prepare("INSERT INTO respondents (id, wave, gender, age, region, income, weight) VALUES (?,?,?,?,?,?,?)"),
    brand: db.prepare("INSERT INTO brand_responses VALUES (?,?,?,?,?,?,?)"),
    stmt: db.prepare("INSERT INTO statement_responses VALUES (?,?,?)"),
  });
  db.exec("COMMIT");
  const out = monthly(db);
  db.close();
  return out;
}

/** A window's point: the share and its effective base, summed over its months. */
function point(months: Months, brand: string, kind: "funnel" | "statement", key: string, start: number, end: number) {
  let w = 0, w2 = 0, x = 0;
  for (let m = start; m <= end; m++) {
    const a = months.get(`${m}|${brand}|${kind}`)!;
    w += a.w; w2 += a.w2; x += a.x[key] ?? 0;
  }
  return { p: w > 0 ? x / w : 0, nEff: kishNeff(w, w2) };
}

/** Comparisons the dashboard shows by default reach back from its 12 months; within the earlier year, only if moved there. */
type Where = "reach" | "within";
interface Tally { tests: number; significant: number }
interface Score {
  seed: number;
  funnel: Record<Where, Tally>;
  statements: Record<Where, Tally>;
  maxZ: number;
  maxZAt: string;
  maxZAll: number;
  maxZAllAt: string;
  sixMonth: number;
  worstBrand: string;
  ok: boolean;
  score: number;
}

function score(seed: number, months: Months): Score {
  const tally = (): Record<Where, Tally> => ({ reach: { tests: 0, significant: 0 }, within: { tests: 0, significant: 0 } });
  const funnel = tally();
  const statements = tally();
  const compare = (kind: "funnel" | "statement", b: BrandId, key: string, k: number, endA: number, endB: number, where: Where) => {
    const story = kind === "funnel" ? storyFrom(b, METRICS.find((m) => COL[m] === key)!) : storyFrom(b, "statement", key);
    if (Math.max(endA, endB) >= story) return; // a planted story is in it
    if (kind === "funnel" && SEASONAL_METRICS.has(METRICS.find((m) => COL[m] === key)!) && season(endA - k + 1, endA) !== season(endB - k + 1, endB)) return;
    const a = point(months, b, kind, key, endA - k + 1, endA);
    const c = point(months, b, kind, key, endB - k + 1, endB);
    const t = (kind === "funnel" ? funnel : statements)[where];
    t.tests++;
    if (twoProportionTest(a.p, a.nEff, c.p, c.nEff).significant) t.significant++;
  };
  const pairs: [number, number, number, Where][] = []; // [months, earlier end, later end, where]
  for (const k of [3, 6]) {
    for (let e = LATEST_YEAR_START; e <= LATEST_WAVE && e - 2 * k + 1 < LATEST_YEAR_START; e++) pairs.push([k, e - k, e, "reach"]); // reaching back
    for (let e = LATEST_YEAR_START; e <= LATEST_WAVE; e++) if (e - 12 - k + 1 >= 0) pairs.push([k, e - 12, e, "reach"]); // a year earlier
    for (let e = 2 * k - 1; e < LATEST_YEAR_START; e++) pairs.push([k, e - k, e, "within"]); // within the earlier year
  }
  pairs.push([12, LATEST_YEAR_START - 1, LATEST_WAVE, "reach"]); // the last 12 months against the 12 before
  for (const b of BRANDS.map((x) => x.id as BrandId)) {
    for (const [k, a, c, where] of pairs) {
      for (const m of METRICS) compare("funnel", b, COL[m], k, a, c, where);
      for (const st of STATEMENTS) compare("statement", b, st, k, a, c, where);
    }
  }
  // Month on month, Dec 2024 → Dec 2025, for your brand and the two competitors in the stories. The limit is on
  // pure noise: a usage, investigation or preference step into or out of a peak buying month is partly the
  // planted season, so it's reported (maxZAll) but not held to the limit.
  let maxZ = 0, maxZAt = "", maxZAll = 0, maxZAllAt = "";
  for (const b of ["tesla", "byd", "honda"] as BrandId[]) {
    for (let m = 1; m <= LATEST_YEAR_START; m++) {
      for (const metric of METRICS) {
        const a = point(months, b, "funnel", COL[metric], m - 1, m - 1);
        const c = point(months, b, "funnel", COL[metric], m, m);
        const z = Math.abs(twoProportionTest(a.p, a.nEff, c.p, c.nEff).z);
        const at = `${b} ${metric} ${WAVES[m - 1].slice(0, 7)}→${WAVES[m].slice(0, 7)}`;
        if (z > maxZAll) [maxZAll, maxZAllAt] = [z, at];
        if (SEASONAL_METRICS.has(metric) && season(m - 1, m - 1) !== season(m, m)) continue;
        if (z > maxZ) [maxZ, maxZAt] = [z, at];
      }
    }
  }
  // The 6-month Timeline's first points (Dec 2025 – May 2026) against the 6 months before each, every brand and
  // metric as the chart shows them (stories and seasonality included): how many look real, and the most for one brand whose awareness has no 2026 story (BYD and Jaecoo grow on purpose).
  let sixMonth = 0;
  const perBrand = new Map<string, number>();
  for (const b of BRANDS.map((x) => x.id as BrandId)) {
    for (let e = LATEST_YEAR_START; e <= LATEST_YEAR_START + 5; e++) {
      for (const metric of METRICS) {
        const a = point(months, b, "funnel", COL[metric], e - 11, e - 6);
        const c = point(months, b, "funnel", COL[metric], e - 5, e);
        if (twoProportionTest(a.p, a.nEff, c.p, c.nEff).significant) {
          sixMonth++;
          if (b !== "byd" && b !== "jaecoo") perBrand.set(b, (perBrand.get(b) ?? 0) + 1);
        }
      }
    }
  }
  const worstBrand = [...perBrand].sort((x, y) => y[1] - x[1])[0] ?? ["", 0];
  // What the dashboard shows counts most, then perceptions reaching back, then the earlier year on its own.
  const s = 3 * funnel.reach.significant + statements.reach.significant + 0.5 * (funnel.within.significant + statements.within.significant) + 4 * Math.max(0, maxZ - 2);
  // Limits from review: the 6-month chart's first points near chance (330 tests, 5% is 16), no brand with a run of
  // "real" changes there, and no month-on-month jump beyond |z| = 3 (p ≈ 0.003) for Tesla, BYD or Honda.
  const ok = sixMonth <= 20 && worstBrand[1] <= 3 && maxZ < 3;
  return { seed, funnel, statements, maxZ, maxZAt, maxZAll, maxZAllAt, sixMonth, worstBrand: `${worstBrand[0]} ${worstBrand[1]}`, ok, score: s };
}

const latest = generate(latestYear, LATEST_YEAR_SEED, 0);
const results: Score[] = [];
const t = performance.now();
for (let i = 0; i < CANDIDATES; i++) {
  const seed = FIRST_CANDIDATE + 3 * i; // +1 and +2 are its other two streams
  try {
    assertStreamsApart([0, 1, 2].flatMap((j) => [LATEST_YEAR_SEED + j, seed + j]), 2_000_000);
  } catch {
    continue;
  }
  const months = new Map([...latest, ...generate(earlierYear, seed, 100_000)]);
  results.push(score(seed, months));
  if ((i + 1) % 50 === 0) console.error(`${i + 1} candidates, ${Math.round((performance.now() - t) / 1000)} s`);
}
results.sort((a, b) => Number(b.ok) - Number(a.ok) || a.score - b.score);
const rate = (x: Tally) => `${x.significant}/${x.tests} (${((100 * x.significant) / x.tests).toFixed(1)}%)`;
const fmt = (r: Score) =>
  `${r.seed}${r.ok ? "" : " (outside the limits)"}  reaching back: funnel ${rate(r.funnel.reach)}, statements ${rate(r.statements.reach)}; ` +
  `within the earlier year: funnel ${rate(r.funnel.within)}, statements ${rate(r.statements.within)}; ` +
  `6-month chart, first points: ${r.sixMonth}/330 (most for one brand without a story: ${r.worstBrand}); ` +
  `max month-on-month z ${r.maxZ.toFixed(2)} (${r.maxZAt}; with seasonal steps ${r.maxZAll.toFixed(2)}, ${r.maxZAllAt}); score ${r.score.toFixed(1)}`;
console.log(`${results.filter((r) => r.ok).length} of ${results.length} candidates within the limits. Best:`);
results.slice(0, 6).forEach((r) => console.log("  " + fmt(r)));
const current = results.find((r) => r.seed === EARLIER_YEAR_SEED);
if (current) console.log(`EARLIER_YEAR_SEED now (rank ${results.indexOf(current) + 1} of ${results.length}):\n  ` + fmt(current));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
console.log(
  `Median over ${results.length}: funnel reaching back ${median(results.map((r) => r.funnel.reach.significant))} significant, ` +
    `6-month chart ${median(results.map((r) => r.sixMonth))}/330, max z ${median(results.map((r) => r.maxZ)).toFixed(2)}`,
);
