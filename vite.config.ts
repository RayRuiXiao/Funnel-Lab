import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "client",
  plugins: [react(), tailwindcss()],
  // API_PORT moves the API and this proxy together (see server/index.ts); WEB_PORT moves the dashboard.
  server: { port: Number(process.env.WEB_PORT ?? 5173), proxy: { "/v2": `http://localhost:${process.env.API_PORT ?? 8787}` } },
  build: { outDir: "../dist", emptyOutDir: true },
});
