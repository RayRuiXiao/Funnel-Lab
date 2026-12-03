# Deploying

The dashboard is static, so it goes on **GitHub Pages**. The API needs Node and SQLite, so it runs on **Render** (free tier). The model key lives only in Render, as a secret.

```mermaid
flowchart LR
  V["Visitor's browser"] --> P["GitHub Pages<br/>rayruixiao.github.io/Funnel-Lab"]
  V -- "fetch (CORS)" --> R["Render web service<br/>funnel-lab-api"]
  R --> DB[("SQLite<br/>seeded at build")]
  R -- "OPENROUTER_API_KEY (secret)" --> OR["OpenRouter<br/>DeepSeek by default"]
```

| Piece | File | What it does |
|---|---|---|
| API service | [`render.yaml`](../render.yaml) | Builds with `npm ci && npm run seed` and starts with `npm start`. Asks for `OPENROUTER_API_KEY`, generates the token secret, and allows CORS from the Pages origin. |
| Dashboard | [`.github/workflows/pages.yml`](../.github/workflows/pages.yml) | On every push to `main`: builds with `VITE_API_URL` (the API's address) and `PAGES_BASE=/Funnel-Lab/`, then publishes to Pages. Skipped until the `API_URL` variable exists. |
| Start-up | [`server/start.ts`](../server/start.ts) | Seeds the synthetic data if the machine has none, then starts the API. |
| Guards | [`server/limits.ts`](../server/limits.ts) | Caps assistant answers per visitor and per day, and boost requests per visitor. |

## One-time setup

### 1. Put a spending limit on the key

In OpenRouter, create a **separate key for the hosted site** with a credit limit (a few dollars is plenty at DeepSeek prices). If it leaks or someone gets around the caps, that limit is the ceiling.

### 2. Deploy the API on Render

1. Sign in at [render.com](https://render.com) with GitHub.
2. **New → Blueprint**, then choose this repository. Render reads `render.yaml`.
3. When asked, paste the hosted key into `OPENROUTER_API_KEY`.
4. Wait for the deploy, then open `https://<service>.onrender.com/healthz`. It should show `{"ok":true}`.

### 3. Point the dashboard at it and turn on Pages

1. On GitHub, go to **Settings → Secrets and variables → Actions → Variables**. Add `API_URL` = `https://<service>.onrender.com`, with no trailing slash.
2. Go to **Settings → Pages → Source** and choose **GitHub Actions**.
3. Under **Actions → Pages**, click **Run workflow**. Later pushes to `main` redeploy on their own.

The site is then at `https://rayruixiao.github.io/Funnel-Lab/`.

## Things to know

- **Cold starts.** Render's free tier sleeps after about 15 idle minutes, and the next request takes up to a minute. While it wakes, the dashboard shows a banner with Retry. A paid instance (about US$7/month) stays awake.
- **Data resets on each deploy.** Boost requests made on the hosted site are lost when it redeploys or restarts. That's fine for a demo; add a Render disk (or a hosted database) to keep them.
- **Limits** are set in `render.yaml` and can be changed in Render's dashboard (see [`API.md`](API.md#environment-variables)). Counts are kept in memory, so a restart resets them.
- **Another host?** Anything that runs Node 22 works: set `PORT`, the environment variables above, `npm ci && npm run seed` to build and `npm start` to run.

## Check a production build locally

```bash
PAGES_BASE=/Funnel-Lab/ VITE_API_URL=http://localhost:8797 npm run build
API_PORT=8797 ALLOWED_ORIGINS=http://localhost:4173 npm start
PAGES_BASE=/Funnel-Lab/ npm run preview   # then open http://localhost:4173/Funnel-Lab/
```
