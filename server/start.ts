// Production entry (`npm start`): seed the synthetic data if this machine has none, then serve.
// Hosts with a fresh disk on each deploy get a database without a separate step.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DB_PATH } from "./db.ts";

if (!existsSync(DB_PATH)) {
  console.log("No database yet: seeding synthetic data…");
  execFileSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./seed.ts", import.meta.url))], { stdio: "inherit" });
}
await import("./index.ts");
