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
 * Likely range for a weak bar, drawn over its track (which must be `relative`) as |--•--|, kept quiet,
 * with a small ring in the bar's colour set just inside the bar's rounded end.
 *
 * The range is coloured by what's underneath it: white over the bar, faint ink past it. The split is
 * the bar's visible end (`minWidth` or the value, whichever is wider), not the value: short bars are
 * padded to a minimum width, so part of the range right of the value still sits on the bar. Two copies
 * of the range are drawn, each clipped to its side of that edge.
 *
 * The ring marks the value itself, so the range is always centred on the number shown. Only on a bar
 * longer than its minimum width does it tuck a few px back into the rounded end (fading in as the bar
 * grows); on a padded short bar it sits exactly at the value (3% → 3% of the track), never at the
 * padded end, so the caps around it are true to the numbers.
 */
const RING_INSET = 6; // px back into the rounded end, on bars longer than their minimum width
const RING_EDGE = 4; // px: keep a 0% ring fully visible at the track's left edge

export function RangeEnd({ value, ci, color, minWidth }: { value: number; ci: [number, number]; color: string; minWidth: string }) {
  const lo = Math.max(0, Math.min(ci[0], value)) * 100;
  const hi = Math.min(1, Math.max(ci[1], value)) * 100;
  const barEnd = `max(${minWidth}, ${value * 100}%)`;
  const v = `${value * 100}%`;
  const ring = `max(${RING_EDGE}px, calc(${v} - min(${RING_INSET}px, max(0px, ${v} - ${minWidth}))))`;
  const range = (stroke: string) => (
    <>
      <span className="absolute top-1/2 h-px -translate-y-1/2" style={{ left: `${lo}%`, width: `${hi - lo}%`, background: stroke }} />
      {lo > 0 && <span className="absolute top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2" style={{ left: `${lo}%`, background: stroke }} />}
      <span className="absolute top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2" style={{ left: `${hi}%`, background: stroke }} />
    </>
  );
  return (
    <span className="pointer-events-none absolute inset-0 z-[2]" aria-hidden>
      <span className="absolute inset-0" style={{ clipPath: `inset(0 calc(100% - ${barEnd}) 0 0)` }}>{range("rgba(255,255,255,0.8)")}</span>
      <span className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${barEnd})` }}>{range("rgba(59,47,92,0.35)")}</span>
      <span className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white" style={{ left: ring, boxShadow: `0 0 0 1.5px ${color}` }} />
    </span>
  );
}
