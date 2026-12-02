// Loads keys from the project's .env (gitignored) so they never live in the repo.
// Import this FIRST (`import "./env.ts"`): ES modules run in import order, and some modules read
// process.env when they load. Variables already set in the shell win over the file.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (existsSync(file)) process.loadEnvFile(file);
