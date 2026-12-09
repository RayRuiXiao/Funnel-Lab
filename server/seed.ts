// Generates a deterministic, respondent-level SYNTHETIC survey for "New cars · New Zealand", with Tesla as
// the account brand, against traditional brands (Toyota, Honda, Kia, Mercedes-Benz, BMW, Audi,
// Porsche) and newer Chinese-owned brands (BYD, MG, Jaecoo).
//
// The survey numbers are synthetic. The events on the timeline are REAL, sourced campaigns from
// Dec 2025 – Nov 2026 (server/campaign-calendar.ts), so the planted story is built to sit on them.
//
// The survey runs 24 months, Dec 2024 – Nov 2026, in two parts:
//   • Dec 2025 – Nov 2026, the dashboard's year, holds every story below. It was seeded first and its
//     random streams are untouched, so its respondents, answers and weights never change.
//   • Dec 2024 – Nov 2025, the year before, gives the rolling averages and year-on-year comparisons
//     their history. It comes from its own streams: the same panel, brand positions and seasonality,
//     and none of the stories (no price war, no giveaway, no shift in what AI assistants say), so it
//     runs calmly into Dec 2025.
//
// Hidden story for the diagnostic engine to find (it is never told):
//   • Dec–Jan and Mar: end-of-year deals and the March financial year-end lift USAGE, every year. ← decoy
//   • Through 2026: launches and campaigns from brands whose numbers don't move.         ← decoys
//   • Aug 2026: AI assistants start describing Tesla as "premium-priced" and "pricier than BYD"
//     a month before the survey moves, as cheaper EVs and big EV discounts land.
//   • Sep–Nov 2026: belief that Tesla "Is good value for money" falls, mostly among middle-income
//     buyers ($50k–$150k), most of all in Auckland. Value belief drives consideration at respondent level, so Tesla
//     consideration falls ~5 pts.
//   • Sep–Nov 2026: BYD gains value belief and consideration in the same segments (the EV price war).
//
// A second, smaller story for demoing "Find campaigns" (deliberately NOT in the campaign calendar):
//   • 21 May – 31 Jul 2026: Honda's "Your Test Drive Could Win a Prelude" giveaway (real; test-drive any
//     new Honda to enter). Among under-35s, Honda INVESTIGATION (showroom visits, test drives) jumps
//     and consideration lifts a little, then fades in August. Find campaigns → Honda should find the
//     giveaway, and keeping it puts its marker right on the jump.
//
// Story timing is keyed by month ("2026-09"), not by wave index, so adding months never moves a story.

import { realpathSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  BRANDS, CATEGORY_PROFILE, DIMENSIONS, DIMENSION_COLUMN, DIMENSION_NAMES, LATEST_YEAR_START, STATEMENTS, WAVES,
  type BrandId, type Dimension, type Statement,
} from "../lib/domain.ts";
import { CAMPAIGNS } from "./campaign-calendar.ts";
import { DB_PATH, getDb } from "./db.ts";

// ---------- deterministic RNG ----------
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** One survey year's random streams. */
export interface Streams {
  /** Sample sizes, demographics, then the AI-perception noise. */
  rand: () => number;
  /** Investigation is drawn from its own stream so adding the stage left every other seeded number unchanged. */
  investigate: () => number;
  /**
   * Every respondent × brand gets a fixed set of draws (common random numbers): changing the story moves
   * only the answers it's meant to, instead of reshuffling everyone's noise.
   */
  answer: () => number;
}
export const streams = (seed: number): Streams => ({ rand: mulberry32(seed), investigate: mulberry32(seed + 1), answer: mulberry32(seed + 2) });
// Dec 2025 – Nov 2026 keeps the seeds it has always had (20261202–04), so its numbers stay exactly as
// they were. Dec 2024 – Nov 2025 has its own streams, checked below to never meet those. Its seed was
// picked by scripts/seed-search.ts from 400 candidates: the one whose noise makes the fewest chance
// "real" changes where nothing was planted (6- and 12-month averages and same period last year reaching
// into it, and within it), with no month-on-month jump beyond |z| = 3 for Tesla, BYD or Honda.
export const LATEST_YEAR_SEED = 20261202;
export const EARLIER_YEAR_SEED = 20252300;

/**
 * Each mulberry32 draw adds 0x6d2b79f5 to its state, so two streams are the same sequence shifted by
 * k draws, where seedB − seedA ≡ k × 0x6d2b79f5 (mod 2³²). Throws if any two of the six streams come
 * within `draws` of each other, i.e. if one year could ever reuse the other's random numbers.
 */
export function assertStreamsApart(seeds: number[], draws: number) {
  const M = 2n ** 32n;
  const C = 0x6d2b79f5n;
  let inv = C; // C's inverse mod 2³² by Newton's iteration (C is odd)
  for (let i = 0; i < 5; i++) inv = (inv * (2n - C * inv)) % M;
  for (const a of seeds)
    for (const b of seeds) {
      if (a >= b) continue;
      const k = ((((BigInt(b - a) * inv) % M) + M) % M);
      if ((k < M - k ? k : M - k) < BigInt(draws)) throw new Error(`Random streams ${a} and ${b} overlap within ${draws} draws`);
    }
}

const pick = (rand: () => number, values: readonly string[], probs: number[]) => {
  let r = rand();
  for (let i = 0; i < values.length; i++) {
    r -= probs[i];
    if (r <= 0) return values[i];
  }
  return values[values.length - 1];
};
const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const noise = (rand: () => number) => (rand() + rand() + rand() - 1.5) / 1.5;

// ---------- months ----------
/** Months from `start` to `month` ("2026-09" is 2 months from "2026-07"; earlier months are negative). */
const monthsSince = (month: string, start: string) =>
  (Number(month.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(month.slice(5, 7)) - Number(start.slice(5, 7));
/** A story's effect by month: 0 before `start`, then each step in turn, holding the last. */
const ramp = (month: string, start: string, steps: number[]) => {
  const k = monthsSince(month, start);
  return k < 0 ? 0 : steps[Math.min(k, steps.length - 1)];
};

// Online panels skew young and urban; raking corrects it to the category profile.
const PANEL_SKEW: Record<Dimension, number[]> = {
  Gender: [0.45, 0.55],
  Age: [0.13, 0.22, 0.21, 0.17, 0.15, 0.12],
  Region: [0.4, 0.12, 0.12, 0.08, 0.07, 0.05, 0.16],
  "Household income": [0.22, 0.34, 0.25, 0.19],
};

/** `month`: the wave's month, "2026-09", which story timing is keyed by. */
interface Resp { wave: number; month: string; gender: string; age: string; region: string; income: string; weight: number }
const isYoung = (r: Resp) => r.age === "18 to 24 years" || r.age === "25 to 34 years";
/**
 * How hard the EV price war hits a respondent: middle-income buyers ($50k–$150k), choosing between a
 * $55k Model 3 and a $40k BYD, most; the highest and lowest incomes much less; strongest in Auckland.
 */
const warExposure = (r: Resp) =>
  ({ "Less than $50,000": 0.2, "$50,000 - $99,999": 1, "$100,000 - $149,999": 1, "$150,000 and above": 0.2 })[r.income]! *
  (r.region === "Auckland" ? 1.8 : 1);
const isMetro = (r: Resp) => r.region === "Auckland" || r.region === "Wellington";
/** Car buying peaks with end-of-year deals (Dec–Jan) and the March financial year-end, every year. */
const SEASONAL: Record<string, number> = { "12": 0.3, "01": 0.2, "03": 0.3 };
const seasonal = (month: string) => SEASONAL[month.slice(5, 7)] ?? 0;
/** Honda's Prelude test-drive giveaway (21 May – 31 Jul 2026): how much it pulls an under-35 in, by month. */
const PRELUDE: Record<string, number> = { "2026-05": 0.5, "2026-06": 1, "2026-07": 1, "2026-08": 0.3 };
const preludeGiveaway = (b: BrandId, r: Resp) => (b === "honda" && isYoung(r) ? PRELUDE[r.month] ?? 0 : 0);
/** The EV price war, Sep–Nov 2026. */
const WAR_START = "2026-09";

// ---------- brand model ----------
const PREMIUM = new Set<BrandId>(["tesla", "mercedes-benz", "bmw", "audi", "porsche"]);
const NEW_ENTRANT = new Set<BrandId>(["tesla", "byd", "mg", "jaecoo"]);
// Calibrated to each brand's NZ position (registrations and share, 2025–26): Toyota dominant (~23% of
// passenger cars), Kia ~9%, Honda ~4%, BYD the No. 1 plug-in brand in 2026, MG a long-established value
// brand, Jaecoo newer and growing, the luxury brands ~1.5–2% each, Porsche tiny but famous.
const AWARE: Record<BrandId, number> = {
  tesla: 0.88, toyota: 0.96, honda: 0.9, kia: 0.86, "mercedes-benz": 0.9, bmw: 0.9, audi: 0.84, porsche: 0.8, byd: 0.66, mg: 0.82, jaecoo: 0.22,
};
const CONSIDER_GIVEN_AWARE: Record<BrandId, number> = {
  tesla: 0.26, toyota: 0.52, honda: 0.24, kia: 0.38, "mercedes-benz": 0.17, bmw: 0.17, audi: 0.14, porsche: 0.06, byd: 0.28, mg: 0.3, jaecoo: 0.24,
};
/** Of people who consider but don't own: the share who still investigate (showroom visit, test drive, reviews). */
const INVESTIGATE_NONUSER: Record<BrandId, number> = {
  tesla: 0.6, toyota: 0.5, honda: 0.48, kia: 0.5, "mercedes-benz": 0.45, bmw: 0.45, audi: 0.44, porsche: 0.4, byd: 0.55, mg: 0.5, jaecoo: 0.45,
};
const USE_GIVEN_CONSIDER: Record<BrandId, number> = {
  tesla: 0.18, toyota: 0.55, honda: 0.4, kia: 0.36, "mercedes-benz": 0.32, bmw: 0.32, audi: 0.28, porsche: 0.15, byd: 0.22, mg: 0.32, jaecoo: 0.14,
};
const S = (value: number, reliable: number, innovative: number, premium: number, service: number, trust: number, me: number) =>
  ({
    "Is good value for money": value, "Is reliable": reliable, "Is innovative": innovative, "Is a premium brand": premium,
    "Has good after-sales service": service, "Is a brand I trust": trust, "Is for people like me": me,
  }) as Record<Statement, number>;
const STATEMENT_BASE: Record<BrandId, Record<Statement, number>> = {
  tesla: S(0.3, 0.4, 0.72, 0.62, 0.22, 0.38, 0.26),
  toyota: S(0.46, 0.66, 0.3, 0.3, 0.56, 0.62, 0.42),
  honda: S(0.44, 0.58, 0.28, 0.26, 0.46, 0.52, 0.36),
  kia: S(0.5, 0.46, 0.44, 0.28, 0.42, 0.42, 0.4),
  "mercedes-benz": S(0.2, 0.54, 0.46, 0.76, 0.42, 0.52, 0.18),
  bmw: S(0.2, 0.5, 0.5, 0.72, 0.38, 0.48, 0.2),
  audi: S(0.2, 0.46, 0.42, 0.66, 0.36, 0.42, 0.16),
  porsche: S(0.12, 0.44, 0.48, 0.8, 0.3, 0.4, 0.1),
  byd: S(0.46, 0.32, 0.56, 0.24, 0.24, 0.28, 0.3),
  mg: S(0.46, 0.36, 0.5, 0.24, 0.32, 0.32, 0.34),
  jaecoo: S(0.36, 0.24, 0.4, 0.22, 0.18, 0.2, 0.22),
};

function awarenessShift(b: BrandId, r: Resp): number {
  let s = 0;
  if (NEW_ENTRANT.has(b) && isYoung(r)) s += 0.35;
  if (NEW_ENTRANT.has(b) && (r.age === "55 to 64 years" || r.age === "65+ years")) s -= 0.25;
  if (isMetro(r)) s += 0.2;
  if ((b === "tesla" || b === "byd") && isMetro(r)) s += 0.25;
  if (PREMIUM.has(b) && r.income === "$150,000 and above") s += 0.4;
  if (r.gender === "Female") s -= 0.15;
  if (b === "jaecoo") s += ramp(r.month, "2026-02", [0.3, 0.5, 0.65, 0.75, 0.8]); // J5 EV priced Feb 2026, in dealers Mar, top EV in Apr
  if (b === "byd") s += ramp(r.month, "2026-01", [0.1, 0.15, 0.2, 0.25, 0.3, 0.35]); // record registrations through 2026
  return s;
}

function statementShift(b: BrandId, st: Statement, r: Resp): number {
  let s = 0;
  if (st === "Is good value for money") {
    const war = ramp(r.month, WAR_START, [0.45, 0.75, 0.95]);
    if (b === "tesla") s -= 0.9 * war * warExposure(r);
    if (b === "byd") s += ramp(r.month, WAR_START, [0.45, 0.7, 0.8]) * warExposure(r) * 0.6;
  }
  return s;
}

function considerShift(b: BrandId, r: Resp, beliefs: Set<Statement>): number {
  let s = -0.8; // re-centre after belief effects
  if (beliefs.has("Is good value for money")) s += 1.2; // value perception drives consideration here
  if (beliefs.has("Is reliable")) s += 0.6;
  if (beliefs.has("Is a brand I trust")) s += 0.4;
  if (PREMIUM.has(b)) {
    s += r.income === "$150,000 and above" ? 0.9 : r.income === "$100,000 - $149,999" ? 0.4 : r.income === "$50,000 - $99,999" ? -0.2 : -1;
  }
  if (b === "tesla") s -= ramp(r.month, WAR_START, [0.2, 0.3, 0.4]) * warExposure(r);
  if (b === "byd") s += ramp(r.month, WAR_START, [0.35, 0.6, 0.7]) * warExposure(r) * 0.6;
  s += 0.2 * preludeGiveaway(b, r); // a chance to win a Prelude puts Honda on a few more young buyers' lists
  return s;
}

// ---------- raking (iterative proportional fitting) to the category profile ----------
function rake(rs: Resp[]) {
  rs.forEach((r) => (r.weight = 1));
  for (let iter = 0; iter < 25; iter++) {
    for (const d of DIMENSION_NAMES) {
      const col = DIMENSION_COLUMN[d] as keyof Resp;
      const values = DIMENSIONS[d] as readonly string[];
      const totals = values.map(() => 0);
      rs.forEach((r) => (totals[values.indexOf(r[col] as string)] += r.weight));
      const sum = totals.reduce((a, b) => a + b, 0);
      const factor = values.map((_, i) => (totals[i] > 0 ? (CATEGORY_PROFILE[d][i] * sum) / totals[i] : 1));
      rs.forEach((r) => (r.weight *= factor[values.indexOf(r[col] as string)]));
    }
  }
  rs.forEach((r) => (r.weight = Math.min(Math.max(r.weight, 0.3), 3.5))); // trim extremes
  const mean = rs.reduce((a, r) => a + r.weight, 0) / rs.length;
  rs.forEach((r) => (r.weight /= mean));
}

// ---------- AI perception (alternative data: what LLM assistants say) ----------
const AI_MODELS = ["claude", "chatgpt", "gemini"];
const ASSOCIATIONS: Record<BrandId, string[]> = {
  tesla: ["electric", "Autopilot", "Model Y", "imported", "Supercharger network"],
  toyota: ["reliable", "resale value", "Innova", "hybrid", "Fortuner"],
  honda: ["City sedan", "refined petrol engines", "Elevate", "reliable", "Amaze"],
  kia: ["Seltos", "feature-rich", "Sonet", "Carens", "value for features"],
  "mercedes-benz": ["luxury", "best-selling luxury brand", "S-Class", "EQ electric range", "comfort"],
  bmw: ["driving pleasure", "luxury", "locally assembled", "X1", "iX electric"],
  audi: ["luxury", "quattro", "Q range", "e-tron", "understated"],
  porsche: ["sports cars", "Cayenne", "Taycan", "performance", "aspirational"],
  byd: ["electric", "Blade battery", "Atto 3", "Seal", "Chinese EV maker"],
  mg: ["Windsor EV", "connected features", "Hector", "battery rental", "JSW partnership"],
  jaecoo: ["Chery's brand", "J7 SUV", "plug-in hybrid", "value SUV", "Omoda & Jaecoo"],
};
const MENTION: Record<BrandId, number> = {
  tesla: 0.85, toyota: 0.8, honda: 0.55, kia: 0.66, "mercedes-benz": 0.65, bmw: 0.66, audi: 0.55, porsche: 0.5, byd: 0.7, mg: 0.62, jaecoo: 0.3,
};
const SENTIMENT: Record<BrandId, number> = {
  tesla: 0.5, toyota: 0.6, honda: 0.48, kia: 0.5, "mercedes-benz": 0.55, bmw: 0.52, audi: 0.42, porsche: 0.58, byd: 0.4, mg: 0.38, jaecoo: 0.2,
};

/** What one AI assistant says about a brand in a month. Before Aug 2026 every brand is described as it always was. */
function aiRow(month: string, b: BrandId, model: string, rand: () => number) {
  let mention = MENTION[b];
  let sentiment = SENTIMENT[b];
  let assoc = [...ASSOCIATIONS[b]];
  let answer: string | null = null;
  if (b === "tesla" && month >= "2026-08") {
    const k = Math.min(monthsSince(month, "2026-07") / 2, 1); // AI assistants change their description from August, a month before the survey
    sentiment -= 0.3 * k;
    assoc = ["premium-priced", ...assoc.slice(0, 3), "pricier than BYD"];
    answer =
      "Tesla is the best-known EV brand, but it now sits at the premium end of New Zealand's EV market. Buyers comparing value often look at BYD or MG first.";
  }
  if (b === "byd" && month >= WAR_START) {
    mention += 0.08;
    sentiment += 0.1;
    assoc = ["best-value EV", "Blade battery", "EV price cuts", "Atto 3", "Seal"];
    answer = "BYD is often recommended as the best-value EV in New Zealand, especially with its recent price cuts and offers.";
  }
  const jitter = model === "claude" ? 0 : model === "chatgpt" ? 0.03 : -0.03;
  return {
    mention_rate: Math.min(0.98, Math.max(0.02, mention + jitter + noise(rand) * 0.04)),
    sentiment: Math.max(-1, Math.min(1, sentiment + jitter + noise(rand) * 0.05)),
    associations: JSON.stringify(assoc),
    sample_answer: answer,
  };
}

// ---------- main ----------
export type Insert = ReturnType<DatabaseSync["prepare"]>;

/** One year of respondents and their answers, ids from `id + 1`. Returns the last id used. */
export function seedRespondents(waves: number[], s: Streams, id: number, ins: { resp: Insert; brand: Insert; stmt: Insert }): number {
  for (const w of waves) {
    const n = 600 + Math.floor(s.rand() * 80);
    const rs: Resp[] = Array.from({ length: n }, () => ({
      wave: w,
      month: WAVES[w].slice(0, 7),
      gender: pick(s.rand, DIMENSIONS.Gender, PANEL_SKEW.Gender),
      age: pick(s.rand, DIMENSIONS.Age, PANEL_SKEW.Age),
      region: pick(s.rand, DIMENSIONS.Region, PANEL_SKEW.Region),
      income: pick(s.rand, DIMENSIONS["Household income"], PANEL_SKEW["Household income"]),
      weight: 1,
    }));
    rake(rs);
    for (const r of rs) {
      id++;
      ins.resp.run(id, r.wave, r.gender, r.age, r.region, r.income, r.weight);
      const answers = new Map<BrandId, { aware: number; consider: number; investigate: number; usage: number }>();
      for (const brand of BRANDS) {
        const b = brand.id as BrandId;
        const u = { aware: s.answer(), beliefs: STATEMENTS.map(() => s.answer()), consider: s.answer(), usage: s.answer(), investigate: s.investigate() };
        const aware = u.aware < sigmoid(logit(AWARE[b]) + awarenessShift(b, r)) ? 1 : 0;
        const beliefs = new Set<Statement>();
        if (aware) {
          STATEMENTS.forEach((st, i) => {
            if (u.beliefs[i] < sigmoid(logit(STATEMENT_BASE[b][st]) + statementShift(b, st, r))) {
              beliefs.add(st);
              ins.stmt.run(id, b, st);
            }
          });
        }
        const consider = aware && u.consider < sigmoid(logit(CONSIDER_GIVEN_AWARE[b]) + considerShift(b, r, beliefs)) ? 1 : 0;
        const usage = consider && u.usage < sigmoid(logit(USE_GIVEN_CONSIDER[b]) + seasonal(r.month)) ? 1 : 0;
        // Nested funnel: everyone who uses investigated first; some considerers investigate and stop there.
        // The giveaway's entry route is a test drive, so it lifts investigation most.
        const investigateP = sigmoid(logit(INVESTIGATE_NONUSER[b]) + 2.6 * preludeGiveaway(b, r));
        const investigate = usage ? 1 : consider && u.investigate < investigateP ? 1 : 0;
        answers.set(b, { aware, consider, investigate, usage });
      }
      // Preference is single-select: one brand among those used (or considered).
      const used = [...answers].filter(([, a]) => a.usage).map(([b]) => b);
      const pool = used.length ? used : [...answers].filter(([, a]) => a.consider).map(([b]) => b);
      const [p1, p2] = [s.answer(), s.answer()];
      const preferred = pool.length && p1 < 0.85 ? pool[Math.floor(p2 * pool.length)] : null;
      for (const [b, a] of answers) ins.brand.run(id, b, a.aware, a.consider, a.investigate, a.usage, preferred === b ? 1 : 0);
    }
  }
  return id;
}

/** One year of what AI assistants say, from the year's `rand` stream once its respondents are drawn. */
function seedAiPerception(waves: number[], s: Streams, ins: Insert) {
  for (const w of waves)
    for (const b of BRANDS)
      for (const model of AI_MODELS) {
        const row = aiRow(WAVES[w].slice(0, 7), b.id, model, s.rand);
        ins.run(w, b.id, model, row.mention_rate, row.sentiment, row.associations, row.sample_answer);
      }
}

function main() {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(DB_PATH + suffix, { force: true });
  const latest = streams(LATEST_YEAR_SEED);
  const earlier = streams(EARLIER_YEAR_SEED);
  // A year draws ~0.9M numbers from its busiest stream (~7,800 respondents × 112 answers); require 2M apart
  // (the six streams are 260M apart).
  assertStreamsApart([0, 1, 2].flatMap((i) => [LATEST_YEAR_SEED + i, EARLIER_YEAR_SEED + i]), 2_000_000);
  const latestYear = WAVES.map((_, w) => w).filter((w) => w >= LATEST_YEAR_START);
  const earlierYear = WAVES.map((_, w) => w).filter((w) => w < LATEST_YEAR_START);

  const db = getDb();
  db.exec("BEGIN");
  const ins = {
    resp: db.prepare("INSERT INTO respondents (id, wave, gender, age, region, income, weight) VALUES (?,?,?,?,?,?,?)"),
    brand: db.prepare("INSERT INTO brand_responses VALUES (?,?,?,?,?,?,?)"),
    stmt: db.prepare("INSERT INTO statement_responses VALUES (?,?,?)"),
  };
  // Dec 2025 – Nov 2026 first, exactly as it was first seeded (ids 1–7,782), then the year before it.
  let id = seedRespondents(latestYear, latest, 0, ins);
  id = seedRespondents(earlierYear, earlier, id, ins);

  const insAi = db.prepare("INSERT INTO ai_perception (wave, brand_id, model, mention_rate, sentiment, associations, sample_answer) VALUES (?,?,?,?,?,?,?)");
  seedAiPerception(latestYear, latest, insAi);
  seedAiPerception(earlierYear, earlier, insAi);

  // Real, sourced campaigns, Dec 2025 – Nov 2026 (see server/campaign-calendar.ts): the market calendar.
  const insEvt = db.prepare("INSERT INTO events (wave, brand_id, kind, label, retailer, detail, dates, url, sources) VALUES (?,?,?,?,?,?,?,?,?)");
  for (const e of CAMPAIGNS) {
    const wave = WAVES.findIndex((d) => d.startsWith(e.month));
    if (wave < 0) continue;
    insEvt.run(wave, e.brand, e.kind, e.label, e.channel, e.detail, e.dates, e.sources[0] ?? null, JSON.stringify(e.sources));
  }

  db.exec("COMMIT");
  console.log(`Seeded ${id.toLocaleString()} synthetic respondents across ${WAVES.length} waves → ${DB_PATH}`);
}

// Seeds when run (npm run seed, npm start, the test setup); scripts/seed-search.ts imports the generator without seeding.
const runAsScript = !!process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
if (runAsScript) main();
