import { type ReactNode } from "react";
import { BRANDS, DIMENSIONS, DIMENSION_NAMES, WAVES, waveLabel, type BrandId, type Dimension } from "../../../lib/domain.ts";
import { useView } from "../state.ts";
import { Dropdown, MenuCheck, MenuDivider, MenuGroup, MenuItem, MenuLabel, MenuNote } from "./Menu.tsx";

export { Dropdown } from "./Menu.tsx";

const SMOOTHING = [1, 3, 6, 12];

export function FilterBar({ showBrands = true, showDemographics = true, right, extra }: { showBrands?: boolean; showDemographics?: boolean; right?: ReactNode; extra?: ReactNode }) {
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

  const brandLabel =
    state.brands.length === 1 ? BRANDS.find((b) => b.id === state.brands[0])!.name : `${state.brands.length === BRANDS.length ? "All brands" : "Multiple brands"} (${state.brands.length})`;
  const months = (m: number) => (m === 12 ? "12 months" : m === 1 ? "1 month" : `${m} months`);

  return (
    <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
      <Dropdown label="Rolling period" value={`${waveLabel(Math.max(0, state.endWave - state.smoothing + 1))} — ${waveLabel(state.endWave)}`} width="w-60">
        <MenuLabel>Rolling average</MenuLabel>
        {SMOOTHING.map((m) => (
          <MenuItem key={m} selected={state.smoothing === m} onClick={() => set({ smoothing: m })}>
            {months(m)}
          </MenuItem>
        ))}
        <MenuDivider />
        <MenuLabel>Ending</MenuLabel>
        <div className="max-h-48 overflow-auto">
          {WAVES.map((_, i) => i).filter((i) => i >= 2).reverse().map((i) => (
            <MenuItem key={i} selected={state.endWave === i} onClick={() => set({ endWave: i })}>
              {waveLabel(i)}
            </MenuItem>
          ))}
        </div>
      </Dropdown>

      {showDemographics && (
        <Dropdown label="Demographics" value={demoLabel} width="w-72" shrink>
          <MenuNote>Stack groups freely (e.g. Female + 18 to 24 + Auckland). The reliability meter says when a group gets too small, and how to fix it.</MenuNote>
          <div className="max-h-80 overflow-auto">
            {DIMENSION_NAMES.map((d) => (
              <MenuGroup key={d} label={d} count={state.filters[d]?.length} defaultOpen={!!state.filters[d]?.length}>
                {(DIMENSIONS[d] as readonly string[]).map((v) => (
                  <MenuCheck key={v} checked={!!state.filters[d]?.includes(v)} onChange={() => toggle(d, v)}>
                    {v}
                  </MenuCheck>
                ))}
              </MenuGroup>
            ))}
          </div>
          <button
            type="button"
            onClick={() => set({ filters: {} })}
            disabled={activeDims.length === 0}
            className="mx-auto mt-1.5 block rounded-full px-3 py-1 text-xs text-ink-soft hover:text-ink disabled:opacity-40"
          >
            Clear filters
          </button>
        </Dropdown>
      )}

      {extra}

      {showBrands && (
        <Dropdown label="Brands" value={brandLabel} width="w-64">
          {BRANDS.map((b) => {
            const mine = "is_account_brand" in b;
            return (
              <MenuCheck
                key={b.id}
                checked={state.brands.includes(b.id)}
                disabled={mine}
                onChange={() => set({ brands: state.brands.includes(b.id) ? state.brands.filter((x) => x !== b.id) : [...state.brands, b.id as BrandId] })}
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: b.color }} />
                <span className="flex-1">{b.name}</span>
                {mine && <span className="text-[10px] text-ink-soft">Your brand</span>}
              </MenuCheck>
            );
          })}
        </Dropdown>
      )}
      {right && <div className="ml-auto shrink-0">{right}</div>}
    </div>
  );
}
