import { createContext, useContext, useEffect, useState } from "react";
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

/** "Dimension:Value" strings → the dashboard's filter state. */
export const fromFilterStrings = (fs: string[]): ViewState["filters"] => {
  const out: ViewState["filters"] = {};
  for (const f of fs) {
    const [d, ...rest] = f.split(":");
    const v = rest.join(":");
    if (d && v) out[d as Dimension] = [...(out[d as Dimension] ?? []), v];
  }
  return out;
};

/** A query parameter on the hash route (e.g. #/funnel/timeline?metric=CONSIDERATION), kept current. */
export function useHashParam(name: string): string | null {
  const read = () => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get(name);
  const [value, setValue] = useState(read);
  useEffect(() => {
    const on = () => setValue(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return value;
}

/** The question a "Why?" button sends to Ask AI for a significant change. */
/** "Why?" for a change between two named months (the Timeline's start-to-end badges). */
export const whyQuestionBetween = (brand: string, metric: string, diff: number, from: string, to: string) =>
  `Why did ${brand}'s ${metric.toLowerCase()} ${diff < 0 ? "fall" : "rise"} ${Math.round(Math.abs(diff) * 100)} points between ${from} and ${to}? What are the likely causes, and what should we do?`;

export const whyQuestion = (brand: string, metric: string, diff: number, months: number) =>
  `Why did ${brand}'s ${metric.toLowerCase()} ${diff < 0 ? "fall" : "rise"} ${Math.round(Math.abs(diff) * 100)} points over the latest ${months} months? What are the likely causes, and what should we do?`;
