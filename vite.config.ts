import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "client",
  plugins: [react(), tailwindcss()],
  server: { port: 5173, proxy: { "/v2": "http://localhost:8787" } },
  build: { outDir: "../dist", emptyOutDir: true },
});
