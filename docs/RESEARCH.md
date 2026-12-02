# Research notes: what Tracksuit has, what's planned, what's new here

Collected 2 Dec 2026 from public sources. Quotes are kept short; follow the links for detail.

## Sources

| # | Source | What it told us |
|---|---|---|
| S1 | [Job ad: Senior Full Stack Engineer](https://www.gotracksuit.com/au/careers/job/de9c5173-1ff3-46c8-8619-1cc03f47bdc2) | TypeScript stack, containerised + serverless; AI-native team; work on "AI experiences", data "beyond the dashboard … AI assistants", and "decision engines … behind accurate, trusted survey data" |
| S2 | [Tracksuit In Action demo video](https://youtu.be/ZVnT4iUtBng) | Funnel, Timeline, Conversion, Statements and Category Profile screens; Coach's Notes (beta); filter rule: one demographic group at a time |
| S3 | [What's next (reveal Jan 2027)](https://www.gotracksuit.com/whats-next) | (1) survey + "what AI models say about it, side by side"; (2) benchmarks + clear next steps; (3) "bring your data into Claude and the tools you already use" |
| S4 | [v1 API OpenAPI spec](https://api.gotracksuit.com/v1/api-docs/) | v1: `accountBrandId`, `waveStartDate`/`waveEndDate`, `demographicFilter`, `FunnelQuestionType`, `sampleSizeQuality` (STRONG/INDICATIVE/INSUFFICIENT), `percentage`, `population`, `weight`, `baseWeight`; AWS API Gateway + Lambda authorizer |
| S5 | [v1 → v2 endpoint mapping](https://help.gotracksuit.com/en/articles/15946106-api-v1-to-v2-endpoint-mapping) | v2 is built around **category views** (`/v2/category-views/{id}/…`), snake_case, `start_period`/`end_period`, `filters=["Age:18 to 24 years"]`, `smoothing`, `brand_ids`, `metrics`, cursor pagination |
| S6 | [How to migrate to the latest API](https://help.gotracksuit.com/en/articles/15946180-how-to-migrate-to-tracksuit-s-latest-api) | v1 **no-maintenance from 1 Nov 2026**; v2 adds statements, media consumption, profile, conversion, and "cross-demographic filtering and custom rolling averages (1–12 months)" |
| S7 | [v2 breaking changes](https://help.gotracksuit.com/en/articles/15946271-what-s-changing-in-v2-breaking-changes) | Reliability indicator replaces `sampleSizeQuality`; raw counts removed; uniform error envelope `code` / `message` / `error_code` |
| S8 | [API data dictionary](https://help.gotracksuit.com/en/articles/15066382-tracksuit-api-data-dictionary-metrics-fields) | `value.percent`, `value.weight`, `value.base_weight`, `sample.indicator` (RELIABLE 200+, DIRECTIONAL 100–200, INSUFFICIENT under 100), `minimum_indicator` (default DIRECTIONAL), conversion `from_weight`/`to_weight`/`conversion_rate`, statements gated by `metric` (default PROMPTED_AWARENESS, or WHOLE_CATEGORY), profile `demographic`, `is_significant`, `category` |
| S9 | [How to filter by demographics](https://help.gotracksuit.com/en/articles/15942834-how-to-filter-by-demographics) | Same type = OR, different types = AND; values come from metadata `dimensions` (`{"name":"Age","value":"18 to 24 years"}`) |
| S10 | [Pagination](https://help.gotracksuit.com/en/?q=pagination) / [Errors](https://help.gotracksuit.com/en/?q=How+to+handle+API+errors) | `{ "items": [...], "next_token": … }`, `page_size` 1–1000; error codes such as `invalid_filter_string`, `invalid_smoothing_value`, `validation_failed` |
| S11 | [Sample size indicators](https://help.gotracksuit.com/en/articles/11641167-how-do-tracksuit-s-sample-size-indicators-work) | Dashboard shows no badge / "Indicative" / "Insufficient"; remedy: add demographics or extend the date range |
| S12 | [Statistical significance](https://help.gotracksuit.com/en/articles/11641528-what-is-statistical-significance) · [Margin of error](https://help.gotracksuit.com/en/articles/11641827-what-s-the-confidence-level-and-margin-of-error) · [3-month rolling](https://help.gotracksuit.com/en/articles/11641320-why-does-tracksuit-use-a-3-month-rolling-average) | 95% confidence; national MoE ±3.9% (±3.1% US); "if you've purchased extra sample, your margin of error will be even smaller"; green/red arrows only for significant moves |
| S13 | [How do I use Ask AI?](https://help.gotracksuit.com/en/?q=Ask+AI) | Native in-dashboard chat (v1). Can't: "Determine the exact cause of changes in the data", access conversion drivers |

## Feature map

| Feature | Exists today | Planned (S3) | This demo adds |
|---|---|---|---|
| Funnel, Timeline, Conversion, Statements, Profile | ✅ dashboard (S2) + v2 API (S5) | – | Rebuilt on a v2-shaped API |
| Reliability indicator | ✅ (S8, S11) | – | **Fixer**: why it's weak + what would make it reliable (wider date range / broader filter / boost), with honest ranges |
| Stacked demographic filters | ✅ API v2 only (S6); dashboard = one group (S2) | – | Stacked filters in the dashboard, made safe by the fixer |
| Extra sample | ✅ sold (S12), via account team | – | Feasibility estimate → **lead** to the Brand Champion, not a checkout |
| Ask AI chat | ✅ v1 (S13), can't explain causes | Answers anywhere (S3 #3) | Chat that **explains "why"**, refuses thin cuts, asks before acting, shows its tool calls |
| AI-model perception | ❌ | ✅ side by side (S3 #1) | AI signal used as **evidence and early warning** inside the diagnosis |
| Next steps | Coach's Notes (beta) | ✅ (S3 #2) | Ranked, falsifiable hypotheses + "how to confirm" |
| MCP / Claude | ❌ (API docs suggest the OpenAPI spec for AI tools) | ✅ (S3 #3) | MCP server where **reliability travels with every answer** |
