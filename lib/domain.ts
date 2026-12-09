// Shared domain model for the API, the MCP server and the web app.
//
// Names follow Tracksuit's public API v2 (see docs/RESEARCH.md, S5–S9):
// category views, PROMPTED_AWARENESS-style metric enums, "Age:18 to 24 years"
// demographic filters, RELIABLE / DIRECTIONAL / INSUFFICIENT indicators.
//
// Brand names are real. Survey numbers are SYNTHETIC; logged events are real, sourced campaigns.

export const SYNTHETIC_NOTICE =
  "Synthetic demo survey data — not real survey results. Brand names are used for illustration; logged campaigns are real and sourced.";

export const CATEGORY_VIEW = {
  id: "cv_new_cars_nz",
  category: { id: "new-cars", name: "New cars" },
  geography: { id: "nz", name: "New Zealand" },
  account_brand_id: "tesla",
  adults: 3_950_000,
  penetration: 0.12, // share in the market for a new car (screener; fixed in this demo)
  in_category: "have bought a new car in the past year or plan to in the next",
};

/** Tesla is the client. Traditional brands (mass and luxury) and the newer Chinese brands it competes with. */
export const BRANDS = [
  { id: "tesla", name: "Tesla", color: "#8f7fd0", is_account_brand: true },
  { id: "toyota", name: "Toyota", color: "#e88f7a" },
  { id: "honda", name: "Honda", color: "#5aa9d6" },
  { id: "kia", name: "Kia", color: "#7c8db0" },
  { id: "mercedes-benz", name: "Mercedes-Benz", color: "#9aa0a6" },
  { id: "bmw", name: "BMW", color: "#b0b86a" },
  { id: "audi", name: "Audi", color: "#d495c0" },
  { id: "porsche", name: "Porsche", color: "#e6b65c" },
  { id: "byd", name: "BYD", color: "#6fc2c0" },
  { id: "mg", name: "MG", color: "#f0a35e" },
  { id: "jaecoo", name: "Jaecoo", color: "#8cc9a3" },
] as const;
export type BrandId = (typeof BRANDS)[number]["id"];
export const ACCOUNT_BRAND: BrandId = "tesla";
export const brandName = (id: string) => BRANDS.find((b) => b.id === id)?.name ?? id;

/**
 * Each brand's official New Zealand websites. Global sites (tesla.com, porsche.com, byd.com) count only
 * on their NZ pages. A social account (Facebook, Instagram, YouTube, TikTok, LinkedIn, X) counts as
 * official when its handle names both the brand and NZ, e.g. facebook.com/HondaNewZealand or @hondanz.
 */
export const OFFICIAL_SITES: Record<BrandId, string[]> = {
  tesla: ["tesla.com"], toyota: ["toyota.co.nz"], honda: ["honda.co.nz"], kia: ["kia.co.nz"], "mercedes-benz": ["mercedes-benz.co.nz"],
  bmw: ["bmw.co.nz"], audi: ["audi.co.nz"], porsche: ["porsche.com", "porsche.co.nz"], byd: ["byd.com", "byd.co.nz"],
  mg: ["mgmotor.co.nz"], jaecoo: ["jaecoo.co.nz", "omodajaecoo.co.nz"],
};
const GLOBAL_SITES = ["tesla.com", "porsche.com", "byd.com"];
const SOCIAL_SITES = ["facebook.com", "instagram.com", "youtube.com", "tiktok.com", "linkedin.com", "x.com", "twitter.com"];
const SOCIAL_HANDLE: Record<BrandId, string> = {
  tesla: "tesla", toyota: "toyota", honda: "honda", kia: "kia", "mercedes-benz": "mercedes", bmw: "bmw", audi: "audi",
  porsche: "porsche", byd: "byd", mg: "mgmotor", jaecoo: "jaecoo",
};

/** True when `url` is the brand's own NZ website or NZ social account (see OFFICIAL_SITES). */
export function isOfficialSource(brand: BrandId, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const on = (d: string) => host === d || host.endsWith(`.${d}`);
  if (OFFICIAL_SITES[brand]?.some(on)) {
    return GLOBAL_SITES.some(on) ? /(^|\/)(en_nz|en-nz|nz|_newzealand_)(\/|$)/i.test(u.pathname) : true;
  }
  if (SOCIAL_SITES.some(on)) {
    const handle = (u.pathname.split("/").filter(Boolean)[0] ?? "").toLowerCase().replace(/^@/, "");
    return handle.includes(SOCIAL_HANDLE[brand]) && /nz|newzealand/.test(handle);
  }
  return false;
}

/** Funnel metrics (API v2 enum names). Every value is a share of category buyers, 0–1. */
export const METRICS = ["PROMPTED_AWARENESS", "CONSIDERATION", "INVESTIGATION", "USAGE", "PREFERENCE"] as const;
export type Metric = (typeof METRICS)[number];
export const METRIC_LABEL: Record<Metric, string> = {
  PROMPTED_AWARENESS: "Awareness",
  CONSIDERATION: "Consideration",
  INVESTIGATION: "Investigation",
  USAGE: "Usage",
  PREFERENCE: "Preference",
};
/** What each funnel metric measures, and how the (synthetic) survey asks it. */
export const METRIC_ABOUT: Record<Metric, { means: string; question: string }> = {
  PROMPTED_AWARENESS: {
    means: "who are aware of the brand when prompted",
    question: "Which of these car brands have you heard of? (Brand logos are shown.)",
  },
  CONSIDERATION: {
    means: "who would consider the brand for their next car",
    question: "Which of these brands would you consider for your next car?",
  },
  INVESTIGATION: {
    means: "who have looked into the brand",
    question: "Which of these brands have you looked into, for example by visiting a showroom, booking a test drive or reading reviews?",
  },
  USAGE: { means: "who own the brand or bought it recently", question: "Which of these brands do you own, or have you bought in the last 12 months?" },
  PREFERENCE: { means: "who prefer the brand over all others", question: "Which one of these brands would you most prefer for your next car?" },
};

/** The screener that decides who is in the category (the base for category penetration). */
export const CATEGORY_QUESTION = {
  question: "Have you bought a new car in the past 12 months, or are you planning to buy one in the next 12 months?",
  options: ["Bought one in the past 12 months (qualifies)", "Planning to buy in the next 12 months (qualifies)", "Neither"],
};

/**
 * Conversion pairs, named like the v2 `conversion_metrics` field: each stage to the next, then
 * Consideration to Usage, which the Conversion page shows when Investigation is unticked (skipped).
 */
export const CONVERSION_METRICS = [
  "PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-INVESTIGATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE",
  "CONSIDERATION-USAGE",
] as const;
export type ConversionMetric = (typeof CONVERSION_METRICS)[number];

/** Demographic dimensions, named as in v2 metadata `dimensions` ({ name, value }). */
export const DIMENSIONS = {
  Gender: ["Female", "Male"],
  Age: ["18 to 24 years", "25 to 34 years", "35 to 44 years", "45 to 54 years", "55 to 64 years", "65+ years"],
  Region: ["Auckland", "Wellington", "Canterbury", "Waikato", "Bay of Plenty", "Otago", "Rest of NZ"],
  "Household income": ["Less than $50,000", "$50,000 - $99,999", "$100,000 - $149,999", "$150,000 and above"],
} as const;
export type Dimension = keyof typeof DIMENSIONS;
export const DIMENSION_NAMES = Object.keys(DIMENSIONS) as Dimension[];
/** DB column per dimension (internal). */
export const DIMENSION_COLUMN: Record<Dimension, string> = { Gender: "gender", Age: "age", Region: "region", "Household income": "income" };

/** Category-buyer profile used as weighting targets (new-car buyers in NZ skew male, older and higher-income). */
export const CATEGORY_PROFILE: Record<Dimension, number[]> = {
  Gender: [0.42, 0.58],
  Age: [0.07, 0.16, 0.2, 0.2, 0.19, 0.18],
  Region: [0.35, 0.11, 0.13, 0.09, 0.07, 0.05, 0.2],
  "Household income": [0.18, 0.32, 0.27, 0.23],
};

export const STATEMENTS = [
  "Is good value for money",
  "Is reliable",
  "Is innovative",
  "Is a premium brand",
  "Has good after-sales service",
  "Is a brand I trust",
  "Is for people like me",
] as const;
export type Statement = (typeof STATEMENTS)[number];

/**
 * 24 monthly survey waves, Dec 2024 – Nov 2026. Wave dates are the 1st of the month (API convention).
 * The dashboard shows the latest 12 months; the year before them gives every rolling average and
 * year-on-year comparison in those 12 months its full history.
 */
export const WAVES = [
  "2024-12-01", "2025-01-01", "2025-02-01", "2025-03-01", "2025-04-01", "2025-05-01",
  "2025-06-01", "2025-07-01", "2025-08-01", "2025-09-01", "2025-10-01", "2025-11-01",
  "2025-12-01", "2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01",
  "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01",
];
/** The first of the latest 12 months (Dec 2025): where the dashboard's year, and the market calendar, start. */
export const LATEST_YEAR_START = WAVES.length - 12;
export const LATEST_WAVE = WAVES.length - 1;
// Month names are spelled out so they don't depend on the runtime's locale data ("Sept" vs "Sep").
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const yearMonth = (i: number) => {
  const [y, m] = WAVES[i].split("-");
  return { year: y, month: MONTHS[Number(m) - 1] };
};
/** "Sep 26" (or "Sep"): the API's and the tools' short label. The dashboard uses Tracksuit's styles below. */
export const waveLabel = (i: number, withYear = true) => (withYear ? `${yearMonth(i).month} ${yearMonth(i).year.slice(2)}` : yearMonth(i).month);

// Tracksuit's own date styles.
/** "Sep 2026", as in Tracksuit's Date range and Rolling period values. */
export const monthLabel = (i: number) => `${yearMonth(i).month} ${yearMonth(i).year}`;
/** "Sep '26", as on Tracksuit's chart axes. */
export const axisLabel = (i: number) => `${yearMonth(i).month} '${yearMonth(i).year.slice(2)}`;
/** "Sep 2026 — Nov 2026", or "Nov 2026" when it's one month. */
export const rangeLabel = (from: number, to: number) => (from === to ? monthLabel(to) : `${monthLabel(from)} — ${monthLabel(to)}`);

/** Filters as the API takes them: ["Age:18 to 24 years", "Gender:Female"]. */
export type FilterString = `${string}:${string}`;
/** Parsed filters: values OR within a dimension, dimensions AND together. */
export type Filters = Partial<Record<Dimension, string[]>>;

/** "February 2026". */
export const monthYear = (i: number) => new Date(WAVES[i] + "T00:00:00").toLocaleString("en-NZ", { month: "long", year: "numeric" });
/** "February and November 2026", or "December 2025 and November 2026" across a year end. */
export function monthSpan(from: number, to: number): string {
  const [a, b] = [monthYear(from), monthYear(to)];
  return a.slice(-4) === b.slice(-4) ? `${a.slice(0, -5)} and ${b}` : `${a} and ${b}`;
}

/** "Age:18 to 24 years", "Age:25 to 34 years", "Region:Auckland" → "18–34-year-olds in Auckland". */
export function plainGroup(filters: string[]): string {
  const by = (d: string) => filters.filter((f) => f.startsWith(`${d}:`)).map((f) => f.slice(d.length + 1));
  const ages = by("Age").flatMap((a) => a.match(/\d+/g)?.map(Number) ?? []);
  const plus = by("Age").some((a) => a.includes("+"));
  const gender = by("Gender").map((g) => (g === "Female" ? "women" : g === "Male" ? "men" : g));
  const who = ages.length
    ? `${Math.min(...ages)}${plus ? "+" : `–${Math.max(...ages)}`}-year-old${gender.length === 1 ? ` ${gender[0]}` : "s"}`
    : gender.length === 1 ? gender[0] : "people";
  const where = by("Region");
  const income = incomeRange(by("Household income"));
  return [who, where.length ? `in ${where.join(" or ")}` : "", income ? `earning ${income}` : ""].filter(Boolean).join(" ");
}

/**
 * Adjacent income bands read as one range: "$50,000 - $99,999" + "$100,000 - $149,999" → "$50,000–$149,999";
 * a range from the lowest band reads "under $150,000", one up to the top band "$100,000 or more".
 */
export function incomeRange(bands: string[]): string {
  const order = DIMENSIONS["Household income"] as readonly string[];
  const idx = bands.map((b) => order.indexOf(b)).filter((i) => i >= 0).sort((x, y) => x - y);
  if (!idx.length) return "";
  const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  if (!contiguous || idx.length === 1) return idx.map((i) => order[i]).join(" or ");
  const amounts = (s: string) => s.match(/\$[\d,]+/g) ?? [];
  const lo = order[idx[0]];
  const hi = order[idx[idx.length - 1]];
  const top = amounts(hi).at(-1) ?? "";
  if (/and above/i.test(hi)) return `${amounts(lo)[0]} or more`;
  if (/less than/i.test(lo)) return `under $${(Number(top.replace(/[$,]/g, "")) + 1).toLocaleString("en-NZ")}`;
  return `${amounts(lo)[0]}–${top}`;
}

/**
 * An automatic prompt (a "Why?" button, a suggested question, the Timeline's Summarize) carries the exact tool call it needs, made
 * with the settings on screen. The server runs that call itself, so the answer is about exactly what the
 * user clicked, and the model only writes it up. Typed questions leave the model to choose its tools.
 */
export const PREFILL_TOOLS = ["diagnose_change", "check_reliability", "get_statements", "get_ai_perception", "summarize_trend"] as const;
export interface AskCall { name: (typeof PREFILL_TOOLS)[number]; input: Record<string, unknown> }

export const SMOOTHING_DEFAULT = "3mo";

export type Indicator = "RELIABLE" | "DIRECTIONAL" | "INSUFFICIENT";
export const INDICATOR_RANK: Record<Indicator, number> = { INSUFFICIENT: 0, DIRECTIONAL: 1, RELIABLE: 2 };

export interface Sample {
  indicator: Indicator;
  size: number; // raw respondents behind the point
}

/** Internal precision details (not part of Tracksuit's API; used by the reliability fixer). */
export interface Precision {
  n_eff: number; // Kish effective sample size after weighting
  ci: [number, number]; // 95% Wilson interval
  moe: number; // ± half-width at this value
}

export interface MetricPoint {
  value: { percent: number; weight: number; base_weight: number };
  sample: Sample;
  precision: Precision;
}
