import { useState } from "react";
import { BRANDS, STATEMENTS } from "../../../lib/domain.ts";
import { api2, pct } from "../api.ts";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

const GATES = [
  { id: "PROMPTED_AWARENESS", label: "Those who are aware of the brand" },
  { id: "CONSIDERATION", label: "Those who would consider the brand" },
  { id: "USAGE", label: "Those who use the brand" },
  { id: "WHOLE_CATEGORY", label: "Whole category" },
];

export function Statements() {
  const { state } = useView();
  const [gate, setGate] = useState("PROMPTED_AWARENESS");
  const data = useAsync(
    () => api2.statements(state.viewId, { ...periodOf(state), filters: toFilterStrings(state.filters), metric: gate }),
    [state.viewId, state.endWave, state.smoothing, JSON.stringify(state.filters), gate],
  );
  const shown = (data.data ?? []).filter((d) => state.brands.includes(d.brand_id));
  const max = Math.min(1, Math.ceil((Math.max(0.3, ...shown.map((d) => d.value.percent)) + 0.05) * 10) / 10);

  return (
    <section className="rounded-2xl bg-lavender-100 p-5">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select value={gate} onChange={(e) => setGate(e.target.value)} className="rounded-md bg-transparent text-lg font-semibold">
          {GATES.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
        </select>
        <span className="text-lg font-semibold">believe it…</span>
      </div>
      <div className="grid gap-4 rounded-xl bg-white p-5 lg:grid-cols-[1fr_180px]">
        <div className="space-y-6">
          <div className="flex justify-between text-[10px] text-ink-soft"><span>0%</span><span>{pct(max)}</span></div>
          {STATEMENTS.map((st) => {
            const rows = shown.filter((d) => d.statement === st);
            return (
              <div key={st}>
                <p className="mb-2 text-sm font-medium">{st}</p>
                <div className="relative h-4 rounded-full bg-lavender-50">
                  {rows.map((r) => {
                    const b = BRANDS.find((x) => x.id === r.brand_id)!;
                    const left = `${(r.value.percent / max) * 100}%`;
                    return "is_account_brand" in b ? (
                      <span
                        key={r.brand_id}
                        className="absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-lavender-500 px-1.5 text-[10px] font-semibold text-white"
                        style={{ left }}
                        title={`${b.name}: ${pct(r.value.percent)} (${r.sample.indicator.toLowerCase()})`}
                      >
                        {pct(r.value.percent)}
                      </span>
                    ) : (
                      <span
                        key={r.brand_id}
                        className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white"
                        style={{ left, background: b.color }}
                        title={`${b.name}: ${pct(r.value.percent)}`}
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <ul className="space-y-1 text-xs">
          {BRANDS.filter((b) => state.brands.includes(b.id)).map((b) => (
            <li key={b.id} className="flex items-center gap-2 rounded-md bg-lavender-50 px-2 py-1">
              <span className="size-2.5 rounded-full" style={{ background: b.color }} /> {b.name}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
