# API reference

Every endpoint the server exposes, with its parameters, a real response and its errors. All examples come from the seeded data (`npm run seed`), so you'll get the same numbers.

- **Base URL:** `http://localhost:8787` (change it with `API_PORT`).
- **Two groups of endpoints:**
  - `/v2/category-views/...` follows the shape of Tracksuit's public API v2 (sources in [`RESEARCH.md`](RESEARCH.md)).
  - `/v2/labs/...` holds this project's own additions, kept separate so the v2-shaped part stays clean.
- **Code:** routes are in [`server/app.ts`](../server/app.ts) and the queries in [`server/metrics.ts`](../server/metrics.ts). Contract tests are in [`server/app.test.ts`](../server/app.test.ts).

## Watching it run

`npm run dev` logs one line per request to the API terminal, with its status and how long it took:

```
<-- GET /v2/labs/category-views/cv_new_cars_nz/diagnosis?narrate=false
--> GET /v2/labs/category-views/cv_new_cars_nz/diagnosis?narrate=false 200 268ms
```

The dashboard also calls these endpoints, so the browser's Network tab shows the same requests from the client side.

## Conventions

| Topic | Rule |
|---|---|
| **IDs** | The category view is `cv_new_cars_nz`. Brand ids are lower case with hyphens: `tesla`, `toyota`, `honda`, `kia`, `mercedes-benz`, `bmw`, `audi`, `porsche`, `byd`, `mg`, `jaecoo`. |
| **Periods** | `start_period` / `end_period` are the first day of a month, `YYYY-MM-01`. The data covers `2025-12-01` to `2026-11-01`. |
| **Smoothing** | Rolling window: `1mo` … `12mo`, or `1y`. Default `3mo`. The dashboard's Date range (one figure over, say, Jun – Nov 2026) is `end_period=2026-11-01` with `smoothing` = the months in the range (`6mo`); the Timeline's rolling average is `smoothing` over its months. Near the first month a window covers only the months there are (`2025-12-01` with `3mo` is December alone). |
| **Arrays in the query string** | JSON, URL-encoded: `brand_ids=["byd"]` is sent as `brand_ids=%5B%22byd%22%5D`. |
| **Filters** | `filters=["Dimension:Value", …]`. The same dimension means OR (`Age:18 to 24 years`, `Age:25 to 34 years`). Different dimensions mean AND. Valid values are listed under `dimensions` in the category view's metadata. |
| **Pagination** | List endpoints return `{ items, next_token, notice }`. To get the next page, send `next_token` back unchanged. It only works with the same query, and it's signed, so an edited one is rejected. `page_size` is 1–1000 (default 1000). |
| **Reliability** | Every value carries `sample.indicator`: `RELIABLE` (200+ people), `DIRECTIONAL` (100–199) or `INSUFFICIENT` (under 100). `minimum_indicator` hides weaker points (default `DIRECTIONAL`). |
| **Extra fields** | Points also have `precision` (`n_eff`, `ci`, `moe`) and `sample.size`. The real v2 API doesn't return these; the reliability features need them. |
| **Auth** | Off by default. Set `FUNNEL_LAB_API_KEY` and every `/v2/*` request then needs `Authorization: Bearer <key>`. |
| **Notice** | Responses include `notice`, saying the data is synthetic. |

## Errors

Every error uses the same envelope:

```json
{ "code": "400", "message": "smoothing must be 1mo–12mo or 1y, got \"13\"", "error_code": "invalid_smoothing_value" }
```

| Status | `error_code` | When |
|---|---|---|
| 400 | `invalid_filter_string` | A filter isn't `Dimension:Value`, or isn't a dimension in this view. |
| 400 | `invalid_smoothing_value` | `smoothing` isn't `1mo`–`12mo` or `1y`. |
| 400 | `invalid_next_token` | `next_token` was edited or truncated. |
| 400 | `next_token_mismatch` | `next_token` came from a different query. |
| 400 | `bad_request` | A period isn't `YYYY-MM-01`, or `profile` was sent `filters`. |
| 401 | `unauthorized` | An API key is configured and the request didn't send it. |
| 404 | `category_view_not_found` | Unknown category view id. |
| 404 | `not_found` | No such route. |
| 404 | `event_not_found` / `suggestion_not_found` | No event or campaign suggestion with that id. |
| 409 | `logged_event` / `web_event` / `already_reviewed` | Deleting a market calendar event (take it off the timeline instead), hiding a kept web campaign (delete it instead), or reviewing a campaign suggestion twice. |
| 422 | `validation_failed` | A missing or invalid parameter (the message says which). |
| 429 | `rate_limited` | Too many assistant answers, summaries, boost requests, campaign reviews or milestone changes (see the limits below). |
| 502 | `llm_unavailable` | The model provider returned an error, is unreachable, or is out of credits. |
| 503 | `llm_not_configured` / `llm_disabled` | No model credentials, or the assistant was turned off. |
| 500 | `null` | A bug. The server logs the stack trace. |

---

## v2-shaped endpoints

### `GET /v2/category-views`

The category views your key can see.

```bash
curl "localhost:8787/v2/category-views"
```

```json
{ "items": [{ "id": "cv_new_cars_nz",
    "brand": { "id": "tesla", "name": "Tesla" },
    "category": { "id": "new-cars", "name": "New cars" },
    "geography": { "id": "nz", "name": "New Zealand" } }],
  "next_token": null }
```

### `GET /v2/category-views/{id}`

Metadata: `brands`, `metrics`, `conversion_metrics`, `statement_metrics`, `statement_funnel_metrics` and `dimensions`. **Read this first:** it lists every valid id and filter value.

### `GET /v2/category-views/{id}/funnel`

Funnel metrics over time.

| Parameter | Required | Notes |
|---|---|---|
| `start_period`, `end_period` | yes | One point per month in the range. |
| `metrics` | no | `PROMPTED_AWARENESS`, `CONSIDERATION`, `INVESTIGATION`, `USAGE`, `PREFERENCE`. Default: all five. |
| `brand_ids`, `filters`, `smoothing`, `minimum_indicator` | no | See [Conventions](#conventions). |

```bash
curl -G "localhost:8787/v2/category-views/cv_new_cars_nz/funnel" \
  --data-urlencode "start_period=2026-11-01" --data-urlencode "end_period=2026-11-01" \
  --data-urlencode 'metrics=["CONSIDERATION"]' --data-urlencode 'brand_ids=["tesla"]' \
  --data-urlencode 'filters=["Gender:Female"]'
```

```json
{ "period": "2026-11-01", "brand_id": "tesla", "metric": "CONSIDERATION",
  "value": { "percent": 0.364, "weight": 485.5, "base_weight": 1332.5 },
  "sample": { "indicator": "RELIABLE", "size": 1406 },
  "precision": { "n_eff": 1274.9, "ci": [0.338, 0.391], "moe": 0.026 },
  "change": { "vs_period": "2026-08-01", "diff": -0.065, "p_value": 0.0007, "is_significant": true } }
```

`change` compares against the previous window that doesn't overlap this one (for `3mo`, three months earlier). Overlapping rolling windows share respondents, so testing one against the other would be invalid. With `6mo` ending November 2026 that's December 2025 – May 2026 (the dashboard's Comparison page reads it this way: the last 6 months against the preceding 6). `change` is `null` when that window would start before the first wave, as it does for `12mo`.

### `GET /v2/category-views/{id}/conversion`

The rate from one funnel stage to a later one, for the window ending at `end_period`: each stage to the next (`PROMPTED_AWARENESS-CONSIDERATION`, `CONSIDERATION-INVESTIGATION`, `INVESTIGATION-USAGE`, `USAGE-PREFERENCE`), plus one longer step, `CONSIDERATION-USAGE`. The dashboard's Display menu shows each stage to the next (Recommended ticks all four); with Consideration → Investigation unticked it skips Investigation and shows `CONSIDERATION-USAGE` instead.

```json
{ "metric": "PROMPTED_AWARENESS-CONSIDERATION",
  "value": { "from_weight": 1555.7, "to_weight": 725.3, "base_weight": 2019.0, "conversion_rate": 0.466 },
  "base_sample": { "indicator": "RELIABLE", "size": 1561 },
  "precision": { "n_eff": 1370.2, "ci": [0.44, 0.49], "moe": 0.026 },
  "sample": { "indicator": "RELIABLE", "size": 2019, "n_eff": 1829.5 } }
```

`base_sample` is the people at the earlier stage, the base the rate is measured on; `precision.ci` is the rate's likely range (95% Wilson interval) based on them. The dashboard shows that range when `base_sample` is under 200 people.

### `GET /v2/category-views/{id}/statements`

Brand beliefs ("Is good value for money" …) among people at one funnel stage. The stage is set by `metric`: `PROMPTED_AWARENESS` by default, `WHOLE_CATEGORY`, or any other funnel metric.

```json
{ "statement": "Is good value for money", "metric": "PROMPTED_AWARENESS",
  "value": { "percent": 0.577, "weight": 301.6, "base_weight": 522.8 },
  "sample": { "indicator": "RELIABLE", "size": 532 } }
```

### `GET /v2/category-views/{id}/profile`

Who a brand's funnel is made of, across every demographic slice at once. `metric` is required. `filters` are rejected, because every slice is already returned.

```json
{ "metric": "CONSIDERATION", "demographic": { "name": "Gender", "value": "Female" },
  "value": { "percent": 0.345 }, "is_significant": true,
  "category": { "value": { "percent": 0.269 } },
  "composition": { "brand_share": 0.671, "category_share": 0.66 } }
```

---

## Labs endpoints (this project's additions)

### `GET /v2/labs/category-views/{id}/reliability`

Whether a cut can be trusted and, if it can't, what would fix it. Parameters: `filters`, `metric` (default `CONSIDERATION`), `brand_id` (default the account brand), `end_period`, `smoothing`, and `max_smoothing`: the longest period the page can show (the dashboard's Comparison page sends `6mo`, since it can't compare 12 months yet), so no "use more months" fix goes past it. It's applied before the best three free fixes are picked, so a fix the page can't use never pushes out one it can.

```json
{ "group": "Female · 18 to 24 years · Auckland",
  "sample": { "indicator": "DIRECTIONAL", "size": 107 },
  "value": 0.375, "range": [0.288, 0.471], "smallest_detectable_change": 0.188,
  "plain_language": "Consideration reads 37%, but realistically anywhere from 29% to 47%. …",
  "fixes": [{ "kind": "extend_period", "title": "Use 6 months of data", "cost": "free",
              "result": { "indicator": "RELIABLE", "size": 207 }, "apply": { "smoothing": 6 } }, "…"] }
```

Each fix's `apply` holds the parameters to send next. The last fix offered may be a sample boost.

### `GET /v2/labs/category-views/{id}/competitor-average`

The competitors' average for each period and metric, worked out from respondent rows. Same parameters as [`funnel`](#get-v2category-viewsidfunnel); `brand_ids` sets which brands are shown, and the average covers those except the account brand (default: every competitor). It needs two or more competitors (`422 validation_failed` otherwise). The dashboard's Comparison page uses it for its Competitor Average card.

```json
{ "period": "2026-11-01", "metric": "PROMPTED_AWARENESS", "competitors": ["toyota", "honda", "…"],
  "value": { "percent": 0.817, "weight": 3125.7, "base_weight": 3826.0 },
  "sample": { "indicator": "RELIABLE", "size": 3826 },
  "precision": { "n_eff": 35064, "ci": [0.813, 0.821], "moe": 0.004 },
  "change": { "vs_period": "2026-05-01", "diff": 0.013, "p_value": 0.000004, "is_significant": true } }
```

Each item is shaped like a funnel item without a brand. For every respondent it takes the share of the competitors they're at that stage for (aware of 7 of 10 is 0.7), then averages those shares with the survey weights. That equals the mean of the competitors' percentages. Its spread comes from the same rows, as the variance of a weighted mean, Σw²(x − x̄)² / (Σw)². This accounts for each person answering for every competitor, so the average is tested correctly rather than as if the brands were separate samples. `precision.n_eff` is the sample size a simple random sample would need for the same precision. It can exceed `sample.size`, because each person contributes an answer for every competitor. `ci`, `moe` and `change` are worked out from it exactly as for a brand, and `change` is against the previous window that doesn't overlap, as on `funnel`.

### `POST /v2/labs/category-views/{id}/boost-leads` · `GET` the same path

Requests extra sample for a cut. Nothing is bought: the request goes to a person to confirm. `GET` lists the requests made so far.

```bash
curl -X POST "localhost:8787/v2/labs/category-views/cv_new_cars_nz/boost-leads" \
  -H "content-type: application/json" \
  -d '{"filters":["Age:18 to 24 years","Region:Otago"],"note":"Q1 campaign"}'
```

| Body field | Required | Notes |
|---|---|---|
| `filters` | yes | At least one. |
| `end_period`, `smoothing` | no | The cut to boost. |
| `requested_via` | no | `dashboard` (default), `chat` or `mcp`. |
| `note` | no | Up to 500 characters. |

Returns `201` with the estimate: `extra_completes_low`/`extra_completes_high`, `months` and `status: "new"`.

### `GET /v2/labs/category-views/{id}/diagnosis`

Why a metric moved. Parameters: `metric` (default `CONSIDERATION`), `brand_id`, `end_period`, `filters` and `narrate` (default `true`), plus:

- `smoothing`: months in each period, like the dashboard's rolling average (default `3mo`).
- `from_period`: the last month of the earlier period, to compare two named months as the Timeline does (default: the period just before). The two periods mustn't overlap (`400 overlapping_periods`).

With `narrate=false` you get only the computed evidence, quickly and without calling a model. With `narrate=true` a summary written from that evidence is added. `narrative.source` is `llm` (with the `model` that wrote it) or `template` when no model is configured or the call fails.

| Response field | What it holds |
|---|---|
| `headline` | The change between non-overlapping windows: `from`, `to`, `diff`, `pValue`, `significant`, `mde` and a one-line `verdict`. |
| `funnel_stage` | Whether the move is in awareness (reach) or in conversion. |
| `segments` | Each demographic slice's change and its share of the total move. |
| `concentration` | Where the move is concentrated, with that cut's reliability. |
| `statement_drivers` | Beliefs that moved with the metric. |
| `competitors` | Who gained. |
| `ai_signal`, `events` | Outside signals used to line up timing. |
| `hypotheses` | Ranked explanations, each with its `confidence`, `evidence`, a way to confirm it, and a `plain` version with a next step for the client brand (also when the brand asked about is a competitor). Kinds: `perception`, `competitor`, `campaign` (the brand's own campaign lines up with a rise), `reach`, `noise`, and `unexplained` (a real change nothing on the timeline explains yet: try Find campaigns). When citing an event, the team's own milestones come first, then web finds they kept, then the market calendar. |
| `ruled_out` | Events that were checked and don't explain the move. |
| `narrative` | The written summary. |

When the headline isn't significant, `hypotheses` holds only "most likely noise".

### `POST /v2/labs/category-views/{id}/summary`

The Timeline's Summarize: a few short paragraphs ("What we know") about the trend on screen. As with the diagnosis, the server works out the facts, and here it also writes every factual phrase: a model can only arrange them.

```bash
curl -X POST "localhost:8787/v2/labs/category-views/cv_new_cars_nz/summary" \
  -H "content-type: application/json" \
  -d '{"view":"metric","metric":"CONSIDERATION","start_period":"2025-12-01","end_period":"2026-11-01","smoothing":"3mo","filters":["Region:Auckland"]}'
```

| Body field | Required | Notes |
|---|---|---|
| `view` | yes | `metric` (one metric for the brands shown) or `full_funnel` (every stage for one brand). |
| `metric` | with `view: "metric"` | A funnel metric. |
| `brand_id` | with `view: "full_funnel"` | The brand whose funnel is shown. |
| `brand_ids` | no | For `metric`, the Brands filter (default: every brand): ranks and the competitor average are among these, and your brand is always included. A `full_funnel` is always ranked among every brand, so this is ignored. |
| `start_period`, `end_period` | yes | The chart's first and last month (`YYYY-MM-01`), first before last. |
| `smoothing` | no | The rolling average behind each point (default `3mo`). |
| `filters` | no | `"Dimension:Value"` strings or `{ "name", "value" }` objects, as the query endpoints take them. |

The facts (returned as `facts`) come from the same rolling averages the chart draws:

- **Values and changes:** each line's value in the first and last month, as whole percentages, and its change, which is the exact difference rounded (as the chart's badges show it).
- **Real changes:** a change is **real** when it's significant between windows that don't share months (as the chart's filled badges). When the two windows overlap, `changes_testable` is `false` and nothing is called real.
- **`reliability`:** `reliable`, `early signal` or `too few people`, from the weaker of the two months. `thin_months` names the months resting on under 100 people.
  - With too few people, nothing is called real, and the summary says so without numbers or ranks.
  - Near the survey's start, the first point averages fewer months. On a 12-month Timeline this is often the reason.
- **`no_data`:** the months nobody in the group was surveyed. The summary then says there's nothing to summarise, rather than reading empty months as 0%.
- **Metric:** your rank among the brands at the start and end, the competitor average (two or more competitors), the leader, and the competitors whose change is real. Ranks are shared on a tie ("joint 3rd"). A move in rank is only stated alongside a real change.
- **Full funnel:** each stage's change and rank, compared with the competitor average (your funnel) or with your brand (a competitor's), and the step between stages furthest from that comparison.

The response is `{ paragraphs, source, model?, fallback?, facts }`. `paragraphs` are short, with the key numbers in `**bold**`.

**How a model writes it.** The server writes every factual phrase itself: "your consideration fell 9 points, from 25% to 16%", "a real change", "you're 8th of all 11 brands".
- A model gets the phrases by id and returns text with placeholders like `{yours_move}`; the server fills them in.
- Its text is refused if a sentence has no placeholder, a placeholder is unknown, or the change, whether it's real, or the small-group note is left out.
- It's also refused if anything outside the placeholders could state a fact: a digit, a number word, a month, a brand, a direction ("rose", "fell"), "real", statistics terms, markup or a link.

So a write-up can't state a number, a rank or a real change the facts don't hold. A refused write-up falls back to the template.

**`source`** is `llm` when a model arranged the phrases. Otherwise it's `template`, with `fallback` saying why:
- `no_model`: no key set.
- `limit`: over `MODEL_CALLS_PER_VISITOR_PER_HOUR`, so no model call is made.
- `model_error`: the call failed, or its write-up was refused.

No model is asked when there's no data or too few people, since there's nothing to arrange. Identical facts reuse the last write-up, so a rerun doesn't spend another model call.

**Limits.** Capped at `SUMMARIES_PER_VISITOR_PER_HOUR` (default 120) per visitor (`429 rate_limited`). Only the model calls count towards the assistant limits.

### `GET /v2/labs/category-views/{id}/ai-perception`

How AI assistants describe each brand, by month (synthetic): `mention_rate`, `sentiment` (−1 to 1) and `associations`. Parameter: `brand_ids`.

### `GET /v2/labs/category-views/{id}/events`

Market events (campaigns, pack changes, seasonality) used to line up timing in a diagnosis.

Each event has `source`: `logged` (the market calendar: real campaigns researched for this demo), `web` (found by the campaign finder below and kept by a person) or `manual` (a milestone added on the Timeline); `url` and `sources`, the source pages for web events; and, when known, `retailer` (where it ran), `detail` (what they did) and `dates` (when, as written). Each also has `hidden`: `true` once it's been taken off the timeline. Hidden events are left out unless you pass `include_hidden=true` (Find campaigns › All campaigns does, so they can be added back), and diagnosis and Ask AI ignore them. The Timeline shows the rest as milestone markers; diagnosis and Ask AI line changes up against all of them, citing `manual` first, then `web`, then `logged` when several match, and only call `manual` and `web` ones the team's.

### `POST /v2/labs/category-views/{id}/events`

Adds a milestone by hand, as in Tracksuit ("for yourself, competitors or the category"). It's stored with `source: "manual"`.

```json
{ "brand_id": "byd", "period": "2026-09", "kind": "promotion", "label": "BYD drive-away pricing on the Atto 3", "detail": "At every BYD dealer nationwide." }
```

| Field | Rule |
|---|---|
| `brand_id` | Required. One of the view's brands. |
| `period` | Required. A survey month, `YYYY-MM` (`YYYY-MM-01` also works): `2025-12` to `2026-11`. |
| `kind` | Required. `promotion`, `pricing`, `campaign`, `product` or `seasonality`. |
| `label` | Required. 1–120 characters. |
| `detail`, `dates`, `retailer` | Optional. Up to 500, 60 and 80 characters. |

Returns `201` with the event, in the same shape as the list. An unknown brand, a month outside the survey or a bad field is `422 validation_failed`.

### `DELETE /v2/labs/category-views/{id}/events/{eventId}`

Deletes a milestone added by hand for good, and returns it. A campaign kept from the web comes off the timeline and goes back to the finds (its suggestion is `pending` again, ready to keep again or delete). `logged` events (the market calendar) can't be deleted, only taken off the timeline: `409 logged_event`. An unknown id is `404 event_not_found`.

### `PATCH /v2/labs/category-views/{id}/events/{eventId}`

Body `{ "hidden": true }` takes a market calendar event or a milestone added by hand off the timeline; `{ "hidden": false }` puts it back. Either way it stays listed with `include_hidden=true`. A kept web campaign comes off with `DELETE` instead: `409 web_event`.

The same call corrects any event, from any source: `label` (1–120 characters), `detail` (up to 500, or `null` to clear it) and `sources` (up to 8 web links, the first becoming `url`; repeats of a page are dropped). Only the fields sent change, and `hidden` can go with them. A kept web campaign's suggestion changes with it, and keeps at least one link. Send at least one field. Returns the event. Adding, hiding, editing and deleting share the 60-per-hour cap.

Adding and deleting together are capped at 60 per visitor per hour (`429 rate_limited`).

### `POST /v2/labs/category-views/{id}/campaign-suggestions/search`

Body `{ "brand_id": "honda", "keywords": "win a Prelude", "from": "2026-01", "to": "2026-11" }`. Only `brand_id` is required:

| Field | Rule |
|---|---|
| `brand_id` | Required. One of the view's brands. |
| `keywords` | Optional, up to 80 characters: a model, an offer or a theme. Both find searches are then about these words. |
| `from`, `to` | Optional survey months, `YYYY-MM` (`from` on or before `to`). Only campaigns that started in this window are kept. Default: the whole survey. |

Finds that brand's real campaigns in New Zealand, in three web searches (OpenRouter's web plugin, 10 results each):

1. **Find:** two short, focused searches in parallel. Without keywords, one is for offers and giveaways (e.g. test drive to win) and one for launches, prices and advertising. With keywords, one is for the exact phrase and one for the phrase with the pages that confirm a campaign (terms and conditions, launch news). Each returns candidate campaigns with what, where, when, and their sources. A promotion's terms and conditions page on the brand's NZ site counts as strong evidence, and its dates are used.
2. **Verify:** an independent search that checks each candidate really ran, in a mainstream channel, and collects confirming pages: the brand's own NZ website or NZ social account if possible, otherwise at least 2 independent sites.

A campaign means a model launch, a lasting price change, an offer across a model line or the whole brand (drive-away deals, end-of-year or EOFY sales, finance offers, giveaways), advertising or sponsorship, or a fleet deal. One dealership's deal on one car isn't one. Mainstream means the brand's own NZ channels and authorised dealers, and national media including motoring media; private sellers, marketplaces and overseas sites don't count. The server enforces these rules itself rather than trusting the model.

Returns `{ found, dropped, query }`. `found` lists what the search found: new suggestions (`pending`) and ones found before, shown again as they stand (`pending` or `kept`), rather than hidden as duplicates. Each has `sources` (the brand's official pages first). `dropped` counts what was left out:

| Field | Why it was left out |
|---|---|
| `not_verified` | The verify search couldn't confirm it. |
| `not_a_campaign` | One product only, or only at small or overseas shops. |
| `too_few_sources` | Not trusted: no official brand source (its NZ website, or an NZ social account whose handle names the brand and NZ) and fewer than 2 independent sites. Only pages the searches actually returned count, so made-up links never do. |
| `outside_survey` | It started outside the survey's 12 months, or outside the `from`–`to` window. |
| `unreadable` | The model's item didn't match the expected shape. |

Counts as one assistant call (per-visitor cap) and three web searches (`WEB_SEARCHES_PER_DAY`).

Every search and every click is logged to the server log as one JSON line (`"at": "campaign-finder"`): the query, the pages the search returned, how many items the model wrote, and finally what was kept and why each other find was dropped. That tells a search miss (the right pages never came back) from a model miss (it saw them and judged nothing qualified). Returns `503 web_search_unavailable` without `OPENROUTER_API_KEY`.

### `GET /v2/labs/category-views/{id}/campaign-suggestions`

Paginated suggestions. `status=pending|kept|dismissed` filters them.

### `POST /v2/labs/category-views/{id}/campaign-suggestions/{sid}/keep` · `…/dismiss`

Keep copies the suggestion into events (`source: "web"`, with its retailer, detail, dates and links), so it shows on the Timeline and in "why" answers. Keep takes an optional body `{ "links": ["https://www.instagram.com/p/…"] }`: up to 3 web links a person adds, for pages web search can't reach (such as the brand's Instagram post). They're added after the found sources, without repeats. Dismiss hides it (and, since the record stays, stops the same find coming back). Each suggestion can be reviewed once (`409 already_reviewed` after that). Capped at 60 reviews per visitor per hour. Nothing found on the web reaches the timeline without this step, and the dashboard shows unkept finds only in Find campaigns, never on the chart.

### `PATCH /v2/labs/category-views/{id}/campaign-suggestions/{sid}`

Corrects what the search wrote, kept or not: `label` (1–120 characters), `detail` (up to 500, or `null`) and `sources` (1–8 web links, the first becoming `url`; repeats of a page are dropped). Only the fields sent change. If it's kept, its timeline event changes too. A later search still recognises it by the name it was found under, so it comes back as edited rather than as a second copy. Returns the suggestion. Shares the 60-per-hour cap with keep and dismiss. An unknown id is `404 suggestion_not_found`.

### `DELETE /v2/labs/category-views/{id}/campaign-suggestions/{sid}`

Removes a suggestion for good, kept or not, and returns it. If it was kept, its timeline event goes too. Unlike dismiss nothing stays behind, so a later search can find it again. Shares the 60-per-hour cap with keep and dismiss. An unknown id is `404 suggestion_not_found`.

Suggestions and events live in the SQLite database (`data/funnel-lab.db`): permanent on your own machine until you re-seed. On the hosted demo they last until the next deploy or restart (see [DEPLOY.md](DEPLOY.md)).

### `POST /v2/labs/category-views/{id}/chat`

The Ask AI assistant. It's stateless, so the client sends the whole conversation each time.

```json
{ "messages": [{ "role": "user", "content": "Why did our consideration drop?" }] }
```

Automatic prompts (a "Why?" button, a suggested question) also send `call`: the exact tool call the question needs, made with the settings on screen, e.g. `{ "name": "diagnose_change", "input": { "brand_id": "byd", "from_period": "2026-02-01", "end_period": "2026-11-01", … } }`. Allowed names: `diagnose_change`, `check_reliability`, `get_statements` and `get_ai_perception`. The server runs it once and hands the model the result, so the answer is about exactly what was clicked. The model is then offered only what can add to it: `search_web` after a diagnosis, nothing after the others. Typed questions leave the model to choose its tools.

| Rule | Limit |
|---|---|
| Messages | 1–40. The last one must be from the user. |
| `content` | 1–4,000 characters. |

The response is `{ reply, tool_calls, pending_boost, model }`:

| Field | What it holds |
|---|---|
| `tool_calls` | Each tool the model ran: `name`, `title`, `input` and `ok`. |
| `pending_boost` | A boost the model proposed. It isn't sent until the user confirms (see `boost-leads`). |
| `views` | Up to three dashboard views behind the answer, worked out from the tools it used: `{ page, label, metric?, filters, brand?, end_period?, smoothing?, months? }` (the period only when it isn't the default; `1y` reads as `12mo`). A trend or a "why" opens the Timeline when its `smoothing` is one of the Timeline's rolling averages (`1mo`, `3mo`, `6mo`, `12mo`); any other length opens the Funnel overview with that date range. A "why" about the latest 3 or 6 months against the same number of months just before (a Why? from the Comparison page, or the default diagnosis) also gets a `funnel/comparison` view. Its period is `months`, which the dashboard opens as `?months=N`, leaving the Date range alone. The chat shows them as "Open …" buttons, which open exactly that view. |

The tools are the same ones the MCP server exposes ([`server/tools.ts`](../server/tools.ts)), plus one chat-only tool:

- **`search_web`**: recent real-world news through OpenRouter's web plugin (about 1 US cent a search). It needs `OPENROUTER_API_KEY`.
- **When it runs:** the model calls it when outside context could explain a change, at most twice per answer and up to `WEB_SEARCHES_PER_DAY` per server.
- **How results are used:** they appear as a separate "Outside context" part of the answer, with links, labelled unverified. They never change a survey number or the ranked causes.
- **MCP:** it isn't offered there, because clients such as Claude have their own web search.

## Environment variables

Put these in `.env` (copy [`.env.example`](../.env.example)). It's gitignored, and the API loads it on start.

| Variable | Default | Effect |
|---|---|---|
| `API_PORT` / `PORT` | `8787` | API port. `API_PORT` wins; hosts set `PORT`. The dashboard's dev proxy follows `API_PORT`. |
| `WEB_PORT` | `5173` | Dashboard port. |
| `OPENROUTER_API_KEY` | none | Turns on the chat and the written summaries (diagnosis, Timeline), via OpenRouter. |
| `OPENROUTER_MODEL` | `deepseek/deepseek-v4.1-flash-1017` | Any OpenRouter model id that supports tool calling. |
| `ANTHROPIC_API_KEY` | none | The same features via Anthropic directly (`claude-opus-5-5`). |
| `LLM_PROVIDER` | automatic | `openrouter` or `anthropic`. Automatic picks OpenRouter when its key is set. |
| `FUNNEL_LAB_DISABLE_LLM` | unset | `1` turns the assistant off (chat returns `503 llm_disabled`). |
| `FUNNEL_LAB_API_KEY` | unset | Requires a bearer token on every `/v2/*` request. |
| `FUNNEL_LAB_TOKEN_SECRET` | dev value | Signs `next_token`. Set your own anywhere that isn't your machine. |
| `ALLOWED_ORIGINS` | unset | Comma-separated origins of *other* websites allowed to call the API from a browser (CORS). The built-in dashboard is served from the same address and doesn't need it. |
| `MODEL_CALLS_PER_VISITOR_PER_HOUR` | `30` | Assistant answers and written summaries per visitor (by IP). Over it, chat returns `429`, and diagnosis and the Timeline summary use their templates. |
| `MODEL_CALLS_PER_DAY` | `300` | The same, for the whole server. |
| `BOOSTS_PER_VISITOR_PER_HOUR` | `10` | Boost requests per visitor. |
| `SUMMARIES_PER_VISITOR_PER_HOUR` | `120` | Timeline summaries per visitor (their model calls also count as assistant answers). |
| `WEB_SEARCHES_PER_DAY` | `100` | Web searches for the whole server per day (Ask AI only). |

`GET /healthz` returns `{ "ok": true }` for a host's health check. Deployment steps are in [`DEPLOY.md`](DEPLOY.md).
