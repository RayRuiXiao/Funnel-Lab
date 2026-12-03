import { ChevronDown, Info } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BRANDS, DIMENSIONS, DIMENSION_NAMES, WAVES, waveLabel, type BrandId, type Dimension } from "../../../lib/domain.ts";
import { useView } from "../state.ts";

/** Labelled dropdown used across the dashboard. Children can take `close` to shut it after a pick. */
export function Dropdown({ label, value, children, width = "w-64" }: { label: string; value: string; children: ReactNode | ((close: () => void) => ReactNode); width?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex min-w-44 items-center justify-between gap-3 rounded-lg border border-lavender-100 bg-white px-3 py-1.5 text-left shadow-sm hover:border-lavender-300"
        aria-expanded={open}
      >
        <span>
          <span className="block text-[10px] text-ink-soft">{label}</span>
          <span className="block text-sm font-medium">{value}</span>
        </span>
        <ChevronDown className="size-4 text-ink-soft" aria-hidden />
      </button>
      {open && <div className={`absolute z-20 mt-1 ${width} rounded-xl border border-lavender-100 bg-white p-2 shadow-lg`}>{typeof children === "function" ? children(() => setOpen(false)) : children}</div>}
    </div>
  );
}

const SMOOTHING = [1, 3, 6, 12];

export function FilterBar({ showBrands = true, showDemographics = true, right }: { showBrands?: boolean; showDemographics?: boolean; right?: ReactNode }) {
  const { state, set } = useView();
  const activeDims = DIMENSION_NAMES.filter((d) => state.filters[d]?.length);
  const demoLabel = activeDims.length ? activeDims.map((d) => state.filters[d]!.join(", ")).join(" · ") : "All demographics";

  // Stacked filters: values OR within a group, groups AND together (same semantics as the v2 API).
  // Tracksuit's dashboard currently allows one group at a time; the reliability meter is
  // the guardrail that makes stacking safe.
  const toggle = (d: Dimension, v: string) => {
    const current = state.filters[d] ?? [];
    const next = current.includes(v) ? current.filter((x) => x !== v) : [...current, v];
    const { [d]: _drop, ...others } = state.filters;
    set({ filters: next.length ? { ...others, [d]: next } : others });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Dropdown label="Rolling period" value={`${waveLabel(Math.max(0, state.endWave - state.smoothing + 1))} — ${waveLabel(state.endWave)}`}>
        <label className="block px-2 py-1 text-xs text-ink-soft">Ending</label>
        <select
          className="w-full rounded-md border border-lavender-100 px-2 py-1 text-sm"
          value={state.endWave}
          onChange={(e) => set({ endWave: Number(e.target.value) })}
        >
          {WAVES.map((_, i) => i >= 2 && <option key={i} value={i}>{waveLabel(i)}</option>)}
        </select>
        <label className="mt-2 block px-2 py-1 text-xs text-ink-soft">Rolling average</label>
        <div className="flex gap-1 px-1">
          {SMOOTHING.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => set({ smoothing: m })}
              className={`flex-1 rounded-md px-2 py-1 text-xs ${state.smoothing === m ? "bg-lavender-500 text-white" : "bg-lavender-50"}`}
            >
              {m === 12 ? "1y" : `${m}mo`}
            </button>
          ))}
        </div>
      </Dropdown>

      {showDemographics && (
      <Dropdown label="Demographics" value={demoLabel} width="w-72">
        <p className="mb-2 flex gap-1.5 rounded-lg bg-lavender-50 p-2 text-[11px] leading-snug text-ink-soft">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Stack groups freely (e.g. Female + 18–24 + Auckland). The reliability meter tells you when a cut gets too thin, and how to fix it.
        </p>
        <div className="max-h-72 space-y-2 overflow-auto">
          {DIMENSION_NAMES.map((d) => (
            <details key={d} open={!!state.filters[d]?.length} className="rounded-lg px-2">
              <summary className="cursor-pointer py-1 text-sm font-medium">{d}</summary>
              {(DIMENSIONS[d] as readonly string[]).map((v) => (
                <label key={v} className="flex items-center gap-2 py-0.5 pl-2 text-sm">
                  <input type="checkbox" checked={!!state.filters[d]?.includes(v)} onChange={() => toggle(d, v)} className="accent-lavender-500" />
                  {v}
                </label>
              ))}
            </details>
          ))}
        </div>
        {activeDims.length > 0 && (
          <button type="button" onClick={() => set({ filters: {} })} className="mt-2 w-full rounded-md py-1 text-xs text-ink-soft hover:bg-lavender-50">
            Clear filters
          </button>
        )}
      </Dropdown>
      )}

      {showBrands && (
        <Dropdown label="Brands" value={state.brands.length === BRANDS.length ? `All brands (${BRANDS.length})` : `${state.brands.length} brands`}>
          {BRANDS.map((b) => (
            <label key={b.id} className="flex items-center gap-2 px-2 py-0.5 text-sm">
              <input
                type="checkbox"
                className="accent-lavender-500"
                disabled={"is_account_brand" in b}
                checked={state.brands.includes(b.id)}
                onChange={() =>
                  set({ brands: state.brands.includes(b.id) ? state.brands.filter((x) => x !== b.id) : [...state.brands, b.id as BrandId] })
                }
              />
              <span className="size-2.5 rounded-full" style={{ background: b.color }} />
              {b.name}
            </label>
          ))}
        </Dropdown>
      )}
      {right && <div className="ml-auto">{right}</div>}
    </div>
  );
}
