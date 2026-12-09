// HTTP API shaped like Tracksuit's public API v2 (docs/RESEARCH.md S5–S10):
//   GET /v2/category-views                      → { items, next_token }
//   GET /v2/category-views/{id}                 → metadata (brands, metrics, dimensions, …)
//   GET /v2/category-views/{id}/funnel          → start_period, end_period, filters, smoothing, brand_ids, metrics, minimum_indicator
//   GET /v2/category-views/{id}/conversion
//   GET /v2/category-views/{id}/statements      → metric gate (default PROMPTED_AWARENESS)
//   GET /v2/category-views/{id}/profile         → metric (required)
// Errors use the v2 envelope { code, message, error_code }. Lists are cursor-paginated.
//
// Differences from the real API are deliberate and labelled: points also carry
// `precision` (n_eff, CI, MoE) and `sample.size`, which the reliability fixer needs.

import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { ACCOUNT_BRAND, BRANDS, CATEGORY_VIEW, LATEST_WAVE, METRICS, PREFILL_TOOLS, SYNTHETIC_NOTICE, WAVES, type BrandId, type Indicator, type Metric } from "../lib/domain.ts";
import { ApiError } from "./errors.ts";
import { chat } from "./chat.ts";
import { diagnose } from "./diagnose.ts";
import { SEARCHES_PER_FIND, editSuggestion, findCampaigns, listSuggestions, removeSuggestion, reviewSuggestion } from "./campaigns.ts";
import { takeBoost, takeCampaignEdit, takeMilestoneEdit, takeModelCall, takeSummary, takeWebSearch, visitor } from "./limits.ts";
import { modelConfigured } from "./llm.ts";
import { summarize } from "./summary.ts";
import { EVENT_KINDS, LABEL_MAX, addMilestone, deleteMilestone, editEvent, setHidden } from "./milestones.ts";
import { createBoostLead, listBoostLeads, reliabilityReport } from "./reliability.ts";
import {
  aiPerception, categoryViewMetadata, categoryViewSummary, competitorAverageSeries, events, conversion, funnelSeries, parseFilters, parseSmoothing, profile, statements,
  waveIndex, windowEnding,
} from "./metrics.ts";

// ---------- cursor pagination (opaque, signed tokens) ----------
const TOKEN_SECRET = process.env.FUNNEL_LAB_TOKEN_SECRET ?? "funnel-lab-dev-secret";
const sign = (s: string) => createHmac("sha256", TOKEN_SECRET).update(s).digest("base64url").slice(0, 16);

function encodeToken(offset: number, queryKey: string): string {
  const body = Buffer.from(JSON.stringify({ v: 1, o: offset, q: sign(queryKey) })).toString("base64url");
  return `${body}.${sign(body)}`;
}
function decodeToken(token: string, queryKey: string): number {
  const [body, sig] = token.split(".");
  const ok = body && sig && sig.length === 16 && timingSafeEqual(Buffer.from(sig), Buffer.from(sign(body)));
  if (!ok) throw new ApiError(400, "invalid_next_token", "next_token is invalid. Pass it back exactly as received.");
  const { o, q } = JSON.parse(Buffer.from(body, "base64url").toString());
  if (q !== sign(queryKey)) throw new ApiError(400, "next_token_mismatch", "next_token belongs to a different query. Restart pagination from the first page.");
  return o;
}

function paginate<T>(c: Context, items: T[]) {
  const pageSize = z.coerce.number().int().min(1).max(1000).default(1000).safeParse(c.req.query("page_size") ?? undefined);
  if (!pageSize.success) throw new ApiError(422, "validation_failed", "page_size must be an integer between 1 and 1000");
  const url = new URL(c.req.url);
  url.searchParams.delete("next_token");
  url.searchParams.sort();
  const queryKey = url.pathname + "?" + url.searchParams.toString();
  const token = c.req.query("next_token");
  const offset = token ? decodeToken(token, queryKey) : 0;
  const page = items.slice(offset, offset + pageSize.data);
  const next = offset + pageSize.data < items.length ? encodeToken(offset + pageSize.data, queryKey) : null;
  return c.json({ items: page, next_token: next, notice: SYNTHETIC_NOTICE });
}

// ---------- shared query parsing ----------
const jsonArray = <T extends z.ZodTypeAny>(inner: T, field: string) =>
  z
    .string()
    .optional()
    .transform((s, ctx) => {
      if (!s) return undefined;
      try {
        return z.array(inner).parse(JSON.parse(s));
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${field} must be a JSON array, e.g. ${field}=["…"]` });
        return z.NEVER;
      }
    });

const metricEnum = z.enum(METRICS);
const brandIds = jsonArray(z.string(), "brand_ids");
const metricsParam = jsonArray(metricEnum, "metrics");
const indicatorEnum = z.enum(["RELIABLE", "DIRECTIONAL", "INSUFFICIENT"]);

function validate<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new ApiError(422, "validation_failed", r.error.issues.map((i) => `${i.path.join(".") || "query"}: ${i.message}`).join("; "));
  return r.data;
}

function periodRange(c: Context, required = true) {
  const sp = c.req.query("start_period");
  const ep = c.req.query("end_period");
  if (required && (!sp || !ep)) throw new ApiError(422, "validation_failed", "start_period and end_period are required (first day of a month, e.g. 2026-09-01)");
  const end = waveIndex(ep, LATEST_WAVE, "end_period");
  const start = waveIndex(sp, end, "start_period");
  if (start > end) throw new ApiError(422, "validation_failed", "start_period must be on or before end_period");
  return { start, end };
}

function requireView(c: Context) {
  if (c.req.param("id") !== CATEGORY_VIEW.id) throw new ApiError(404, "category_view_not_found", `Category view ${c.req.param("id")} doesn't exist or isn't visible to your key`);
}

// ---------- routes ----------
export const app = new Hono();

// Cross-origin access for other websites calling this API from a browser. The built-in dashboard
// is served from the same address, so it doesn't need this.
// ALLOWED_ORIGINS is a comma-separated list; unset means same-origin only (local dev uses a proxy).
app.use("/v2/*", async (c, next) => {
  const allowed = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!allowed.length) return next();
  return cors({ origin: (o) => (allowed.includes(o) ? o : null), allowMethods: ["GET", "POST", "PATCH", "DELETE"], allowHeaders: ["content-type", "authorization"], maxAge: 600 })(c, next);
});

// For the host's health check.
app.get("/healthz", (c) => c.json({ ok: true }));

// Optional bearer auth, mirroring `Authorization: Bearer YOUR_API_KEY`. Off unless a key is configured.
app.use("/v2/*", async (c, next) => {
  const key = process.env.FUNNEL_LAB_API_KEY;
  if (key && c.req.header("authorization") !== `Bearer ${key}`) throw new ApiError(401, "unauthorized", "Missing or invalid API key");
  await next();
});

app.get("/v2/category-views", (c) => paginate(c, [categoryViewSummary()]));

app.get("/v2/category-views/:id", (c) => {
  requireView(c);
  return c.json({ ...categoryViewMetadata(), notice: SYNTHETIC_NOTICE });
});

app.get("/v2/category-views/:id/funnel", (c) => {
  requireView(c);
  const { start, end } = periodRange(c);
  const q = validate(z.object({ brand_ids: brandIds, metrics: metricsParam, minimum_indicator: indicatorEnum.default("DIRECTIONAL") }), c.req.query());
  const items = funnelSeries({
    start, end, smoothing: parseSmoothing(c.req.query("smoothing")), filters: parseFilters(c.req.query("filters")),
    brand_ids: q.brand_ids as BrandId[] | undefined, metrics: q.metrics as Metric[] | undefined, minimum_indicator: q.minimum_indicator as Indicator,
  });
  return paginate(c, items);
});

app.get("/v2/category-views/:id/conversion", (c) => {
  requireView(c);
  const { end } = periodRange(c);
  const q = validate(z.object({ brand_ids: brandIds }), c.req.query());
  return paginate(c, conversion(windowEnding(end, parseSmoothing(c.req.query("smoothing"))), parseFilters(c.req.query("filters")), q.brand_ids as BrandId[]));
});

app.get("/v2/category-views/:id/statements", (c) => {
  requireView(c);
  const { start, end } = periodRange(c);
  const q = validate(z.object({ brand_ids: brandIds, metric: z.enum(["WHOLE_CATEGORY", ...METRICS]).default("PROMPTED_AWARENESS") }), c.req.query());
  return paginate(c, statements({ start, end }, parseFilters(c.req.query("filters")), q.metric, q.brand_ids as BrandId[]));
});

app.get("/v2/category-views/:id/profile", (c) => {
  requireView(c);
  const { start, end } = periodRange(c);
  if (c.req.query("filters")) throw new ApiError(400, "bad_request", "profile doesn't accept filters — it returns every demographic slice at once");
  const q = validate(z.object({ metric: metricEnum, brand_ids: brandIds }), c.req.query());
  const brands = (q.brand_ids?.length ? q.brand_ids : [CATEGORY_VIEW.account_brand_id]) as BrandId[];
  return paginate(c, profile(brands, q.metric, { start, end }));
});

// ---------- Funnel Lab extensions (NOT part of Tracksuit's API) ----------
// Kept under /v2/labs so the Tracksuit-shaped contract above stays clean.

app.get("/v2/labs/category-views/:id/reliability", (c) => {
  requireView(c);
  const q = validate(
    z.object({
      metric: metricEnum.default("CONSIDERATION"),
      brand_id: z.enum(BRANDS.map((b) => b.id) as [BrandId, ...BrandId[]]).default(ACCOUNT_BRAND),
    }),
    c.req.query(),
  );
  const end = waveIndex(c.req.query("end_period"), LATEST_WAVE, "end_period");
  // max_smoothing: the longest period the page can show (Comparison can't compare 12 months yet), so no fix goes past it.
  const max = c.req.query("max_smoothing");
  return c.json({
    ...reliabilityReport({
      filters: parseFilters(c.req.query("filters")), metric: q.metric, brand_id: q.brand_id, end, smoothing: parseSmoothing(c.req.query("smoothing")),
      max_smoothing: max === undefined ? undefined : parseSmoothing(max),
    }),
    notice: SYNTHETIC_NOTICE,
  });
});

// The competitors' average, from respondent rows: same parameters and item shape as /funnel, without a brand (see competitorAverageSeries).
app.get("/v2/labs/category-views/:id/competitor-average", (c) => {
  requireView(c);
  const { start, end } = periodRange(c);
  const q = validate(z.object({ brand_ids: brandIds, metrics: metricsParam, minimum_indicator: indicatorEnum.default("DIRECTIONAL") }), c.req.query());
  const items = competitorAverageSeries({
    start, end, smoothing: parseSmoothing(c.req.query("smoothing")), filters: parseFilters(c.req.query("filters")),
    brand_ids: q.brand_ids as BrandId[] | undefined, metrics: q.metrics as Metric[] | undefined, minimum_indicator: q.minimum_indicator as Indicator,
  });
  return paginate(c, items);
});

const leadBody = z.object({
  filters: z.array(z.string()).min(1, "A boost needs at least one demographic filter"),
  end_period: z.string().optional(),
  smoothing: z.string().optional(),
  requested_via: z.enum(["dashboard", "chat", "mcp"]).default("dashboard"),
  note: z.string().max(500).optional(),
});

app.post("/v2/labs/category-views/:id/boost-leads", async (c) => {
  requireView(c);
  const body = validate(leadBody, await c.req.json().catch(() => ({})));
  const allowed = takeBoost(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  const lead = createBoostLead({
    filters: parseFilters(body.filters),
    end: waveIndex(body.end_period, LATEST_WAVE, "end_period"),
    smoothing: parseSmoothing(body.smoothing),
    requested_via: body.requested_via,
    note: body.note,
  });
  return c.json(lead, 201);
});

app.get("/v2/labs/category-views/:id/boost-leads", (c) => {
  requireView(c);
  return paginate(c, listBoostLeads());
});

// Root-cause diagnosis: the statistics decide what's true; Claude (optional) only writes it up.
const brandEnum = z.enum(BRANDS.map((b) => b.id) as [BrandId, ...BrandId[]]);
app.get("/v2/labs/category-views/:id/diagnosis", async (c) => {
  requireView(c);
  const q = validate(
    z.object({ metric: metricEnum.default("CONSIDERATION"), brand_id: brandEnum.default(ACCOUNT_BRAND), narrate: z.enum(["true", "false"]).default("true") }),
    c.req.query(),
  );
  const end = waveIndex(c.req.query("end_period"), LATEST_WAVE, "end_period");
  const from = c.req.query("from_period") ? waveIndex(c.req.query("from_period"), 0, "from_period") : undefined;
  const report = await diagnose(
    { brand_id: q.brand_id, metric: q.metric, end, from, smoothing: parseSmoothing(c.req.query("smoothing")), filters: parseFilters(c.req.query("filters")) },
    // A written summary is a paid model call; over the limit, the template summary is used instead.
    { narrate: q.narrate === "true" && takeModelCall(visitor(c)).ok },
  );
  return c.json({ ...report, notice: SYNTHETIC_NOTICE });
});

// The Timeline's Summarize: the facts are computed here; a model (optional) only writes them up.
const summaryBody = z
  .object({
    view: z.enum(["metric", "full_funnel"]),
    metric: metricEnum.optional(),
    brand_id: brandEnum.optional(),
    brand_ids: z.array(brandEnum).min(1).max(BRANDS.length).default(BRANDS.map((b) => b.id) as BrandId[]),
    start_period: z.string(),
    end_period: z.string(),
    smoothing: z.string().optional(),
    // As the query endpoints take them: "Dimension:Value" strings or { name, value } objects.
    filters: z.array(z.union([z.string(), z.object({ name: z.string(), value: z.string() })])).max(40).default([]),
  })
  .refine((b) => b.view !== "metric" || b.metric, { message: "metric is required when view is metric", path: ["metric"] })
  .refine((b) => b.view !== "full_funnel" || b.brand_id, { message: "brand_id is required when view is full_funnel", path: ["brand_id"] });
app.post("/v2/labs/category-views/:id/summary", async (c) => {
  requireView(c);
  const body = validate(summaryBody, await c.req.json().catch(() => ({})));
  const end = waveIndex(body.end_period, LATEST_WAVE, "end_period");
  const start = waveIndex(body.start_period, 0, "start_period");
  if (start >= end) throw new ApiError(422, "validation_failed", "start_period must be before end_period");
  const allowed = takeSummary(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  // The write-up is a paid model call, taken only when one is needed (summarize reuses a write-up for the
  // same facts). Without a model, or over the visitor's limit, the template is used.
  const summary = await summarize(
    {
      view: body.view === "metric" ? { kind: "metric", metric: body.metric! } : { kind: "full_funnel", brand_id: body.brand_id! },
      brand_ids: body.brand_ids, start, end, smoothing: parseSmoothing(body.smoothing), filters: parseFilters(body.filters),
    },
    {
      model: () => (!modelConfigured() ? { ok: false, fallback: "no_model" } : takeModelCall(visitor(c)).ok ? { ok: true } : { ok: false, fallback: "limit" }),
    },
  );
  return c.json({ ...summary, notice: SYNTHETIC_NOTICE });
});

// Alternative data: how AI assistants describe each brand, by month (synthetic).
app.get("/v2/labs/category-views/:id/ai-perception", (c) => {
  requireView(c);
  const q = validate(z.object({ brand_ids: brandIds }), c.req.query());
  const brands = (q.brand_ids?.length ? q.brand_ids : [ACCOUNT_BRAND]) as BrandId[];
  return paginate(c, brands.flatMap((b) => aiPerception(b).map(({ wave: _w, ...r }) => ({ brand_id: b, ...r }))));
});

// "Ask" chat: Claude with the same tools as the MCP server. Stateless: the client sends the history.
const chatBody = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(4000) })).min(1).max(40)
    .refine((m) => m.at(-1)!.role === "user", "the last message must be from the user"),
  // An automatic prompt's exact tool call (see server/chat.ts). Its input is validated by the tool itself.
  call: z.object({ name: z.enum(PREFILL_TOOLS), input: z.record(z.string(), z.unknown()) }).optional(),
});
app.post("/v2/labs/category-views/:id/chat", async (c) => {
  requireView(c);
  const body = validate(chatBody, await c.req.json().catch(() => ({})));
  const allowed = takeModelCall(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  return c.json({ ...(await chat(body.messages, body.call)), notice: SYNTHETIC_NOTICE });
});

// Market events used to line up timing: the market calendar, web-found campaigns a person kept,
// and milestones added by hand on the Timeline.
app.get("/v2/labs/category-views/:id/events", (c) => {
  requireView(c);
  const q = validate(z.object({ include_hidden: z.enum(["true", "false"]).default("false") }), c.req.query());
  return paginate(c, events(undefined, undefined, { includeHidden: q.include_hidden === "true" }).map(({ wave: _w, ...e }) => e));
});

const optionalText = (max: number) => z.string().trim().max(max).optional();
// Links a person adds or corrects (web pages only).
const link = z.string().trim().max(300).url().refine((u) => /^https?:\/\//i.test(u), "must be a web link (http or https)");
// A correction to what's written about a campaign: its name, details or links. Something must change.
const textEdit = {
  label: z.string().trim().min(1, "a campaign needs a name").max(LABEL_MAX).optional(),
  detail: z.string().trim().max(500).nullable().optional(),
};
const milestoneBody = z.object({
  brand_id: brandEnum,
  period: z.string().regex(/^\d{4}-\d{2}(-01)?$/, "must be a survey month, YYYY-MM"),
  kind: z.enum(EVENT_KINDS),
  label: z.string().trim().min(1, "a milestone needs a name").max(LABEL_MAX),
  detail: optionalText(500),
  dates: optionalText(60),
  retailer: optionalText(80),
});
app.post("/v2/labs/category-views/:id/events", async (c) => {
  requireView(c);
  const body = validate(milestoneBody, await c.req.json().catch(() => ({})));
  const allowed = takeMilestoneEdit(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  const { wave: _w, ...e } = addMilestone(body);
  return c.json(e, 201);
});
// Correct any event's name, details or links, and/or take a market calendar event or a hand-added
// milestone off the timeline (hidden), or put it back.
const eventPatch = z
  .object({ hidden: z.boolean().optional(), ...textEdit, sources: z.array(link).max(8).optional() })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "send hidden, label, detail or sources" });
app.patch("/v2/labs/category-views/:id/events/:eventId", async (c) => {
  requireView(c);
  const id = validate(z.coerce.number().int().positive(), c.req.param("eventId"));
  const { hidden, ...edit } = validate(eventPatch, await c.req.json().catch(() => ({})));
  const allowed = takeMilestoneEdit(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  // Hiding first: it's what can be refused (a web campaign), so a refusal changes nothing.
  let e = hidden !== undefined ? setHidden(id, hidden) : undefined;
  if (Object.values(edit).some((v) => v !== undefined)) e = editEvent(id, edit);
  const { wave: _w, ...out } = e!;
  return c.json(out);
});
app.delete("/v2/labs/category-views/:id/events/:eventId", (c) => {
  requireView(c);
  const id = validate(z.coerce.number().int().positive(), c.req.param("eventId"));
  const allowed = takeMilestoneEdit(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  const { wave: _w, ...e } = deleteMilestone(id);
  return c.json(e);
});

// Campaign finder: web search for a brand's promotions and campaigns, reviewed before they reach the timeline.
app.get("/v2/labs/category-views/:id/campaign-suggestions", (c) => {
  requireView(c);
  const q = validate(z.object({ status: z.enum(["pending", "kept", "dismissed"]).optional() }), c.req.query());
  return paginate(c, listSuggestions(q.status));
});
// A survey month, YYYY-MM.
const surveyMonth = z.string().regex(/^\d{4}-\d{2}$/, "must be a month, YYYY-MM").refine((m) => WAVES.includes(`${m}-01`), "must be a survey month");
const findBody = z
  .object({ brand_id: brandEnum, keywords: z.string().trim().max(80).optional(), from: surveyMonth.optional(), to: surveyMonth.optional() })
  .refine((b) => !b.from || !b.to || b.from <= b.to, { message: "from must be on or before to", path: ["from"] });
app.post("/v2/labs/category-views/:id/campaign-suggestions/search", async (c) => {
  requireView(c);
  const body = validate(findBody, await c.req.json().catch(() => ({})));
  if (!process.env.OPENROUTER_API_KEY) throw new ApiError(503, "web_search_unavailable", "Finding campaigns needs web search: set OPENROUTER_API_KEY and restart the API.");
  const model = takeModelCall(visitor(c));
  if (!model.ok) throw new ApiError(429, "rate_limited", model.reason);
  const web = takeWebSearch(SEARCHES_PER_FIND); // find + verify
  if (!web.ok) throw new ApiError(429, "rate_limited", web.reason);
  const { brand_id, ...opts } = body;
  return c.json({ ...(await findCampaigns(brand_id, opts)), notice: "Found and checked by web search. Check the sources before keeping it." });
});
app.post("/v2/labs/category-views/:id/campaign-suggestions/:sid/:action{keep|dismiss}", async (c) => {
  requireView(c);
  const id = validate(z.coerce.number().int().positive(), c.req.param("sid"));
  const body = validate(z.object({ links: z.array(link).max(3).default([]) }), await c.req.json().catch(() => ({})));
  const allowed = takeCampaignEdit(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  return c.json(reviewSuggestion(id, c.req.param("action") as "keep" | "dismiss", body.links));
});

// Correct a find's name, details or links (a kept one's timeline event changes too).
const findEdit = z
  .object({ ...textEdit, sources: z.array(link).min(1, "keep at least one link").max(8).optional() })
  .refine((b) => b.label !== undefined || b.detail !== undefined || b.sources !== undefined, { message: "send label, detail or sources" });
app.patch("/v2/labs/category-views/:id/campaign-suggestions/:sid", async (c) => {
  requireView(c);
  const id = validate(z.coerce.number().int().positive(), c.req.param("sid"));
  const body = validate(findEdit, await c.req.json().catch(() => ({})));
  const allowed = takeCampaignEdit(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  return c.json(editSuggestion(id, body));
});

// Remove a find for good (and its timeline event, if kept), so a later search can find it again.
app.delete("/v2/labs/category-views/:id/campaign-suggestions/:sid", (c) => {
  requireView(c);
  const id = validate(z.coerce.number().int().positive(), c.req.param("sid"));
  const allowed = takeCampaignEdit(visitor(c));
  if (!allowed.ok) throw new ApiError(429, "rate_limited", allowed.reason);
  return c.json(removeSuggestion(id));
});

app.notFound((c) => c.json(new ApiError(404, "not_found", `No route for ${c.req.method} ${c.req.path}`).toBody(), 404));

app.onError((err, c) => {
  if (err instanceof ApiError) return c.json(err.toBody(), err.status);
  console.error(err);
  return c.json(new ApiError(500, null, "Internal server error").toBody(), 500);
});
