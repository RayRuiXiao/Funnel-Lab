// Prints the planted story so you can eyeball it after re-seeding: npx tsx scripts/story-check.ts
import { compare, windowEnding, previousWindow, funnelAt, segmentChanges, statementChange, sampleFor } from "../server/metrics.ts";
const cur = windowEnding(11), prev = previousWindow(cur);
for (const r of funnelAt(cur, {})) console.log(r.brand_id.padEnd(15), Object.entries(r.metrics).map(([k,v])=>`${k.slice(0,6)}=${(v.value.percent*100).toFixed(1)}`).join(" "), r.metrics.CONSIDERATION.sample);
for (const b of ["tesla","byd"] as const) for (const m of ["PROMPTED_AWARENESS","CONSIDERATION"] as const) { const c = compare(b,m,cur,prev,{}); console.log(b,m,(c.previous.value.percent*100).toFixed(1),"→",(c.current.value.percent*100).toFixed(1),"p=",c.test.pValue.toFixed(4)); }
for (const s of segmentChanges("tesla","CONSIDERATION",cur,prev,{},"Age")) console.log(s.segment,(s.previous*100).toFixed(1),(s.current*100).toFixed(1),"contrib",(s.contribution*100).toFixed(2),"sig",s.test.significant, s.sample.indicator);
for (const s of segmentChanges("tesla","CONSIDERATION",cur,prev,{},"Region")) console.log(s.segment,(s.previous*100).toFixed(1),(s.current*100).toFixed(1),"contrib",(s.contribution*100).toFixed(2),"sig",s.test.significant, s.sample.indicator);
const sc = statementChange("tesla","Is good value for money",cur,prev,{}); console.log("value", sc?.previous.value.percent.toFixed(3), sc?.current.value.percent.toFixed(3), sc?.test.pValue);
console.log(sampleFor(cur,{Gender:["Female"],Age:["25 to 34 years"],Region:["Auckland"]}));
console.log(sampleFor(cur,{Gender:["Female"],Age:["18 to 24 years","25 to 34 years"]}));
const u1 = compare("toyota","USAGE",windowEnding(3),windowEnding(6),{}); console.log("usage Dec–Mar vs Apr–Jun", u1.current.value.percent.toFixed(3), u1.previous.value.percent.toFixed(3));
