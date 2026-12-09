import type { DatabaseSync as DatabaseSyncT } from "node:sqlite";
import { createRequire } from "node:module";
// Loaded via require so Vite/Vitest don't strip the "node:" prefix (a known Vite module-resolution quirk).
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
type DatabaseSync = DatabaseSyncT;
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNT_BRAND, LATEST_WAVE } from "../lib/domain.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
// The two-year survey (24 waves) has its own file: code from before it read data/funnel-lab.db as 12
// waves, and would misread 24 without an error. Each version keeps to its own file.
export const DB_PATH = process.env.FUNNEL_LAB_DB ?? path.join(here, "..", "data", "funnel-lab-2y.db");
/** Where versions before the two-year survey kept their database. */
export const OLD_DB_PATH = path.join(here, "..", "data", "funnel-lab.db");

export const SCHEMA = `
-- One row per qualified category respondent per monthly wave.
CREATE TABLE IF NOT EXISTS respondents (
  id INTEGER PRIMARY KEY,
  wave INTEGER NOT NULL,
  gender TEXT NOT NULL,
  age TEXT NOT NULL,
  region TEXT NOT NULL,
  income TEXT NOT NULL,
  weight REAL NOT NULL           -- raked to census margins within each wave
);
CREATE INDEX IF NOT EXISTS idx_resp_month ON respondents(wave);

-- Funnel answers for every brand shown to the respondent.
CREATE TABLE IF NOT EXISTS brand_responses (
  respondent_id INTEGER NOT NULL REFERENCES respondents(id),
  brand_id TEXT NOT NULL,
  aware INTEGER NOT NULL,
  consider INTEGER NOT NULL,
  investigate INTEGER NOT NULL,  -- looked into it (showroom visit, test drive, reviews)
  usage INTEGER NOT NULL,
  prefer INTEGER NOT NULL,
  PRIMARY KEY (respondent_id, brand_id)
);
CREATE INDEX IF NOT EXISTS idx_br_brand ON brand_responses(brand_id);
-- Every answer in key order, so window aggregates read the index alone and never the table.
CREATE INDEX IF NOT EXISTS idx_br_answers ON brand_responses(respondent_id, brand_id, aware, consider, investigate, usage, prefer);

-- Brand statements (asked of people aware of the brand). Row exists = agreed.
CREATE TABLE IF NOT EXISTS statement_responses (
  respondent_id INTEGER NOT NULL REFERENCES respondents(id),
  brand_id TEXT NOT NULL,
  statement TEXT NOT NULL,
  PRIMARY KEY (respondent_id, brand_id, statement)
);

-- "Alternative data": how LLM assistants describe brands, probed monthly.
CREATE TABLE IF NOT EXISTS ai_perception (
  wave INTEGER NOT NULL,
  brand_id TEXT NOT NULL,
  model TEXT NOT NULL,
  mention_rate REAL NOT NULL,    -- share of category prompts whose answer names the brand
  sentiment REAL NOT NULL,       -- -1..1
  associations TEXT NOT NULL,    -- JSON array of top associations
  sample_answer TEXT,
  source TEXT NOT NULL DEFAULT 'synthetic',
  PRIMARY KEY (wave, brand_id, model)
);

-- Market context the customer (or our team) logs: campaigns, launches, news.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  wave INTEGER NOT NULL,
  brand_id TEXT NOT NULL,
  kind TEXT NOT NULL,            -- seasonality | campaign | product | pricing | promotion
  label TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'logged', -- logged | web (found by web search, kept by a person)
  url TEXT,                       -- the first source page, for web events
  sources TEXT,                   -- JSON array of every source page (web events)
  retailer TEXT,                  -- where it ran: a store, a site, or media
  detail TEXT,                    -- what they did, in a sentence or two
  dates TEXT,                     -- when it ran, as written (e.g. "3–16 Jul 2026")
  hidden INTEGER NOT NULL DEFAULT 0 -- 1: taken off the timeline (still listed in Find campaigns, can be added back)
);

-- Campaigns and promotions found by web search, waiting for a person to keep or dismiss them.
-- Kept ones are copied into events (source 'web'); nothing reaches the timeline unreviewed.
CREATE TABLE IF NOT EXISTS campaign_suggestions (
  id INTEGER PRIMARY KEY,
  found_at TEXT NOT NULL,
  wave INTEGER NOT NULL,
  brand_id TEXT NOT NULL,
  kind TEXT NOT NULL,            -- promotion | pricing | campaign | product
  label TEXT NOT NULL,
  retailer TEXT NOT NULL,
  url TEXT NOT NULL,              -- first source
  sources TEXT,                   -- JSON array: 2+ pages on different sites that confirm it
  detail TEXT,
  dates TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | kept | dismissed
  event_id INTEGER,
  found_label TEXT                -- the label as found, so a later search still knows it after someone edits it
);

-- Sample boost leads: a costed feasibility estimate handed to the account team
-- (Brand Champion), not a self-serve checkout.
CREATE TABLE IF NOT EXISTS boost_leads (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  filters TEXT NOT NULL,           -- JSON array of "Dimension:Value" strings
  target_indicator TEXT NOT NULL,
  extra_completes_low INTEGER NOT NULL,
  extra_completes_high INTEGER NOT NULL,
  months INTEGER NOT NULL,
  incidence REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',  -- new | contacted | quoted | live | declined
  requested_via TEXT NOT NULL,         -- dashboard | chat | mcp
  note TEXT
);
`;

let db: DatabaseSync | undefined;

/** Why an existing database can't be used as it is (seeded by an older version or for another example), or null. */
function staleReason(d: DatabaseSync): string | null {
  const has = (table: string) => !!d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (has("brand_responses")) {
    const cols = d.prepare("PRAGMA table_info(brand_responses)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "investigate")) return "was seeded by an older version (no Investigation stage)";
    // Seeded for a different example (e.g. the earlier skincare one): its brands aren't this category's.
    const anyRow = d.prepare("SELECT 1 FROM brand_responses LIMIT 1").get();
    if (anyRow && !d.prepare("SELECT 1 FROM brand_responses WHERE brand_id = ? LIMIT 1").get(ACCOUNT_BRAND)) {
      return `was seeded for a different example (no ${ACCOUNT_BRAND} data)`;
    }
  }
  if (has("respondents")) {
    // Seeded before the survey had its earlier year (12 waves, not 24): its wave numbers mean other months.
    const span = d.prepare("SELECT MIN(wave) lo, MAX(wave) hi FROM respondents").get() as { lo: number | null; hi: number | null };
    if (span.hi !== null && (span.lo !== 0 || span.hi !== LATEST_WAVE)) return `was seeded for different months (waves ${span.lo}–${span.hi}, not 0–${LATEST_WAVE})`;
  }
  return null;
}

export function getDb(): DatabaseSync {
  if (!db) {
    mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new DatabaseSync(DB_PATH);
    db.exec("PRAGMA journal_mode = WAL;");
    // Wait up to 5 s for a write lock instead of failing at once with "database is locked"
    // (parallel test files, or two visitors filing a boost at the same moment).
    db.exec("PRAGMA busy_timeout = 5000;");
    // Refuse a database seeded for something else before the schema below changes anything in it.
    const stale = staleReason(db);
    if (stale) {
      db.close();
      db = undefined;
      throw new Error(`${DB_PATH} ${stale}. Run: npm run seed`);
    }
    db.exec(SCHEMA);
    // Databases made before web events existed: add the columns in place (no reseed needed).
    const evCols = db.prepare("PRAGMA table_info(events)").all() as { name: string }[];
    if (!evCols.some((c) => c.name === "source")) db.exec("ALTER TABLE events ADD COLUMN source TEXT NOT NULL DEFAULT 'logged'");
    for (const col of ["url", "sources", "retailer", "detail", "dates"]) {
      if (!evCols.some((c) => c.name === col)) db.exec(`ALTER TABLE events ADD COLUMN ${col} TEXT`);
    }
    if (!evCols.some((c) => c.name === "hidden")) db.exec("ALTER TABLE events ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
    const sgCols = db.prepare("PRAGMA table_info(campaign_suggestions)").all() as { name: string }[];
    for (const col of ["detail", "dates", "found_label"]) {
      if (!sgCols.some((c) => c.name === col)) db.exec(`ALTER TABLE campaign_suggestions ADD COLUMN ${col} TEXT`);
    }
    if (!sgCols.some((c) => c.name === "sources")) {
      db.exec("ALTER TABLE campaign_suggestions ADD COLUMN sources TEXT");
      // Finds from before verification don't meet the 2-source bar: drop the ones nobody reviewed.
      db.exec("DELETE FROM campaign_suggestions WHERE status = 'pending'");
    }
  }
  return db;
}
