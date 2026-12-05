// Likely ranges, shown the same way on every chart: only when a value rests on under 200 people
// (Directional or Insufficient), as a soft shape over the range, with the numbers on hover.
//   Timeline   → a shaded band for one brand, hollow dots
//   Bars       → |--•--| over the bar: quiet caps at the low and high ends, a ring on the bar's end
//   Dots       → a shaded capsule for highlighted brands, hollow dots for the rest
//   Rates      → a dashed chip
import type { CSSProperties, ReactNode } from "react";
import type { Indicator } from "../../../lib/domain.ts";
import { pct } from "../api.ts";

/** Under 200 people: the value is a rough read, so show its likely range. */
export const isWeak = (s: { indicator: Indicator }) => s.indicator !== "RELIABLE";
export const rangeText = ([lo, hi]: [number, number]) => `${Math.round(lo * 100)}–${pct(Math.min(1, hi))}`;

/** A small card above its trigger on hover or keyboard focus. The wrapper takes position styles. */
export function HoverCard({ children, card, className = "relative", style }: { children: ReactNode; card: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <span className={`group/hc ${className}`} style={style} tabIndex={0}>
      {children}
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-white px-2.5 py-1.5 text-left text-xs font-normal text-ink shadow-[0_8px_24px_rgba(59,47,92,0.12)] ring-1 ring-[#e4dfec] group-hover/hc:block group-focus/hc:block"
      >
        {card}
      </span>
    </span>
  );
}

/** Card body: "79%  Likely 66–89%" and who it's based on. */
export function LikelyCard({ title, value, ci, people }: { title?: string; value: number; ci: [number, number]; people: number }) {
  return (
    <>
      {title && <span className="mb-0.5 block font-semibold">{title}</span>}
      <span className="block tabular-nums"><b>{pct(value)}</b> <span className="text-ink-soft">· likely {rangeText(ci)}</span></span>
      <span className="block text-[11px] text-ink-soft">{people} people</span>
    </>
  );
}

/**
 * Likely range for a weak bar, drawn over its track (which must be `relative`) as |--•--|, kept quiet:
 * a thin white line with a cap on the bar (low end up to the value), a faint ink line with a cap past
 * the bar (up to the high end), and a ring in the bar's colour sitting on the bar's rounded end.
 * `minWidth` is the bar's minimum width, so the ring follows the bar's real end on short bars.
 */
export function RangeEnd({ value, ci, color, minWidth }: { value: number; ci: [number, number]; color: string; minWidth: string }) {
  const lo = Math.max(0, Math.min(ci[0], value)) * 100;
  const hi = Math.min(1, Math.max(ci[1], value)) * 100;
  const end = `max(${minWidth}, ${value * 100}%)`; // where the bar visibly ends
  const line = "pointer-events-none absolute top-1/2 h-px -translate-y-1/2";
  const cap = "pointer-events-none absolute top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2";
  const onBar = "rgba(255,255,255,0.75)";
  const offBar = "rgba(59,47,92,0.35)";
  return (
    <span className="pointer-events-none absolute inset-0 z-[2]" aria-hidden>
      <span className={line} style={{ left: `${lo}%`, width: `max(0px, calc(${end} - ${lo}%))`, background: onBar }} />
      <span className={cap} style={{ left: `${lo}%`, background: onBar }} />
      <span className={line} style={{ left: end, width: `max(0px, calc(${hi}% - ${end}))`, background: offBar }} />
      <span className={cap} style={{ left: `${hi}%`, background: offBar }} />
      <span className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white" style={{ left: end, boxShadow: `0 0 0 2px ${color}` }} />
    </span>
  );
}
