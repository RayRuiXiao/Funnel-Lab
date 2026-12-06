import "./env.ts"; // first: loads .env before anything reads process.env
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { logger } from "hono/logger";
import { app } from "./app.ts";
import { ApiError } from "./errors.ts";
import { warmCache } from "./warm.ts";

// API_PORT wins over PORT: dev tools often set PORT for the web server, which would collide.
// Hosts (Render, Fly, …) set PORT.
const port = Number(process.env.API_PORT ?? process.env.PORT ?? 8787);

// One log line per request with status and duration (see docs/API.md, "Watching it run").
// Wrapped here rather than in app.ts so tests that call `app` directly stay quiet.
const root = new Hono();
root.use(logger());
root.route("/", app);

// The built dashboard (`npm run build` → dist/), served from the same address as the API, so one
// service hosts everything and the browser needs no CORS. In development Vite serves it instead.
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const hasDashboard = existsSync(path.join(dist, "index.html"));
if (hasDashboard) root.use("/*", serveStatic({ root: dist }));
// Unknown /v2 routes keep the API's JSON error envelope.
root.notFound((c) => c.json(new ApiError(404, "not_found", `No route for ${c.req.method} ${c.req.path}`).toBody(), 404));

const server = serve({ fetch: root.fetch, port }, () => {
  console.log(
    hasDashboard
      ? `Funnel Lab → http://localhost:${port} (dashboard + API)`
      : `Funnel Lab API (v2-shaped) → http://localhost:${port}/v2/category-views`,
  );
  // Fill the aggregate cache in the background once the server is listening (see server/warm.ts).
  if (process.env.FUNNEL_LAB_WARM_CACHE !== "0") void warmCache();
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `\nPort ${port} is already in use — another copy of the API is probably running.\n` +
        `Stop it (Ctrl+C in its terminal), or run both on other ports: API_PORT=${port + 1} WEB_PORT=5180 npm run dev\n`,
    );
    process.exit(1);
  }
  throw err;
});
