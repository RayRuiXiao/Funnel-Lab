// Seed a throwaway database once before the test run.
import { execSync } from "node:child_process";
export default function setup() {
  execSync("npx tsx server/seed.ts", { env: { ...process.env, FUNNEL_LAB_DB: process.env.FUNNEL_LAB_DB }, stdio: "ignore" });
}
