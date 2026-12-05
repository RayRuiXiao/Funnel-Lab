// Generates a deterministic, respondent-level SYNTHETIC survey for "New cars · New Zealand", with Tesla as
// the account brand, against traditional brands (Toyota, Honda, Kia, Mercedes-Benz, BMW, Audi,
// Porsche) and newer Chinese-owned brands (BYD, MG, Jaecoo).
//
// The survey numbers are synthetic. The events on the timeline are REAL, sourced campaigns from the
// past year (server/campaign-calendar.ts), so the planted story is built to sit on them.
//
// Hidden story for the diagnostic engine to find (it is never told):
//   • Dec–Jan and Mar: end-of-year deals and the March financial year-end lift USAGE.    ← decoy
//   • Through the year: launches and campaigns from brands whose numbers don't move.    ← decoys
//   • Aug: AI assistants start describing Tesla as "premium-priced" and "pricier than BYD"
//     a month before the survey moves, as cheaper EVs and big EV discounts land.
//   • Sep–Nov: belief that Tesla "Is good value for money" falls, mostly among middle-income
//     buyers ($50k–$150k), most of all in Auckland. Value belief drives consideration at respondent level, so Tesla
//     consideration falls ~5 pts.
//   • Sep–Nov: BYD gains value belief and consideration in the same segments (the EV price war).
//
// A second, smaller story for demoing "Find campaigns" (deliberately NOT in the campaign calendar):
//   • 21 May – 31 Jul: Honda's "Your Test Drive Could Win a Prelude" giveaway (real; test-drive any
//     new Honda to enter). Among under-35s, Honda INVESTIGATION (showroom visits, test drives) jumps
//     and consideration lifts a little, then fades in August. Find campaigns → Honda should find the
//     giveaway, and keeping it puts its marker right on the jump.

import { rmSync } from "node:fs";
import {
  BRANDS, CATEGORY_PROFILE, DIMENSIONS, DIMENSION_COLUMN, DIMENSION_NAMES, STATEMENTS, WAVES,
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
const rand = mulberry32(20261202);
// Investigation is drawn from its own stream so adding the stage left every other seeded number unchanged.
const randInvestigate = mulberry32(20261203);
// Every respondent × brand gets a fixed set of draws (common random numbers): changing the story moves
// only the answers it's meant to, instead of reshuffling everyone's noise.
const randAnswer = mulberry32(20261204);
const pick = (values: readonly string[], probs: number[]) => {
  let r = rand();
  for (let i = 0; i < values.length; i++) {
    r -= probs[i];
    if (r <= 0) return values[i];
  }
  return values[values.length - 1];
};
const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const bern = (p: number) => (rand() < p ? 1 : 0);
const noise = () => (rand() + rand() + rand() - 1.5) / 1.5;

// Online panels skew young and urban; raking corrects it to the category profile.
const PANEL_SKEW: Record<Dimension, number[]> = {
  Gender: [0.45, 0.55],
  Age: [0.13, 0.22, 0.21, 0.17, 0.15, 0.12],
  Region: [0.4, 0.12, 0.12, 0.08, 0.07, 0.05, 0.16],
  "Household income": [0.22, 0.34, 0.25, 0.19],
};

interface Resp { wave: number; gender: string; age: string; region: string; income: string; weight: number }
const isYoung = (r: Resp) => r.age === "18 to 24 years" || r.age === "25 to 34 years";
/**
 * How hard the EV price war hits a respondent: middle-income buyers ($50k–$150k), choosing between a
 * $55k Model 3 and a $40k BYD, most; the highest and lowest incomes much less; strongest in Auckland.
 */
const warExposure = (r: Resp) =>
  ({ "Less than $50,000": 0.2, "$50,000 - $99,999": 1, "$100,000 - $149,999": 1, "$150,000 and above": 0.2 })[r.income]! *
  (r.region === "Auckland" ? 1.8 : 1);
const isMetro = (r: Resp) => r.region === "Auckland" || r.region === "Wellington";
const ramp = (w: number, start: number, steps: number[]) => (w < start ? 0 : steps[Math.min(w - start, steps.length - 1)]);
/** Car buying peaks with end-of-year deals (Dec–Jan) and the March financial year-end. */
const seasonal = (w: number) => (w === 0 ? 0.3 : w === 1 ? 0.2 : w === 3 ? 0.3 : 0);
/** Honda's Prelude test-drive giveaway (21 May – 31 Jul 2026): how much it pulls an under-35 in, by month. */
const preludeGiveaway = (b: BrandId, r: Resp) => (b === "honda" && isYoung(r) ? ({ 5: 0.5, 6: 1, 7: 1, 8: 0.3 } as Record<number, number>)[r.wave] ?? 0 : 0);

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
  if (b === "jaecoo") s += ramp(r.wave, 2, [0.3, 0.5, 0.65, 0.75, 0.8]); // J5 EV priced Feb, in dealers Mar, top EV in Apr
  if (b === "byd") s += ramp(r.wave, 1, [0.1, 0.15, 0.2, 0.25, 0.3, 0.35]); // record registrations through 2026
  return s;
}

function statementShift(b: BrandId, st: Statement, r: Resp): number {
  let s = 0;
  if (st === "Is good value for money") {
    const war = ramp(r.wave, 9, [0.45, 0.75, 0.95]); // the EV price war, Sep–Nov
    if (b === "tesla") s -= 0.9 * war * warExposure(r);
    if (b === "byd") s += ramp(r.wave, 9, [0.45, 0.7, 0.8]) * warExposure(r) * 0.6;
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
  if (b === "tesla") s -= ramp(r.wave, 9, [0.2, 0.3, 0.4]) * warExposure(r);
  if (b === "byd") s += ramp(r.wave, 9, [0.35, 0.6, 0.7]) * warExposure(r) * 0.6;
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

function aiRow(w: number, b: BrandId, model: string) {
  let mention = MENTION[b];
  let sentiment = SENTIMENT[b];
  let assoc = [...ASSOCIATIONS[b]];
  let answer: string | null = null;
  if (b === "tesla" && w >= 8) {
    const k = Math.min((w - 7) / 2, 1); // AI assistants change their description from August, a month before the survey
    sentiment -= 0.3 * k;
    assoc = ["premium-priced", ...assoc.slice(0, 3), "pricier than BYD"];
    answer =
      "Tesla is the best-known EV brand, but it now sits at the premium end of New Zealand's EV market. Buyers comparing value often look at BYD or MG first.";
  }
  if (b === "byd" && w >= 9) {
    mention += 0.08;
    sentiment += 0.1;
    assoc = ["best-value EV", "Blade battery", "EV price cuts", "Atto 3", "Seal"];
    answer = "BYD is often recommended as the best-value EV in New Zealand, especially with its recent price cuts and offers.";
  }
  const jitter = model === "claude" ? 0 : model === "chatgpt" ? 0.03 : -0.03;
  return {
    mention_rate: Math.min(0.98, Math.max(0.02, mention + jitter + noise() * 0.04)),
    sentiment: Math.max(-1, Math.min(1, sentiment + jitter + noise() * 0.05)),
    associations: JSON.stringify(assoc),
    sample_answer: answer,
  };
}

// ---------- main ----------
function main() {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(DB_PATH + suffix, { force: true });
  const db = getDb();
  db.exec("BEGIN");
  const insResp = db.prepare("INSERT INTO respondents (id, wave, gender, age, region, income, weight) VALUES (?,?,?,?,?,?,?)");
  const insBrand = db.prepare("INSERT INTO brand_responses VALUES (?,?,?,?,?,?,?)");
  const insStmt = db.prepare("INSERT INTO statement_responses VALUES (?,?,?)");

  let id = 0;
  for (let w = 0; w < WAVES.length; w++) {
    const n = 600 + Math.floor(rand() * 80);
    const rs: Resp[] = Array.from({ length: n }, () => ({
      wave: w,
      gender: pick(DIMENSIONS.Gender, PANEL_SKEW.Gender),
      age: pick(DIMENSIONS.Age, PANEL_SKEW.Age),
      region: pick(DIMENSIONS.Region, PANEL_SKEW.Region),
      income: pick(DIMENSIONS["Household income"], PANEL_SKEW["Household income"]),
      weight: 1,
    }));
    rake(rs);
    for (const r of rs) {
      id++;
      insResp.run(id, r.wave, r.gender, r.age, r.region, r.income, r.weight);
      const answers = new Map<BrandId, { aware: number; consider: number; investigate: number; usage: number }>();
      for (const brand of BRANDS) {
        const b = brand.id as BrandId;
        const u = { aware: randAnswer(), beliefs: STATEMENTS.map(() => randAnswer()), consider: randAnswer(), usage: randAnswer(), investigate: randInvestigate() };
        const aware = u.aware < sigmoid(logit(AWARE[b]) + awarenessShift(b, r)) ? 1 : 0;
        const beliefs = new Set<Statement>();
        if (aware) {
          STATEMENTS.forEach((st, i) => {
            if (u.beliefs[i] < sigmoid(logit(STATEMENT_BASE[b][st]) + statementShift(b, st, r))) {
              beliefs.add(st);
              insStmt.run(id, b, st);
            }
          });
        }
        const consider = aware && u.consider < sigmoid(logit(CONSIDER_GIVEN_AWARE[b]) + considerShift(b, r, beliefs)) ? 1 : 0;
        const usage = consider && u.usage < sigmoid(logit(USE_GIVEN_CONSIDER[b]) + seasonal(r.wave)) ? 1 : 0;
        // Nested funnel: everyone who uses investigated first; some considerers investigate and stop there.
        // The giveaway's entry route is a test drive, so it lifts investigation most.
        const investigateP = sigmoid(logit(INVESTIGATE_NONUSER[b]) + 2.6 * preludeGiveaway(b, r));
        const investigate = usage ? 1 : consider && u.investigate < investigateP ? 1 : 0;
        answers.set(b, { aware, consider, investigate, usage });
      }
      // Preference is single-select: one brand among those used (or considered).
      const used = [...answers].filter(([, a]) => a.usage).map(([b]) => b);
      const pool = used.length ? used : [...answers].filter(([, a]) => a.consider).map(([b]) => b);
      const [p1, p2] = [randAnswer(), randAnswer()];
      const preferred = pool.length && p1 < 0.85 ? pool[Math.floor(p2 * pool.length)] : null;
      for (const [b, a] of answers) insBrand.run(id, b, a.aware, a.consider, a.investigate, a.usage, preferred === b ? 1 : 0);
    }
  }

  const insAi = db.prepare("INSERT INTO ai_perception (wave, brand_id, model, mention_rate, sentiment, associations, sample_answer) VALUES (?,?,?,?,?,?,?)");
  for (let w = 0; w < WAVES.length; w++)
    for (const b of BRANDS)
      for (const model of AI_MODELS) {
        const row = aiRow(w, b.id, model);
        insAi.run(w, b.id, model, row.mention_rate, row.sentiment, row.associations, row.sample_answer);
      }

  // Real, sourced campaigns from the past year (see server/campaign-calendar.ts), logged by "the team".
  const insEvt = db.prepare("INSERT INTO events (wave, brand_id, kind, label, retailer, detail, dates, url, sources) VALUES (?,?,?,?,?,?,?,?,?)");
  for (const e of CAMPAIGNS) {
    const wave = WAVES.findIndex((d) => d.startsWith(e.month));
    if (wave < 0) continue;
    insEvt.run(wave, e.brand, e.kind, e.label, e.channel, e.detail, e.dates, e.sources[0] ?? null, JSON.stringify(e.sources));
  }

  db.exec("COMMIT");
  console.log(`Seeded ${id.toLocaleString()} synthetic respondents across ${WAVES.length} waves → ${DB_PATH}`);
}

main();
