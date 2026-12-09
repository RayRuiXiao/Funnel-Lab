// Start-up cache warming. Render's free plan restarts the server after ~15 idle minutes, which
// empties the in-memory aggregate cache (server/metrics.ts). Running the default pages' queries
// right after start-up means the first visitor reads from memory instead of the database.
//
// It runs in small slices, yielding to the event loop between them, so a request that arrives
// mid-warm-up is served promptly instead of waiting for the whole warm-up to finish. The default
// pages come first; the Timeline's 6- and 12-month averages after them, one heavy aggregate per slice.
import { diagnose } from "./diagnose.ts";
import { aggregateCacheSize, longWindowSteps, warmupSteps } from "./metrics.ts";

const SLICE = 5; // aggregates per slice; each is a few ms locally, tens of ms on a small CPU
const nextTick = () => new Promise<void>((r) => setImmediate(r));

export async function warmCache(log: (msg: string) => void = console.log) {
  const t = performance.now();
  const steps = warmupSteps();
  for (let i = 0; i < steps.length; i += SLICE) {
    for (const step of steps.slice(i, i + SLICE)) step();
    await nextTick();
  }
  // The Why? page's default question also touches the previous window and segment cuts.
  await diagnose({}, { narrate: false }).catch(() => undefined);
  const defaults = Math.round(performance.now() - t);
  for (const step of longWindowSteps()) {
    step();
    await nextTick();
  }
  log(`[warm] ${aggregateCacheSize()} aggregates cached in ${Math.round(performance.now() - t)} ms (default pages ${defaults} ms)`);
}
