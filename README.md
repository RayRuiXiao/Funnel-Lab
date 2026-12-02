# Funnel Lab — a Tracksuit-style brand tracking prototype

> **Unofficial.** Built to learn the brand-tracking domain ahead of an interview with [Tracksuit](https://www.gotracksuit.com). Not affiliated with Tracksuit or any brand shown.
> **All data is synthetic.** Brand names are used for illustration only. No number in this repo is a real survey result.

**Scenario:** La Roche-Posay (a French brand) tracks its position in the *New Zealand dermocosmetic skincare market* against CeraVe, Cetaphil, Avène, Bioderma, Aveeno and Neutrogena.

## What's here

| Layer | What it does |
|---|---|
| `server/seed.ts` | Generates ~7,800 respondent-level survey answers over 12 monthly waves, raked to the category's demographic profile. A hidden story is planted for the diagnosis work to find. |
| `lib/stats.ts` | Survey statistics: Kish effective sample size, Wilson intervals, two-proportion tests, minimum detectable change, Tracksuit's sample indicator thresholds. Unit-tested. |
| `server/app.ts` | An HTTP API shaped like **Tracksuit's public API v2**: category views, `start_period`/`end_period`, `filters=["Age:18 to 24 years"]`, `smoothing`, `minimum_indicator`, signed cursor pagination and the `{code, message, error_code}` error envelope. Contract-tested. |
| `client/` | React + Tailwind dashboard (Quicksand, lucide icons): Funnel, Timeline, Conversion, Statements, Category profile. |
| `server/reliability.ts` | **Reliability fixer** (extension, `/v2/labs/...`): stacked filters with a plain-language reliability meter, honest ranges, and the free fixes (extend period, widen/drop a filter) or a boost request that would make a thin cut solid. |
| `server/diagnose.ts` | **Root-cause diagnosis** (extension, `/v2/labs/.../diagnosis`): is the move real → where in the funnel → who moved → which belief moved with it → who gained → what AI assistants and logged events show → ranked, falsifiable explanations, with decoys ruled out. Statistics pick the explanations; Claude (optional, `ANTHROPIC_API_KEY`) only writes the summary, from that evidence. |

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
For Claude-written diagnosis summaries, set `ANTHROPIC_API_KEY`; without it you get a template summary from the same evidence.

Try the API directly:

```bash
curl "http://localhost:8787/v2/category-views/cv_dermo_skincare_nz/funnel?start_period=2026-11-01&end_period=2026-11-01&metrics=%5B%22CONSIDERATION%22%5D"
```

## How this repo is built

- `main` holds the foundation. Each feature lands through its own pull request with a description, test plan and screenshots.
- AI-assisted (Claude Code) and human-reviewed: statistics decide, models narrate, and every PR is checked by CI.
- Research and sources: [`docs/RESEARCH.md`](docs/RESEARCH.md).
