import "./env.ts"; // first: loads .env before anything reads process.env
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { logger } from "hono/logger";
import { app } from "./app.ts";

// API_PORT (not PORT): dev tools often set PORT for the web server, which would collide.
const port = Number(process.env.API_PORT ?? 8787);

// One log line per request with status and duration (see docs/API.md, "Watching it run").
// Wrapped here rather than in app.ts so tests that call `app` directly stay quiet.
const root = new Hono();
root.use(logger());
root.route("/", app);

const server = serve({ fetch: root.fetch, port }, () =>
  console.log(`Funnel Lab API (v2-shaped) → http://localhost:${port}/v2/category-views`),
);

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
