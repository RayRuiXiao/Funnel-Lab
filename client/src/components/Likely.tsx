// Likely ranges, shown the same way on every chart: only when a value rests on under 200 people
// (Directional or Insufficient), as a soft shape over the range, with the numbers on hover.
//   Timeline   → a shaded band for one brand, hollow dots
//   Bars       → |--•--| on the bar's own scale: caps at the low and high ends, a ring on the bar's end
//   Dots       → a shaded capsule for highlighted brands, hollow dots for the rest
//   Rates      → a dashed chip
//   Columns    → the same |--•--| standing up a Comparison bar (VRange in pages/Comparison.tsx)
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
 * Bars on a scale that starts after a minimum: 0% is a circle `origin` wide (so tiny values stay
 * visible), and the bar's end is exactly its value on the rest of the track. Every bar in a chart
 * shares the origin, so differences between bars stay proportional, and the end of any bar, its
 * range caps and its ring all sit on the same scale.
 */
export const barPos = (p: number, origin: string) => `calc(${origin} + ${p} * (100% - ${origin}))`;

const RING_INSET = 2; // px: the ring sits on the bar's end, a touch inside so it reads as part of the bar
const RING_CLEAR = 7; // px: caps never come closer than this to the ring's centre (ring radius + a gap)
const RING_MIN = 5; // px: on a bar that starts at zero, a tiny value's ring still sits inside the track

/**
 * Likely range for a weak bar, drawn over its track (which must be `relative`) as |--•--| on the
 * same scale as the bar (`barPos`): white over the bar, faint ink past it, and a small ring in the
 * bar's colour on the bar's end, which is the value. A cap that would touch the ring (a narrow range)
 * is nudged just clear of it rather than hidden under it. `ring={false}` leaves the ring out, for a
 * chart that marks the value itself (a small round dot).
 */
export function RangeEnd({ value, ci, color, origin, ring: showRing = true }: { value: number; ci: [number, number]; color: string; origin: string; ring?: boolean }) {
  const lo = Math.max(0, Math.min(ci[0], value));
  const hi = Math.min(1, Math.max(ci[1], value));
  const barEnd = barPos(value, origin);
  const ring = `max(${RING_MIN}px, calc(${barEnd} - ${RING_INSET}px))`;
  const loX = `max(0px, min(${barPos(lo, origin)}, calc(${ring} - ${RING_CLEAR}px)))`;
  const hiX = `max(${barPos(hi, origin)}, calc(${ring} + ${RING_CLEAR}px))`;
  const range = (stroke: string) => (
    <>
      <span className="absolute top-1/2 h-px -translate-y-1/2" style={{ left: lo < value ? loX : ring, width: `calc(${hiX} - ${lo < value ? loX : ring})`, background: stroke }} />
      {lo < value && <span className="absolute top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2" style={{ left: loX, background: stroke }} />}
      {hi > value && <span className="absolute top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2" style={{ left: hiX, background: stroke }} />}
    </>
  );
  return (
    <span className="pointer-events-none absolute inset-0 z-[2]" aria-hidden>
      <span className="absolute inset-0" style={{ clipPath: `inset(0 calc(100% - ${barEnd}) 0 0)` }}>{range("rgba(255,255,255,0.8)")}</span>
      <span className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${barEnd})` }}>{range("rgba(59,47,92,0.35)")}</span>
      {showRing && <span className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white" style={{ left: ring, boxShadow: `0 0 0 1.5px ${color}` }} />}
    </span>
  );
}
