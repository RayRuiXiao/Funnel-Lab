// Production entry (`npm start`): seed the synthetic data if this machine has none, or if what it
// has was seeded for an older version or a different example; then serve.
// Hosts with a fresh disk on each deploy get a database without a separate step.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DB_PATH, getDb } from "./db.ts";

const seed = () =>
  execFileSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./seed.ts", import.meta.url))], { stdio: "inherit" });

if (!existsSync(DB_PATH)) {
  console.log("No database yet: seeding synthetic data…");
  seed();
} else {
  try {
    getDb();
  } catch (e) {
    console.log(`${(e as Error).message.split(". Run:")[0]}: re-seeding…`);
    seed(); // the seed replaces the database file
  }
}
await import("./index.ts");
