// Prints the planted story so you can eyeball it after re-seeding: npx tsx scripts/story-check.ts
import { LATEST_WAVE, WAVES } from "../lib/domain.ts";
import { compare, windowEnding, previousWindow, funnelAt, segmentChanges, statementChange, sampleFor } from "../server/metrics.ts";
const cur = windowEnding(LATEST_WAVE), prev = previousWindow(cur);
const wave = (month: string) => WAVES.indexOf(`${month}-01`);
for (const r of funnelAt(cur, {})) console.log(r.brand_id.padEnd(15), Object.entries(r.metrics).map(([k,v])=>`${k.slice(0,6)}=${(v.value.percent*100).toFixed(1)}`).join(" "), r.metrics.CONSIDERATION.sample);
for (const b of ["tesla","byd"] as const) for (const m of ["PROMPTED_AWARENESS","CONSIDERATION"] as const) { const c = compare(b,m,cur,prev,{}); console.log(b,m,(c.previous.value.percent*100).toFixed(1),"→",(c.current.value.percent*100).toFixed(1),"p=",c.test.pValue.toFixed(4)); }
for (const s of segmentChanges("tesla","CONSIDERATION",cur,prev,{},"Age")) console.log(s.segment,(s.previous*100).toFixed(1),(s.current*100).toFixed(1),"contrib",(s.contribution*100).toFixed(2),"sig",s.test.significant, s.sample.indicator);
for (const s of segmentChanges("tesla","CONSIDERATION",cur,prev,{},"Region")) console.log(s.segment,(s.previous*100).toFixed(1),(s.current*100).toFixed(1),"contrib",(s.contribution*100).toFixed(2),"sig",s.test.significant, s.sample.indicator);
const sc = statementChange("tesla","Is good value for money",cur,prev,{}); console.log("value", sc?.previous.value.percent.toFixed(3), sc?.current.value.percent.toFixed(3), sc?.test.pValue);
console.log(sampleFor(cur,{Gender:["Female"],Age:["25 to 34 years"],Region:["Auckland"]}));
console.log(sampleFor(cur,{Gender:["Female"],Age:["18 to 24 years","25 to 34 years"]}));
const u1 = compare("toyota","USAGE",windowEnding(wave("2026-03")),windowEnding(wave("2026-06")),{}); console.log("usage Jan–Mar vs Apr–Jun 2026", u1.current.value.percent.toFixed(3), u1.previous.value.percent.toFixed(3));
const u0 = compare("toyota","USAGE",windowEnding(wave("2025-03")),windowEnding(wave("2025-06")),{}); console.log("usage Jan–Mar vs Apr–Jun 2025", u0.current.value.percent.toFixed(3), u0.previous.value.percent.toFixed(3));
