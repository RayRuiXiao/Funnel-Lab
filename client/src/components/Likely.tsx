// Likely ranges, shown the same way on every chart: only when a value rests on under 200 people
// (Directional or Insufficient), as a soft shape over the range, with the numbers on hover.
//   Timeline   → a shaded band for one brand, hollow dots
//   Bars       → a faint ghost behind the bar out to the high end, and a thin tick at the low end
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

/** Puts the bar above the ghost: add to the bar element when a RangeEnd is in the same track. */
export const BAR_ABOVE_RANGE = "relative z-[1]";

/**
 * Likely range for a weak bar, drawn in the bar's track (which must be `relative`): a faint ghost
 * behind the bar reaching the high end, and a thin white tick on the bar at the low end.
 */
export function RangeEnd({ value, ci, color }: { value: number; ci: [number, number]; color: string }) {
  const lo = Math.max(0, Math.min(ci[0], value));
  const hi = Math.min(1, Math.max(ci[1], value));
  return (
    <>
      <span className="pointer-events-none absolute inset-y-0 left-0 z-0 rounded-full" style={{ width: `max(2rem, ${hi * 100}%)`, background: color, opacity: 0.28 }} aria-hidden />
      {lo > 0.03 && <span className="pointer-events-none absolute inset-y-1.5 z-[2] w-0.5 -translate-x-1/2 rounded-full bg-white/80" style={{ left: `${lo * 100}%` }} aria-hidden />}
    </>
  );
}
