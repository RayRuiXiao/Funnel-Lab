import { defineConfig } from "vitest/config";

const TEST_DB = new URL("./data/test.db", import.meta.url).pathname;
process.env.FUNNEL_LAB_DB = TEST_DB;

export default defineConfig({
  test: {
    include: ["lib/**/*.test.ts", "server/**/*.test.ts", "client/**/*.test.{ts,tsx}"],
    globalSetup: ["./vitest.setup.ts"],
    env: { FUNNEL_LAB_DB: TEST_DB, FUNNEL_LAB_DISABLE_LLM: "1" },
  },
});
