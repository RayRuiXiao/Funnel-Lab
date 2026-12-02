// Prints what the diagnosis engine concludes on the seeded data (no LLM).
import { diagnose } from "../server/diagnose.ts";

const r = await diagnose({}, { narrate: false });
console.log(r.headline.verdict);
console.log("Locus:", r.funnel_stage.locus);
console.log("Concentrated:", r.concentration?.label, r.concentration?.indicator, r.concentration?.size);
console.log("Top statement:", r.statement_drivers[0]?.statement, r.statement_drivers[0]?.test.diff.toFixed(3), "lift", r.statement_drivers[0]?.lift.toFixed(2));
console.log("Competitors:", r.competitors.slice(0, 2).map((c) => `${c.brand_name} ${c.test.diff.toFixed(3)} sig=${c.test.significant}`).join("; "));
console.log("AI:", r.ai_signal.first_move, r.ai_signal.new_associations, r.ai_signal.sentiment_before.toFixed(2), "→", r.ai_signal.sentiment_after.toFixed(2));
for (const h of r.hypotheses) console.log("H", h.id, h.confidence, h.score, "—", h.title);
console.log("Ruled out:", r.ruled_out);
console.log("\n" + r.narrative.text);
const n = await diagnose({ metric: "PREFERENCE", filters: { Region: ["Otago"] } }, { narrate: false });
console.log("\nOtago preference:", n.headline.verdict, n.hypotheses.map((h) => h.id));
