import type { ReactNode } from "react";

/**
 * A chart card's "Filtered by: …" line (period, demographics, category, market), as in Tracksuit,
 * with the reliability chip at the card's right edge. It sizes to the card (a container query):
 *   wide   (36rem and up) → the full chip beside the text: "● Reliable · 1,939 people ›"
 *   medium (28–36rem)     → a shorter chip beside the text: "● Reliable ›"
 *   narrow (under 28rem)  → the full chip on its own line under the text, still on the right
 * The text takes what's left and wraps, so the chip never covers it or makes the card wider.
 */
export function FilteredBy({ parts, reliability, className = "" }: { parts: string[]; reliability?: ReactNode; className?: string }) {
  return (
    <div className={`@container ${className}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <p className="min-w-0 grow basis-full text-[11px] text-ink-soft @md:basis-0">Filtered by: {parts.join("  |  ")}</p>
        {reliability && <div className="ml-auto shrink-0">{reliability}</div>}
      </div>
    </div>
  );
}
