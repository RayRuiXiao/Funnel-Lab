import { serve } from "@hono/node-server";
import { app } from "./app.ts";

// API_PORT (not PORT): dev tools often set PORT for the web server, which would collide.
const port = Number(process.env.API_PORT ?? 8787);

const server = serve({ fetch: app.fetch, port }, () =>
  console.log(`Funnel Lab API (v2-shaped) → http://localhost:${port}/v2/category-views`),
);

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `\nPort ${port} is already in use — another copy of the API is probably running.\n` +
        `Stop it (Ctrl+C in its terminal), or run on another port: API_PORT=${port + 1} npm run dev:api\n` +
        `(If you change the port, update the /v2 proxy in vite.config.ts to match.)\n`,
    );
    process.exit(1);
  }
  throw err;
});
