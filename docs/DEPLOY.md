# Deploying

One **Render** web service hosts everything: it builds the dashboard and serves it from the same address as the API. There's one URL, and no CORS to configure. The model key lives only in Render, as a secret.

```mermaid
flowchart LR
  V["Visitor's browser"] --> R["Render web service<br/>funnel-lab.onrender.com"]
  R -- "/ , /assets/…" --> D["Built dashboard<br/>dist/"]
  R -- "/v2/…" --> API["API"] --> DB[("SQLite<br/>seeded on start")]
  API -- "OPENROUTER_API_KEY (secret)" --> OR["OpenRouter<br/>DeepSeek by default"]
```

| Piece | File | What it does |
|---|---|---|
| Service | [`render.yaml`](../render.yaml) | Builds the dashboard, seeds the data and starts with `npm start`. Asks for `OPENROUTER_API_KEY` and generates the token secret. |
| One address | [`server/index.ts`](../server/index.ts) | Serves `dist/` at `/` when it exists. `/v2/…` is the API, and unknown paths get the API's JSON 404. |
| Start-up | [`server/start.ts`](../server/start.ts) | Seeds the synthetic data if the disk has none, then starts. |
| Guards | [`server/limits.ts`](../server/limits.ts) | Caps assistant answers per visitor and per day, and boost requests per visitor. |

## One-time setup

1. **Spending limit.** In OpenRouter, create a separate key for the hosted site with a credit limit (a few dollars is plenty at DeepSeek prices).
2. **Create the service.** In [Render](https://dashboard.render.com), click **New → Blueprint** and choose this repository.

   A plain **New → Web Service** also works if you set:
   - **Build command:** `npm install && npm run build`
   - **Start command:** `npm start`
   - **Health check path:** `/healthz`
   - **Environment:** the variables below.
3. **Add the key.** Under **Environment**, set `OPENROUTER_API_KEY`. Also set `FUNNEL_LAB_TOKEN_SECRET` to a long random string (`openssl rand -hex 32`); the Blueprint generates this one for you.
4. **Check it.** Open the service's address: the dashboard should load. `/healthz` should return `{"ok":true}`.

Every push to `main` redeploys automatically.

## Things to know

- **Cold starts.** The free tier sleeps after about 15 idle minutes, and the next visit takes up to a minute to load. Open the site a minute before you need it. A paid instance (about US$7/month) stays awake.
- **Data resets on each deploy.** Boost requests, milestones added by hand and campaigns found or kept on the hosted site are lost when it redeploys or restarts (the free plan also restarts after about 15 idle minutes). Add a Render disk (or a hosted database) to keep them.
- **Limits** are set in `render.yaml` or Render's Environment tab (see [`API.md`](API.md#environment-variables)). Counts are kept in memory, so a restart resets them.
- **Calling the API from another website** (a separate front end, a notebook in the browser): set `ALLOWED_ORIGINS` to that site's origin. It isn't needed for the built-in dashboard.
- **Another host?** Anything that runs Node 22+ works: set `PORT`, run `npm ci && npm run build && npm run seed`, then `npm start`.

## Check a production build locally

```bash
npm run build
PORT=8798 npm start   # then open http://localhost:8798
```
