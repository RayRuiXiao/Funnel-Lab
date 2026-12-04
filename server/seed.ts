// Generates a deterministic, respondent-level SYNTHETIC survey for
// "Dermocosmetic skincare · New Zealand", with La Roche-Posay as the account brand.
//
// Hidden story for the diagnostic engine to find (it is never told):
//   • Dec–Feb: summer. USAGE rises for every brand (sun care season).  ← decoy
//   • Apr: La Roche-Posay awareness campaign lifts awareness.         ← decoy
//   • Jun: Cetaphil packaging refresh. No real effect.               ← decoy
//   • Aug: La Roche-Posay RRP increase (fictional). AI assistants start
//     calling it "premium-priced" a month before the survey moves.
//   • Sep–Nov: belief that LRP "Is good value for money" falls, mostly among
//     under-35s and women. Value belief drives consideration at respondent
//     level, so LRP consideration falls ~6 pts.
//   • Sep: CeraVe pharmacy value-bundle promotion (fictional) gains
//     consideration in the same segments.
// All events are fictional and deliberately harmless (pricing, promotions).

import { rmSync } from "node:fs";
import {
  BRANDS, CATEGORY_PROFILE, DIMENSIONS, DIMENSION_COLUMN, DIMENSION_NAMES, STATEMENTS, WAVES,
  type BrandId, type Dimension, type Statement,
} from "../lib/domain.ts";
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
  Gender: [0.7, 0.3],
  Age: [0.2, 0.25, 0.18, 0.14, 0.12, 0.11],
  Region: [0.4, 0.12, 0.11, 0.08, 0.07, 0.05, 0.17],
  "Household income": [0.27, 0.34, 0.22, 0.17],
};

interface Resp { wave: number; gender: string; age: string; region: string; income: string; weight: number }
const isYoung = (r: Resp) => r.age === "18 to 24 years" || r.age === "25 to 34 years";
const ramp = (w: number, start: number, steps: number[]) => (w < start ? 0 : steps[Math.min(w - start, steps.length - 1)]);
const summer = (w: number) => (w <= 2 ? 0.35 : w === 11 ? 0.15 : 0); // Dec–Feb (+ late Nov)

// ---------- brand model ----------
const AWARE: Record<BrandId, number> = {
  "la-roche-posay": 0.74, cerave: 0.72, cetaphil: 0.64, avene: 0.42, bioderma: 0.5, aveeno: 0.56, neutrogena: 0.84,
};
const CONSIDER_GIVEN_AWARE: Record<BrandId, number> = {
  "la-roche-posay": 0.5, cerave: 0.47, cetaphil: 0.36, avene: 0.34, bioderma: 0.36, aveeno: 0.32, neutrogena: 0.33,
};
/** Of people who consider but don't use: the share who still investigate (reviews, ingredients, a pharmacist). */
const INVESTIGATE_NONUSER: Record<BrandId, number> = {
  "la-roche-posay": 0.62, cerave: 0.58, cetaphil: 0.48, avene: 0.55, bioderma: 0.52, aveeno: 0.44, neutrogena: 0.46,
};
const USE_GIVEN_CONSIDER: Record<BrandId, number> = {
  "la-roche-posay": 0.46, cerave: 0.52, cetaphil: 0.44, avene: 0.36, bioderma: 0.4, aveeno: 0.38, neutrogena: 0.45,
};
const S = (d: number, g: number, r: number, v: number, t: number, m: number) =>
  ({ "Is recommended by dermatologists": d, "Is gentle on sensitive skin": g, "Gets visible results": r, "Is good value for money": v, "Is a brand I trust": t, "Is for people like me": m }) as Record<Statement, number>;
const STATEMENT_BASE: Record<BrandId, Record<Statement, number>> = {
  "la-roche-posay": S(0.52, 0.46, 0.42, 0.42, 0.48, 0.34),
  cerave: S(0.44, 0.42, 0.36, 0.5, 0.42, 0.36),
  cetaphil: S(0.34, 0.44, 0.24, 0.42, 0.38, 0.26),
  avene: S(0.38, 0.46, 0.3, 0.26, 0.34, 0.22),
  bioderma: S(0.36, 0.4, 0.3, 0.3, 0.32, 0.24),
  aveeno: S(0.26, 0.4, 0.26, 0.38, 0.36, 0.25),
  neutrogena: S(0.22, 0.28, 0.3, 0.44, 0.36, 0.3),
};

function awarenessShift(b: BrandId, r: Resp): number {
  let s = 0;
  if ((b === "cerave" || b === "la-roche-posay" || b === "bioderma") && isYoung(r)) s += 0.35;
  if (r.age === "65+ years" && b !== "neutrogena" && b !== "aveeno") s -= 0.35;
  if (r.region === "Auckland" || r.region === "Wellington") s += 0.2;
  if (r.gender === "Male") s -= 0.3;
  if (b === "la-roche-posay") s += ramp(r.wave, 4, [0.15, 0.22, 0.24, 0.24]); // Apr campaign
  return s;
}

function statementShift(b: BrandId, st: Statement, r: Resp): number {
  let s = 0;
  if (b === "la-roche-posay" && st === "Is good value for money") {
    const drop = ramp(r.wave, 9, [0.45, 0.75, 0.95]);
    s -= isYoung(r) ? drop * 1.25 : drop * 0.25;
    if (r.gender === "Female") s -= drop * 0.3;
  }
  if (b === "cerave" && st === "Is good value for money") s += ramp(r.wave, 9, [0.35, 0.55, 0.6]) * (isYoung(r) ? 1 : 0.4);
  return s;
}

function considerShift(b: BrandId, r: Resp, beliefs: Set<Statement>): number {
  let s = -0.8; // re-centre after belief effects
  if (beliefs.has("Is good value for money")) s += 1.2; // value perception drives consideration here
  if (beliefs.has("Gets visible results")) s += 0.6;
  if (beliefs.has("Is recommended by dermatologists")) s += 0.4;
  if (b === "la-roche-posay") s -= ramp(r.wave, 9, [0.2, 0.35, 0.45]) * (isYoung(r) ? 1 : 0.1);
  if (b === "cerave") s += ramp(r.wave, 9, [0.25, 0.45, 0.5]) * (isYoung(r) ? (r.region === "Auckland" ? 1.3 : 1) : 0.3);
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
  "la-roche-posay": ["dermatologist-recommended", "sensitive skin", "Anthelios sunscreen", "Effaclar for acne", "thermal water"],
  cerave: ["ceramides", "affordable", "fragrance-free", "barrier repair", "dermatologist-developed"],
  cetaphil: ["gentle cleanser", "no-frills", "dry skin", "affordable", "pharmacy staple"],
  avene: ["thermal spring water", "redness relief", "sensitive skin", "French pharmacy", "soothing"],
  bioderma: ["micellar water", "makeup remover", "gentle", "French pharmacy", "barrier-friendly"],
  aveeno: ["oat-based", "eczema-prone skin", "itch relief", "body lotion", "gentle"],
  neutrogena: ["hydro boost", "sunscreen", "everyday", "widely available", "affordable"],
};

function aiRow(w: number, b: BrandId, model: string) {
  let mention = { "la-roche-posay": 0.78, cerave: 0.8, cetaphil: 0.55, avene: 0.42, bioderma: 0.5, aveeno: 0.45, neutrogena: 0.6 }[b];
  let sentiment = { "la-roche-posay": 0.58, cerave: 0.55, cetaphil: 0.4, avene: 0.45, bioderma: 0.44, aveeno: 0.4, neutrogena: 0.32 }[b];
  let assoc = [...ASSOCIATIONS[b]];
  let answer: string | null = null;
  if (b === "la-roche-posay" && w >= 8) {
    const k = Math.min(w - 7, 3) / 3;
    sentiment -= 0.3 * k;
    assoc = ["premium-priced", ...assoc.slice(0, 3), "pricier than CeraVe"];
    answer =
      "La Roche-Posay is a well-regarded dermatologist-recommended brand, though it sits at the premium end — budget-conscious shoppers often pick CeraVe for similar basics.";
  }
  if (b === "cerave" && w >= 9) {
    mention += 0.08;
    sentiment += 0.1;
    assoc = ["best value", "ceramides", "value bundle", "fragrance-free", "dermatologist-developed"];
    answer = "CeraVe is frequently recommended as the best-value option for barrier-repair basics.";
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
        const aware = bern(sigmoid(logit(AWARE[b]) + awarenessShift(b, r)));
        const beliefs = new Set<Statement>();
        if (aware) {
          for (const st of STATEMENTS) {
            if (bern(sigmoid(logit(STATEMENT_BASE[b][st]) + statementShift(b, st, r)))) {
              beliefs.add(st);
              insStmt.run(id, b, st);
            }
          }
        }
        const consider = aware ? bern(sigmoid(logit(CONSIDER_GIVEN_AWARE[b]) + considerShift(b, r, beliefs))) : 0;
        const usage = consider ? bern(sigmoid(logit(USE_GIVEN_CONSIDER[b]) + summer(r.wave))) : 0;
        // Nested funnel: everyone who uses investigated first; some considerers investigate and stop there.
        const investigate = usage ? 1 : consider && randInvestigate() < INVESTIGATE_NONUSER[b] ? 1 : 0;
        answers.set(b, { aware, consider, investigate, usage });
      }
      // Preference is single-select: one brand among those used (or considered).
      const used = [...answers].filter(([, a]) => a.usage).map(([b]) => b);
      const pool = used.length ? used : [...answers].filter(([, a]) => a.consider).map(([b]) => b);
      const preferred = pool.length && rand() < 0.85 ? pool[Math.floor(rand() * pool.length)] : null;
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

  const insEvt = db.prepare("INSERT INTO events (wave, brand_id, kind, label, retailer, detail, dates) VALUES (?,?,?,?,?,?,?)");
  insEvt.run(0, "la-roche-posay", "seasonality", "Summer: sun care season lifts category usage (Dec–Feb)", null,
    "Sun care sales peak every summer, which lifts usage across the whole category.", "Dec 2025 – Feb 2026");
  insEvt.run(4, "la-roche-posay", "campaign", "La Roche-Posay Anthelios UV awareness campaign (TV + social)", "TV and social",
    "Six-week push for daily SPF with the Anthelios range: TV spots, Instagram and creator videos.", "Apr – May 2026");
  insEvt.run(6, "cetaphil", "product", "Cetaphil packaging refresh", "All stockists",
    "New pack design across the cleanser and moisturiser range. Formulas unchanged.", "Jun 2026");
  insEvt.run(8, "la-roche-posay", "pricing", "La Roche-Posay RRP increase across core range (fictional)", "All pharmacies",
    "Recommended prices up about 8% on Effaclar, Cicaplast and Anthelios.", "From Aug 2026");
  insEvt.run(9, "cerave", "promotion", "CeraVe pharmacy value-bundle promotion, Auckland-led (fictional)", "Pharmacies, Auckland first",
    "Cleanser and moisturiser bundle at a discount, in Auckland pharmacies first and then nationwide.", "Sep 2026");

  db.exec("COMMIT");
  console.log(`Seeded ${id.toLocaleString()} synthetic respondents across ${WAVES.length} waves → ${DB_PATH}`);
}

main();
