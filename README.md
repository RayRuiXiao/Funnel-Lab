# Funnel Lab — a Tracksuit-style brand tracking prototype

> **All data is synthetic.** Brand names are used for illustration only. No number in this repo is a real survey result.

**Scenario:** Tesla tracks its position in the *New Zealand new-car market* against traditional brands (Toyota, Honda, Kia, Mercedes-Benz, BMW, Audi, Porsche) and newer Chinese-owned brands (BYD, MG, Jaecoo). The survey numbers are synthetic; the campaigns on the timeline are real, sourced NZ activity from the past year.

## Live

**https://funnel-lab.onrender.com/** (free hosting: the first visit after a quiet spell can take up to a minute while it wakes up).

**Funnel.** Tesla's funnel for the last three months. Arrows appear only for statistically significant changes, and "Why?" asks the assistant what drove one.

<img src="docs/screenshots/funnel-overview.jpg" alt="Funnel overview: Tesla's awareness, consideration, investigation, usage and preference, with significant drops marked" width="100%" />

**Timeline.** Every brand over twelve months, or one brand's full funnel, with milestones on the chart: real NZ campaigns found by web search, plus your own.

<img src="docs/screenshots/funnel-timeline.jpg" alt="Timeline of awareness for all eleven brands with campaign milestones" width="100%" />

**Comparison.** Each brand's last 3 or 6 months against the period just before, as a pair of bars, with the competitor average first. A filled arrow marks a real change, and clicking it asks the assistant why. Comparing a full year, or the same months a year earlier, needs data from before the survey started (December 2025), so those options are shown but can't be picked yet.

**Ask AI.** A chat docked beside the dashboard. It answers from the same tools as the MCP server and keeps survey facts apart from outside web context. The button underneath opens the matching view.

<img src="docs/screenshots/ask-ai.jpg" alt="Ask AI sidebar explaining why Tesla's consideration dropped" width="100%" />

**Conversion.** How each brand moves people from one stage to the next, against the competitor average.

<img src="docs/screenshots/conversion.jpg" alt="Conversion board comparing Tesla with competitor brands stage by stage" width="100%" />

**Statements.** What people who know each brand believe about it.

<img src="docs/screenshots/statements.jpg" alt="Statements chart: brand beliefs such as good value for money, by brand" width="100%" />

**Category profile.** Who a brand's audience is, compared with the category, the competitor average or another brand.

<img src="docs/screenshots/category-profile.jpg" alt="Category profile: Tesla's aware audience by gender, age, region and income versus the category" width="100%" />

All screenshots use the synthetic data from `npm run seed`, so your local copy shows the same numbers.

## What's here

| Layer                                                   | What it does                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/seed.ts`                                        | Generates ~7,800 respondent-level survey answers over 12 monthly waves, raked to the category's demographic profile. A hidden story is planted for the diagnosis work to find.                                                                                                                                                                                        |
| `lib/stats.ts`                                          | Survey statistics: Kish effective sample size, Wilson intervals, two-proportion tests, minimum detectable change, Tracksuit's sample indicator thresholds. Unit-tested.                                                                                                                                                                                               |
| `server/app.ts`                                         | An HTTP API shaped like **Tracksuit's public API v2**: category views, `start_period`/`end_period`, `filters=["Age:18 to 24 years"]`, `smoothing`, `minimum_indicator`, signed cursor pagination and the `{code, message, error_code}` error envelope. Contract-tested.                                                                                               |
| `client/`                                               | React + Tailwind dashboard (Quicksand, lucide icons): Funnel, Timeline, Comparison, Conversion, Statements, Category profile.                                                                                                                                                                                                                                         |
| `server/reliability.ts`                                 | **Reliability fixer** (extension, `/v2/labs/...`): stacked filters with a plain-language reliability meter, honest ranges, and the free fixes (extend period, widen/drop a filter) or a boost request that would make a thin cut reliable.                                                                                                                            |
| `server/diagnose.ts`                                    | **Root-cause diagnosis** (extension, `/v2/labs/.../diagnosis`): is the move real → where in the funnel → who moved → which belief moved with it → who gained → what AI assistants and events show → ranked, falsifiable explanations, with decoys ruled out. Statistics pick the explanations. It has no page of its own: Ask AI and the MCP server call it to answer "why" questions. |
| `server/summary.ts`                                     | **Summarize** (extension, `/v2/labs/.../summary`): the Timeline's "What we know". The facts (start and end values, real changes, rank, competitor average) are computed; a model only writes them up, and a template does without one.                                                                                                                                                 |
| `server/tools.ts`                                       | **One tool registry, two surfaces.** Nine tools (funnel, trend, statements, reliability, diagnosis, AI perception, events, boost request), each returning its sample indicator, base and range with every number.                                                                                                                                                     |
| `server/mcp.ts`                                         | **MCP server** (`npm run mcp`, stdio) so Claude Desktop / Claude Code can answer from the data.                                                                                                                                                                                                                                                                       |
| `server/chat.ts` + `client/src/components/AskPanel.tsx` | **Ask AI**: a floating chat (bottom right) that docks as a sidebar. The model uses the same tools and shows which ones it ran. For "why" questions it can search the web for outside context, kept separate from the survey numbers. Answers come with buttons that open the matching dashboard view, and significant changes on Funnel, Timeline and Comparison have a "Why?" button. It can propose a sample boost, but only the user's click sends it.                                                                                                                                                         |

Every number is computed from respondent-level rows at request time, so any filter combination gets an honest base, interval and significance test.

## Run it

Requires Node ≥ 22.5 (uses the built-in `node:sqlite`).

```bash
npm install
npm run seed      # writes data/funnel-lab.db
npm run dev       # API on :8787, dashboard on http://localhost:5173
npm run check     # typecheck + tests
```

Ports busy? `API_PORT=8788 WEB_PORT=5180 npm run dev` moves both (the dashboard's proxy follows `API_PORT`).
### Model keys

The Ask AI chat and the written diagnosis summaries need a model key. Keys go in `.env`, which git ignores, so they never reach the repo:

```bash
cp .env.example .env   # then fill in OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) and restart npm run dev
```

| Provider                                  | Key                  | Model                                                                                                                                                                            |
| ----------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OpenRouter** (used when its key is set) | `OPENROUTER_API_KEY` | `deepseek/deepseek-v4.1-flash-1017` by default, which is cheap and supports tool calling. Set `OPENROUTER_MODEL` to any id from [openrouter.ai/models](https://openrouter.ai/models). |
| Anthropic                                 | `ANTHROPIC_API_KEY`  | `claude-opus-5-5`.                                                                                                                                                               |

`LLM_PROVIDER=openrouter|anthropic` forces one when both keys are set. Without any key, the chat says what's missing and the diagnosis uses a template summary built from the same evidence.

Each person running the app uses their own key. If you host it, set the key as a secret on the server and put a spending limit on it.

Try the API directly:

```bash
curl "http://localhost:8787/v2/category-views/cv_new_cars_nz/funnel?start_period=2026-11-01&end_period=2026-11-01&metrics=%5B%22CONSIDERATION%22%5D"
```

## Use it from Claude (MCP)

Claude Code:

```bash
claude mcp add funnel-lab -- npm --prefix ~/Funnel-Lab run --silent mcp
```

Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "funnel-lab": { "command": "npm", "args": ["--prefix", "/Users/you/Funnel-Lab", "run", "--silent", "mcp"] } } }
```

Then ask things like *"Why did Tesla's consideration drop?"* or *"Can I trust the numbers for women 25–34 in Auckland?"*. Over MCP, `request_sample_boost` files a request directly, because Claude asks you to approve each tool call. In the dashboard chat it only proposes one, and you confirm with a click.

## How this repo is built

- `main` holds the foundation. Each feature lands through its own pull request with a description, test plan and screenshots.
- AI-assisted (Claude Code) and human-reviewed: statistics decide, models narrate, and every PR is checked by CI.
- Research and sources: [`docs/RESEARCH.md`](docs/RESEARCH.md).
- Architecture, trade-offs and how it would scale: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- API reference (every endpoint, parameter and error): [`docs/API.md`](docs/API.md).
- Hosting (one Render service): [`docs/DEPLOY.md`](docs/DEPLOY.md).
