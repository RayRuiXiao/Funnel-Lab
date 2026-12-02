import { createContext, useContext } from "react";
import { BRANDS, LATEST_WAVE, WAVES, type BrandId, type Dimension } from "../../lib/domain.ts";

/** Dashboard-wide view state, shared by every page (like the filter row in Tracksuit's dashboard). */
export interface ViewState {
  viewId: string;
  endWave: number; // index into WAVES
  smoothing: number; // months in the rolling window
  filters: Partial<Record<Dimension, string[]>>;
  brands: BrandId[];
}

export const initialState = (viewId: string): ViewState => ({
  viewId,
  endWave: LATEST_WAVE,
  smoothing: 3,
  filters: {},
  brands: BRANDS.map((b) => b.id),
});

export const toFilterStrings = (f: ViewState["filters"]) =>
  (Object.entries(f) as [Dimension, string[]][]).flatMap(([d, vs]) => vs.map((v) => `${d}:${v}`));

export const periodOf = (s: ViewState) => ({
  start_period: WAVES[Math.max(0, s.endWave - s.smoothing + 1)],
  end_period: WAVES[s.endWave],
});

export const ViewContext = createContext<{ state: ViewState; set: (patch: Partial<ViewState>) => void } | null>(null);
export function useView() {
  const ctx = useContext(ViewContext);
  if (!ctx) throw new Error("useView outside ViewContext");
  return ctx;
}
