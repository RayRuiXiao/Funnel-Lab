# Architecture

Two parts: **what this prototype is** and **how it could work at production scale**. The second part is a proposal; where it refers to Tracksuit's own stack it only uses public API docs or reported details, and says so.

## 1. What's built

```mermaid
flowchart LR
  subgraph Browser
    UI["React dashboard<br/>Funnel · Conversion · Statements · Category"]
    ASK["Ask AI<br/>floating / docked"]
  end
  subgraph "API server (Hono, Node 22)"
    V2["/v2/category-views/…<br/>Tracksuit API v2 shape"]
    LABS["/v2/labs/…<br/>reliability · diagnosis · chat · boost leads"]
    TOOLS["Tool registry<br/>server/tools.ts"]
    STATS["Query + stats layer<br/>metrics.ts · lib/stats.ts"]
  end
  DB[("SQLite<br/>respondent-level rows")]
  LLM["Model provider<br/>OpenRouter (DeepSeek default) · Anthropic"]
  MCPC["Claude Desktop / Code"]
  MCP["MCP server (stdio)<br/>server/mcp.ts"]

  UI --> V2 & LABS
  ASK --> LABS
  LABS --> TOOLS
  V2 & TOOLS --> STATS --> DB
  LABS -- "chat · summaries" --> LLM
  MCPC --> MCP --> TOOLS
```

### Layers

| Layer | Files | Job |
|---|---|---|
| Domain | `lib/domain.ts` | One category view, 11 brands, 5 funnel metrics, demographic dimensions, 24 monthly waves (the dashboard shows the latest 12), with v2 names throughout. |
| Statistics | `lib/stats.ts` | Kish effective sample size, Wilson intervals, two-proportion z-test, minimum detectable change, and the RELIABLE / DIRECTIONAL / INSUFFICIENT thresholds. Pure functions with unit tests. |
| Data | `server/db.ts`, `server/seed.ts` | SQLite via Node's built-in `node:sqlite`. About 15,400 synthetic respondents over two years, raked to census-style targets: the latest year with a planted story and decoys, the year before calm and drawn from its own random streams, so adding it changed none of the latest year's numbers. |
| Query | `server/metrics.ts` | Weighted aggregates computed from respondent rows at request time: windows, filters, funnel, conversion, statements, profile, segment changes. |
| API | `server/app.ts` | v2-shaped routes, zod validation, the `{code, message, error_code}` error envelope, and HMAC-signed `next_token` cursors bound to the query. |
| Features | `reliability.ts`, `diagnose.ts` | The reliability fixer and root-cause diagnosis. Both are deterministic; the LLM never decides anything. |
| AI surfaces | `tools.ts`, `mcp.ts`, `chat.ts` | One tool registry, exposed over MCP and through the in-app chat. |
| Client | `client/src` | React 18, Tailwind v4 and hash routing. One shared view state across pages: filters, brands, the snapshot pages' date range, and the Timeline's span and rolling average (kept apart, so one never turns into the other). Comparison keeps its own period ("Last 3/6 months" against the months before): it doesn't use or change the Date range, an Ask AI link carries it as `?months=N`, and the page tells Ask AI what it compares. |

### Request flow: "why did consideration drop?"

1. **Is the move real?** Two-proportion test between two periods that don't overlap, each as long as the period on screen (3 months by default): a date range against the same months just before it, or two points on the Timeline. Periods that overlap share respondents, so they're never compared. Near the survey's first month a period has only the months there are.
2. **Where in the funnel?** Awareness vs conversion from awareness.
3. **Who moved?** Shift-share contribution for each demographic slice.
4. **Where is it concentrated?** The top two dimensions that actually narrow the base, with reliability attached.
5. **Which belief moved with it?** Each statement's change × its lift on the metric.
6. **Who gained?** Competitors, overall and inside the segment.
7. **What do outside signals show?** AI-assistant perception and events (the market calendar, the team's milestones and kept web finds), used to line up timing.
8. **Ranked, falsifiable hypotheses,** each with a way to confirm it. Decoy events are named and ruled out.

Only after that does a model write a summary, and only from that evidence. If the change isn't significant, step 1 returns "most likely noise" and nothing else.

### Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| **Compute from respondent rows at request time** | Any filter combination gets an honest base, interval and test, with no pre-built cube to fall out of date. | Doesn't scale as is (see §2). Measured locally on ~15,400 respondents, nothing cached: stacked-filter funnel ~2 ms, a 12-month trend of 3-month averages ~120 ms (of 12-month averages ~470 ms), full diagnosis ~510 ms. Start-up warming caches the default pages' aggregates, then the Timeline's 6- and 12-month averages (about 2 s in all). |
| **Match Tracksuit's API v2 contract** | The client is written the way a customer would integrate; extensions live under `/v2/labs` so the contract stays clean. | Two extra fields (`precision`, `sample.size`) that the real API doesn't expose. They're labelled. |
| **Statistics decide, the LLM narrates** | A confident wrong cause is worse than no answer. Deterministic steps are testable; the narrative can't introduce facts. | Less flexible than letting the model explore freely. |
| **Reliability travels with every number** | The model can't drop the caveat because it never gets a number without one. | Bigger tool payloads. |
| **One tool registry for MCP and chat** | Same behaviour everywhere; fixes land once. | Tools have to fit both surfaces' constraints (for example, the boost needs a human gate in chat). |
| **Human in the loop for anything commercial** | In chat, a boost is only proposed and the user clicks to send it. Over MCP, the client asks for approval on every call. | One extra click. |
| **Node, not Deno** | Fastest path here. The layout mirrors a Deno workspace (`server/ client/ lib/`). | Not Tracksuit's runtime; porting means changing imports and SQLite bindings. |
| **Provider-neutral model layer** (`server/llm.ts`) | OpenRouter gives one key for many models, so a cheap default (DeepSeek) keeps a hosted demo affordable, and Anthropic stays one setting away. | Two tool loops to maintain: the Anthropic SDK runner and a small OpenAI-style loop for OpenRouter. Both are tested against scripted APIs. |
| **SQLite** | No setup, real SQL, deterministic tests. | Single node, not an analytical warehouse. |

### Testing

58 tests, run by CI on every PR (`npm run check`):

| Area | What's covered |
|---|---|
| Statistics | Unit tests. |
| API contract | Shape, pagination, tampered tokens, and the error envelope for bad filters, smoothing and periods. |
| Behaviour | Reliability bands and fixes; diagnosis finds the planted cause, rules out the decoy and refuses to explain noise. |
| Tools and MCP | Over an in-memory transport. |
| Chat loop | Against a scripted fake API: the schemas, tool results fed back, refusal, missing credentials, and the boost needing confirmation. |

UI changes are also checked in a real browser before each PR. That's how the scroll-effect crash and the silent empty-chart failures were found.

## 2. At production scale (proposal)

What changes when there are hundreds of category views, many markets and monthly waves of real fieldwork:

```mermaid
flowchart LR
  FIELD["Survey fieldwork<br/>panel providers"] --> RAW[("Raw responses")]
  RAW --> QC["Quality checks<br/>speeders, straight-liners, attention"]
  QC --> WEIGHT["Monthly wave job (container)<br/>raking to census targets"]
  WEIGHT --> WH[("Warehouse<br/>respondent-level, weighted")]
  WH --> AGG["Pre-aggregation<br/>common cuts per wave"]
  AGG --> CACHE[("Cache<br/>view × wave × filters")]
  AIP["AI-perception collector<br/>prompts × models × brands"] --> WH
  API["API (serverless)<br/>v2 + AI tools"] --> CACHE
  API -. "rare stacked cuts" .-> WH
  API --> LLM["LLM layer<br/>narration · chat · evals"]
  MCPR["Remote MCP<br/>OAuth per user"] --> API
```

| Concern | Approach | Why |
|---|---|---|
| **Storage** | Respondent-level, weighted rows in a columnar warehouse. Snowflake is reportedly in Tracksuit's stack. | Stacked filters need row-level data; a columnar store makes the group-bys cheap. |
| **Monthly compute** | One containerised batch job per wave: quality checks → raking → derived metrics → pre-aggregates. | Weighting is a whole-wave job, so a batch fits naturally. It's idempotent and can be re-run if a wave is corrected. |
| **Read path** | Pre-aggregate the cuts most people use (total, single demographics, standard windows). Stacked cuts fall through to the warehouse with a cost cap. | Most traffic is a small set of cuts; the long tail stays exact. |
| **Caching** | Key by `category_view × wave × smoothing × filters × metrics`. Data only changes when a wave is published, so invalidate on publish instead of using a TTL. | Simple and correct: no stale numbers, almost all hits. |
| **API** | Serverless handlers behind a gateway (v1 ran on API Gateway + a Lambda authorizer), with per-key auth and rate limits. | Spiky, read-heavy traffic. |
| **Reliability as data** | The indicator, base and interval are computed in the same aggregate as the value and stored alongside it. | Every consumer (dashboard, API, AI) gets the caveat for free. |
| **AI perception** | A scheduled collector asks a fixed prompt set across models and brands, then stores mention rate, sentiment and associations by wave. | Gives the "side by side" roadmap item a time series, so it can be used as evidence. |
| **LLM layer** | The model only gets computed evidence. Every answer must cite tool results. Evals run on a fixed set of real questions (with planted-cause and noise cases), a refusal fallback is in place, and cost and latency are tracked per answer. | Trust is the product: one confident wrong answer costs more than many slow right ones. |
| **MCP** | A remote MCP server with OAuth per user, scoped to their category views and reusing the same tool registry. Write actions (boosts) need explicit approval and are audited. | Meets customers in Claude and their other tools, without giving away data access. |
| **Observability** | Per-wave job metrics, cache hit rate, per-tool latency, and LLM traces linked to the tool calls behind each answer. | You need to debug "why did the AI say that?" quickly. |

### What I'd build next

1. **An eval set for diagnosis.** Generate many seeded stories (real cause plus decoys, and noise) and score the engine and the narrative against them. That turns "it found the cause" from one example into a measured rate.
2. **Server-side caching** keyed as above, with a wave-publish hook.
3. **Streamed chat answers** with the tool calls shown as they happen.
4. **Coach's Notes from diagnosis.** Run the engine on every significant move when a wave publishes, and surface the top hypothesis as a note with its "how to confirm" step.
