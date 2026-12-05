import { createContext, useContext, useEffect, useState } from "react";
import {
  ACCOUNT_BRAND, BRANDS, LATEST_WAVE, METRIC_LABEL, WAVES, brandName, monthSpan, plainGroup, type AskCall, type BrandId, type Dimension, type Metric,
} from "../../lib/domain.ts";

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
/** Hash param a view link sets to a new value on each click, so the page opens fresh (see App). */
export const OPEN_PARAM = "open";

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

/**
 * A "Why?" button's question and the exact diagnosis it needs, built from the settings on screen: the
 * brand, metric, the two months being compared, the rolling window and the group. The question names
 * all of them, so it reads right in the chat; the call carries them, so the answer is about exactly that.
 * A competitor's move is asked from your side: what it means for you, and what you should do.
 */
export function whyAsk(o: {
  brand_id: BrandId; metric: Metric; diff: number; fromWave: number; endWave: number; smoothing: number; filters: string[];
}): { question: string; call: AskCall } {
  const ours = brandName(ACCOUNT_BRAND);
  const group = o.filters.length ? ` among ${plainGroup(o.filters)}` : "";
  const window = o.smoothing === 3 ? "" : o.smoothing === 1 ? " (single months)" : ` (${o.smoothing}-month averages)`;
  const move =
    `${brandName(o.brand_id)}'s ${METRIC_LABEL[o.metric].toLowerCase()} ${o.diff < 0 ? "fall" : "rise"} ` +
    `${Math.round(Math.abs(o.diff) * 100)} points between ${monthSpan(o.fromWave, o.endWave)}${window}${group}`;
  return {
    question: o.brand_id === ACCOUNT_BRAND
      ? `Why did ${move}? What are the likely causes, and what should we do?`
      : `Why did ${move}? What does it mean for ${ours}, and what should we do?`,
    call: {
      name: "diagnose_change",
      input: {
        brand_id: o.brand_id, metric: o.metric, filters: o.filters,
        from_period: WAVES[o.fromWave], end_period: WAVES[o.endWave], smoothing: `${o.smoothing}mo`,
      },
    },
  };
}
