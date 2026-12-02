import { serve } from "@hono/node-server";
import { app } from "./app.ts";

const port = Number(process.env.API_PORT ?? 8787);
serve({ fetch: app.fetch, port }, () => console.log(`Funnel Lab API (v2-shaped) → http://localhost:${port}/v2/category-views`));
