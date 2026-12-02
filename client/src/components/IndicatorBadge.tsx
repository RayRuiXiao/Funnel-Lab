import type { Indicator } from "../../../lib/domain.ts";

// Mirrors Tracksuit's dashboard behaviour: no badge when the sample is reliable.
const STYLE: Record<Indicator, string> = {
  RELIABLE: "",
  DIRECTIONAL: "bg-amber-100 text-amber-800",
  INSUFFICIENT: "bg-red-100 text-red-700",
};
const LABEL: Record<Indicator, string> = { RELIABLE: "", DIRECTIONAL: "Directional", INSUFFICIENT: "Insufficient" };

export function IndicatorBadge({ indicator }: { indicator: Indicator }) {
  if (indicator === "RELIABLE") return null;
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STYLE[indicator]}`}>{LABEL[indicator]}</span>;
}
