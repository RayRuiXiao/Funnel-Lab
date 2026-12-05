// Likely ranges, shown the same way on every chart: only when a value rests on under 200 people
// (Directional or Insufficient), as a soft shape over the range, with the numbers on hover.
//   Timeline   → a shaded band for one brand, hollow dots
//   Bars       → |--•--| over the bar: caps at the low and high ends, a dot at the value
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
 * Likely range for a weak bar, drawn over the bar's track (which must be `relative`) as |--•--|:
 * caps at the low and high ends, a line between, and a dot at the value. A white halo under the
 * dark strokes keeps it readable on light and dark bars alike.
 */
export function RangeEnd({ value, ci }: { value: number; ci: [number, number] }) {
  const lo = Math.max(0, Math.min(ci[0], value)) * 100;
  const hi = Math.min(1, Math.max(ci[1], value)) * 100;
  const v = value * 100;
  const strokes = (color: string, width: number) => (
    <g stroke={color} strokeWidth={width} strokeLinecap="round">
      <line x1={`${lo}%`} x2={`${hi}%`} y1="50%" y2="50%" />
      <line x1={`${lo}%`} x2={`${lo}%`} y1="28%" y2="72%" />
      <line x1={`${hi}%`} x2={`${hi}%`} y1="28%" y2="72%" />
    </g>
  );
  return (
    <svg className="pointer-events-none absolute inset-0 z-[2] h-full w-full overflow-visible" aria-hidden>
      {strokes("rgba(255,255,255,0.85)", 4)}
      {strokes("#3b2f5c", 1.5)}
      <circle cx={`${v}%`} cy="50%" r="3.5" fill="white" stroke="#3b2f5c" strokeWidth="1.5" />
    </svg>
  );
}
