// Typed client for the v2-shaped API. Mirrors how a customer would integrate
// with Tracksuit's public API: discover the category view, read metadata, then
// pull metric endpoints and follow next_token until it is null.

import type { AskCall, BrandId, Indicator, Metric, MetricPoint } from "../../lib/domain.ts";

/**
 * Where the API lives. Empty means the same address as the page: Vite's proxy in development, and
 * the API itself in production (it serves the built dashboard). Set VITE_API_URL only when the
 * dashboard is hosted separately from the API.
 */
export const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");

export interface ApiErrorBody { code: string; message: string; error_code: string | null }
export class ApiRequestError extends Error {
  constructor(public status: number, public body: ApiErrorBody) {
    super(body.message);
  }
}

async function getJson<T>(path: string, params: Record<string, string | undefined> = {}): Promise<T> {
  const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined));
  const res = await fetch(`${API_BASE}/v2${path}${qs.size ? `?${qs}` : ""}`);
  return readJson<T>(res);
}

/** Parses a response; a non-JSON error page (e.g. a host's 502 while the API wakes) becomes a readable error. */
export async function readJson<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok || body === null) {
    throw new ApiRequestError(res.status, body ?? { code: String(res.status), message: `the API returned ${res.status} ${res.statusText}`.trim(), error_code: null });
  }
  return body as T;
}

/** Follow next_token until it's null (never stop on item count). */
async function getAll<T>(path: string, params: Record<string, string | undefined>): Promise<T[]> {
  const items: T[] = [];
  let next_token: string | undefined;
  do {
    const page = await getJson<{ items: T[]; next_token: string | null }>(path, { ...params, next_token });
    items.push(...page.items);
    next_token = page.next_token ?? undefined;
  } while (next_token);
  return items;
}

export interface CategoryView { id: string; brand: { id: string; name: string }; category: { id: string; name: string }; geography: { id: string; name: string } }
export interface Metadata extends CategoryView {
  brands: { id: BrandId; name: string; is_account_brand: boolean }[];
  metrics: Metric[];
  dimensions: { name: string; value: string }[];
  wave_dates: string[];
  notice: string;
}
export interface FunnelItem extends MetricPoint {
  period: string;
  brand_id: BrandId;
  brand_name: string;
  is_account_brand: boolean;
  metric: Metric;
  change: { vs_period: string; diff: number; p_value: number; is_significant: boolean } | null;
}

export interface FunnelParams {
  start_period: string;
  end_period: string;
  filters?: string[];
  smoothing?: string;
  brand_ids?: string[];
  metrics?: Metric[];
  minimum_indicator?: Indicator;
}

const arr = (a?: string[]) => (a?.length ? JSON.stringify(a) : undefined);

export const api = {
  categoryViews: () => getAll<CategoryView>("/category-views", {}),
  metadata: (id: string) => getJson<Metadata>(`/category-views/${id}`),
  funnel: (id: string, p: FunnelParams) =>
    getAll<FunnelItem>(`/category-views/${id}/funnel`, {
      start_period: p.start_period, end_period: p.end_period, smoothing: p.smoothing,
      filters: arr(p.filters), brand_ids: arr(p.brand_ids), metrics: arr(p.metrics), minimum_indicator: p.minimum_indicator,
    }),
};

export const pct = (x: number, dp = 0) => `${(x * 100).toFixed(dp)}%`;

// ---------- other v2 metric endpoints ----------
export interface ConversionItem {
  period: string; brand_id: BrandId; brand_name: string; metric: string;
  value: { from_weight: number; to_weight: number; base_weight: number; conversion_rate: number };
  sample: { indicator: Indicator; size: number };
  /** People at the earlier stage: the base the rate is measured on. */
  base_sample: { indicator: Indicator; size: number };
  precision: { n_eff: number; ci: [number, number]; moe: number };
}
export interface StatementItem extends MetricPoint { brand_id: BrandId; brand_name: string; statement: string; metric: string }
export interface ProfileItem extends MetricPoint {
  brand_id: BrandId; metric: Metric; demographic: { name: string; value: string }; is_significant: boolean;
  category: { value: { percent: number } };
  composition: { brand_share: number; category_share: number };
}

export const api2 = {
  conversion: (id: string, p: { start_period: string; end_period: string; filters?: string[]; smoothing?: string }) =>
    getAll<ConversionItem>(`/category-views/${id}/conversion`, { ...p, filters: arr(p.filters) }),
  statements: (id: string, p: { start_period: string; end_period: string; filters?: string[]; metric?: string }) =>
    getAll<StatementItem>(`/category-views/${id}/statements`, { ...p, filters: arr(p.filters) }),
  profile: (id: string, p: { start_period: string; end_period: string; metric: Metric; brand_ids?: string }) =>
    getAll<ProfileItem>(`/category-views/${id}/profile`, p),
};

// ---------- Funnel Lab extensions (/v2/labs) ----------
export interface Fix {
  kind: "extend_period" | "widen_filter" | "remove_filter" | "boost";
  title: string;
  detail: string;
  cost: "free" | "paid";
  result: { indicator: Indicator; size: number } | null;
  apply?: { smoothing?: number; filters?: string[] };
  boost?: { extra_completes_per_month: [number, number]; months_until_readable: number; incidence: number; feasibility: string; notes: string[] };
}
export interface ReliabilityReport {
  filters: string[]; group: string; period: string; metric: Metric;
  sample: { indicator: Indicator; size: number };
  status: { indicator: Indicator; label: string; tone: "green" | "amber" | "red"; meaning: string };
  value: number; range: [number, number]; smallest_detectable_change: number; plain_language: string; fixes: Fix[];
}
export interface BoostLead { id: number; status: string; group: string; next_step: string }
/** A market event on the timeline: from the market calendar, found by web search and kept by a person, or added by hand. */
export interface MarketEvent { id: number; period: string; brand_id: BrandId; brand_name: string; kind: string; label: string; source: "logged" | "web" | "manual"; url: string | null; sources: string[]; retailer: string | null; detail: string | null; dates: string | null;
  /** Taken off the timeline (still listed in Find campaigns › All campaigns). */
  hidden: boolean }
/** A milestone to add by hand. `period` is a survey month, YYYY-MM. */
export interface NewMilestone { brand_id: string; period: string; kind: string; label: string; detail?: string; dates?: string; retailer?: string }
export interface CampaignSuggestion {
  id: number; brand_id: BrandId; brand_name: string; period: string; kind: string; label: string; retailer: string; url: string; sources: string[]; detail: string | null; dates: string | null;
  status: "pending" | "kept" | "dismissed"; found_at: string; event_id: number | null;
}
export interface CampaignSearch { found: CampaignSuggestion[]; dropped: Record<string, number>; query: string }
/** A correction to what's written about a campaign; only what's sent changes. */
export interface CampaignEdit { label?: string; detail?: string | null; sources?: string[] }
const postJson = async <T>(path: string, body: object = {}) =>
  readJson<T>(await fetch(`${API_BASE}/v2${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

/** The competitors' average for a period and metric: a funnel item without a brand, from respondent rows. */
export interface AverageItem extends MetricPoint {
  period: string;
  metric: Metric;
  competitors: BrandId[];
  change: FunnelItem["change"];
}

/** What the Timeline's Summarize asks about: the trend on screen. */
export interface SummaryRequest {
  view: "metric" | "full_funnel";
  metric?: Metric;
  brand_id?: BrandId;
  brand_ids: BrandId[];
  start_period: string;
  end_period: string;
  smoothing: string;
  filters: string[];
}
export interface SummaryReply {
  /** "What we know": short paragraphs, key numbers in **bold**. */
  paragraphs: string[];
  source: "llm" | "template";
  model?: string;
  fallback?: "no_model" | "limit" | "model_error";
}

export const labs = {
  /**
   * `brand_id`: the brand the page shows (default the client brand). `max_smoothing`: the longest period
   * the page can show, so no "use more months" fix goes past it.
   */
  reliability: (id: string, p: { filters: string[]; metric: Metric; brand_id?: BrandId; end_period: string; smoothing: string; max_smoothing?: string }) =>
    getJson<ReliabilityReport>(`/labs/category-views/${id}/reliability`, { ...p, filters: JSON.stringify(p.filters) }),
  /** The average of the competitors in `brand_ids` (the account brand is left out; two or more needed). */
  competitorAverage: (id: string, p: FunnelParams) =>
    getAll<AverageItem>(`/labs/category-views/${id}/competitor-average`, {
      start_period: p.start_period, end_period: p.end_period, smoothing: p.smoothing,
      filters: arr(p.filters), brand_ids: arr(p.brand_ids), metrics: arr(p.metrics), minimum_indicator: p.minimum_indicator,
    }),
  summary: (id: string, body: SummaryRequest) => postJson<SummaryReply>(`/labs/category-views/${id}/summary`, body),
  createBoostLead: async (id: string, body: { filters: string[]; end_period: string; smoothing: string; note?: string; requested_via?: "dashboard" | "chat" }) => {
    const res = await fetch(`${API_BASE}/v2/labs/category-views/${id}/boost-leads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requested_via: "dashboard", ...body }),
    });
    return readJson<BoostLead>(res);
  },
  /** Events on the timeline; `includeHidden` adds the ones taken off it (for All campaigns). */
  events: (id: string, includeHidden = false) => getAll<MarketEvent>(`/labs/category-views/${id}/events`, includeHidden ? { include_hidden: "true" } : {}),
  /** Take a market calendar event or a hand-added milestone off the timeline, or put it back. */
  setEventHidden: async (id: string, eventId: number, hidden: boolean) =>
    readJson<MarketEvent>(await fetch(`${API_BASE}/v2/labs/category-views/${id}/events/${eventId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden }),
    })),
  /** Correct any event's name, details or links (a kept web campaign's find changes too). */
  editEvent: async (id: string, eventId: number, edit: CampaignEdit) =>
    readJson<MarketEvent>(await fetch(`${API_BASE}/v2/labs/category-views/${id}/events/${eventId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(edit),
    })),
  addMilestone: (id: string, body: NewMilestone) => postJson<MarketEvent>(`/labs/category-views/${id}/events`, body),
  deleteMilestone: async (id: string, eventId: number) =>
    readJson<MarketEvent>(await fetch(`${API_BASE}/v2/labs/category-views/${id}/events/${eventId}`, { method: "DELETE" })),
  /** Every find, pending (not kept yet) or kept (on the timeline); dismissed ones are left out. */
  campaigns: async (id: string) =>
    (await getAll<CampaignSuggestion>(`/labs/category-views/${id}/campaign-suggestions`, {})).filter((s) => s.status !== "dismissed"),
  /** Remove a find for good (and its timeline event, if kept), so a later search can find it again. */
  removeCampaign: async (id: string, suggestionId: number) =>
    readJson<CampaignSuggestion>(await fetch(`${API_BASE}/v2/labs/category-views/${id}/campaign-suggestions/${suggestionId}`, { method: "DELETE" })),
  /** Correct a find's name, details or links (a kept one's timeline event changes too). */
  editCampaign: async (id: string, suggestionId: number, edit: CampaignEdit) =>
    readJson<CampaignSuggestion>(await fetch(`${API_BASE}/v2/labs/category-views/${id}/campaign-suggestions/${suggestionId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(edit),
    })),
  /** Web-search one brand's campaigns; `keywords` and a `from`/`to` month window (YYYY-MM) are optional. */
  findCampaigns: (id: string, body: { brand_id: string; keywords?: string; from?: string; to?: string }) =>
    postJson<CampaignSearch>(`/labs/category-views/${id}/campaign-suggestions/search`, body),
  /** Keep (with any extra `links`, e.g. the brand's Instagram post) or dismiss a find. */
  reviewCampaign: (id: string, suggestionId: number, action: "keep" | "dismiss", links: string[] = []) =>
    postJson<CampaignSuggestion>(`/labs/category-views/${id}/campaign-suggestions/${suggestionId}/${action}`, action === "keep" ? { links } : {}),
};

// ---------- "Ask" chat (/v2/labs) ----------
export interface ChatTurn { role: "user" | "assistant"; content: string }
export interface PendingBoost { filters: string[]; group: string; end_period: string; smoothing: string; note?: string; estimate: { extra_completes_per_month: [number, number]; months_until_readable: number; notes: string[] } }
/**
 * A dashboard view behind a chat answer: page, metric and filters (from the tools it used). `months`: the
 * Comparison page's own period (the last N months), carried in the link so the Date range isn't touched.
 */
export interface DashboardView { page: string; label: string; metric?: string; filters: string[]; brand?: string; end_period?: string; smoothing?: string; months?: number }
export interface ChatReply { reply: string; tool_calls: { name: string; title: string; input: unknown; ok: boolean }[]; pending_boost: PendingBoost | null; model: string; views: DashboardView[] }

export const chatApi = {
  /** `call`: an automatic prompt's exact tool call, run by the server with the settings on screen. */
  send: async (id: string, messages: ChatTurn[], call?: AskCall) => {
    const res = await fetch(`${API_BASE}/v2/labs/category-views/${id}/chat`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages, call }),
    });
    return readJson<ChatReply>(res);
  },
};
