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
 * a thin white line and cap on the bar, a faint ink line and cap past it, and a small ring in the bar's
 * colour set just inside the bar's rounded end so it sits balanced on the bar.
 *
 * The ring follows the value (less a few px to sit inside the rounded end), never the bar's minimum
 * width: short bars are padded to a minimum width, and placing the ring at that padded end made a 0%
 * value look like it sat at the end of a full pill. On a padded bar it stays near the left, at least
 * RING_MIN from the start, inside the visible pill.
 */
const RING_INSET = 6; // px from the value back into the bar's rounded end
const RING_MIN = 14; // px: keep the ring inside the left cap of a tiny bar

export function RangeEnd({ value, ci, color }: { value: number; ci: [number, number]; color: string }) {
  const lo = Math.max(0, Math.min(ci[0], value)) * 100;
  const hi = Math.min(1, Math.max(ci[1], value)) * 100;
  const ring = `max(${RING_MIN}px, calc(${value * 100}% - ${RING_INSET}px))`;
  const line = "pointer-events-none absolute top-1/2 h-px -translate-y-1/2";
  const cap = "pointer-events-none absolute top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2";
  const onBar = "rgba(255,255,255,0.75)";
  const offBar = "rgba(59,47,92,0.35)";
  return (
    <span className="pointer-events-none absolute inset-0 z-[2]" aria-hidden>
      <span className={line} style={{ left: `${lo}%`, width: `max(0px, calc(${ring} - ${lo}%))`, background: onBar }} />
      {lo > 0 && <span className={cap} style={{ left: `${lo}%`, background: onBar }} />}
      <span className={line} style={{ left: ring, width: `max(0px, calc(${hi}% - ${ring}))`, background: offBar }} />
      <span className={cap} style={{ left: `max(${hi}%, calc(${ring} + 8px))`, background: offBar }} />
      <span className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white" style={{ left: ring, boxShadow: `0 0 0 1.5px ${color}` }} />
    </span>
  );
}
