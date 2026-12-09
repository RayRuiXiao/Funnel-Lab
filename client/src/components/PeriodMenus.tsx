// The period controls, as in Tracksuit. Snapshot pages (one figure per brand) choose a "Date range";
// the Timeline chooses its "Rolling period" (the months the chart shows) in the filter row, and its
// rolling average in the underlined note under the chart's axis. They change different parts of the
// view state (range / trend), so one never turns into the other.
import { useState } from "react";
import { WAVES, monthLabel, rangeLabel } from "../../../lib/domain.ts";
import {
  RANGE_PRESETS, ROLLING, TREND_SPANS, lastMonths, pickMonth, presetOf, shownRange, trendWaves, useView, type DateRange,
} from "../state.ts";
import { Dropdown, MenuDivider, MenuItem, MenuLabel, MenuNote, TextDropdown } from "./Menu.tsx";

const months = (m: number) => (m === 1 ? "1 month" : `${m} months`);
export const rollingLabel = (m: number) => (m === 1 ? "No rolling average" : `${m}-month rolling average`);

/**
 * Survey months (indexes into WAVES) by calendar year, the latest year first, so month lists open on the
 * latest months. `order` is the months' order inside a year: newest first for lists, oldest first for grids.
 */
export function byYear(waves: readonly number[], order: "newest" | "oldest" = "newest"): { year: string; waves: number[] }[] {
  const years = new Map<string, number[]>();
  for (const w of [...waves].sort((a, b) => a - b)) {
    const y = WAVES[w].slice(0, 4);
    years.set(y, [...(years.get(y) ?? []), w]);
  }
  return [...years].reverse().map(([year, ws]) => ({ year, waves: order === "newest" ? ws.reverse() : ws }));
}

/** Scrolls a list so its selected item is in view when it opens (without scrolling the page). */
const showSelected = (el: HTMLElement | null) => {
  const item = el?.querySelector<HTMLElement>("[data-selected]");
  if (el && item) el.scrollTop = Math.max(0, item.offsetTop - (el.clientHeight - item.offsetHeight) / 2);
};

/** A dropdown's month list: newest first, a heading per year, opened on the selected month. */
export function MonthMenuList({ months: list, selected, onPick, className = "max-h-56" }: {
  months: readonly number[]; selected: number; onPick: (wave: number) => void; className?: string;
}) {
  const groups = byYear(list);
  return (
    <div ref={showSelected} className={`relative overflow-y-auto ${className}`}>
      {groups.map((g) => (
        <div key={g.year} role="group" aria-label={g.year}>
          {groups.length > 1 && <MenuLabel>{g.year}</MenuLabel>}
          {g.waves.map((w) => (
            <MenuItem key={w} selected={w === selected} onClick={() => onPick(w)}>{monthLabel(w)}</MenuItem>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The filter row's period: a Date range on snapshot pages, the Rolling period on the Timeline. */
export function PeriodDropdown() {
  const { kind } = useView();
  return kind === "trend" ? <RollingPeriodDropdown /> : <DateRangeDropdown />;
}

/** Snapshot pages: a preset (the last 3, 6 or 12 months) or any first and last month. */
export function DateRangeDropdown() {
  const { state, set } = useView();
  const r = state.range;
  const preset = presetOf(r);
  return (
    <Dropdown label="Date range" value={rangeLabel(r.from, r.to)} width="w-72">
      {(close) => (
        <>
          <div className="pt-1">
            {RANGE_PRESETS.map((n) => (
              <MenuItem key={n} selected={preset === n} onClick={() => { set({ range: lastMonths(n) }); close(); }}>
                Last {months(n)}
              </MenuItem>
            ))}
          </div>
          <MenuDivider />
          <MenuLabel>Custom</MenuLabel>
          <MonthRangePicker value={r} onPick={(range) => { set({ range }); close(); }} />
        </>
      )}
    </Dropdown>
  );
}

/** Click a first month, then a last one (either order); the months between light up as you go. */
export function MonthRangePicker({ value, onPick }: { value: DateRange; onPick: (r: DateRange) => void }) {
  const [anchor, setAnchor] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const shown = shownRange(value, anchor, hover);
  const pick = (i: number) => {
    const next = pickMonth(anchor, i);
    if ("range" in next) onPick(next.range);
    else setAnchor(next.anchor);
  };
  // A year per block, the latest first, so the grid opens on the latest months; earlier years scroll below.
  const years = byYear(WAVES.map((_, i) => i), "oldest");
  return (
    <div className="px-3 pb-1.5">
      <div className="max-h-64 overflow-y-auto" onMouseLeave={() => setHover(null)}>
        {years.map((g) => (
          <div key={g.year} role="group" aria-label={g.year}>
            {years.length > 1 && <p className="px-1 pb-1 pt-1.5 text-[11px] text-ink-soft">{g.year}</p>}
            <div className="grid grid-cols-3 gap-1">
              {g.waves.map((i) => {
                const edge = i === shown.from || i === shown.to;
                const inside = i > shown.from && i < shown.to;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => pick(i)}
                    onMouseEnter={() => setHover(i)}
                    onFocus={() => setHover(i)}
                    aria-pressed={edge || inside}
                    className={`rounded-lg px-1 py-1.5 text-xs transition ${
                      edge ? "bg-lavender-700 font-semibold text-white" : inside ? "bg-lavender-100 text-ink" : "text-ink hover:bg-lavender-50"
                    }`}
                  >
                    {monthLabel(i)}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <p className="mt-2 px-1 text-[11px] text-ink-soft" aria-live="polite">
        {anchor === null ? "Pick the first month, then the last." : `From ${monthLabel(anchor)}: now pick the last month.`}
      </p>
    </div>
  );
}

/** The Timeline: how many months the chart shows, and the month it ends. */
export function RollingPeriodDropdown() {
  const { state, set } = useView();
  const t = state.trend;
  const w = trendWaves(t);
  return (
    <Dropdown label="Rolling period" value={rangeLabel(w[0], t.to)} width="w-60">
      <MenuLabel>Show</MenuLabel>
      {TREND_SPANS.map((n) => (
        <MenuItem key={n} selected={t.months === n} onClick={() => set({ trend: { ...t, months: n } })}>
          Last {months(n)}
        </MenuItem>
      ))}
      <MenuDivider />
      <MenuLabel>Ending</MenuLabel>
      <MonthMenuList months={WAVES.map((_, i) => i)} selected={t.to} onPick={(i) => set({ trend: { ...t, to: i } })} className="max-h-48" />
      {w.length < t.months && <MenuNote>The survey starts in {monthLabel(0)}, so this shows {months(w.length)}.</MenuNote>}
    </Dropdown>
  );
}

/** The Timeline's rolling average, chosen from the note under the chart's axis (as in Tracksuit). */
export function RollingAverageDropdown() {
  const { state, set } = useView();
  const t = state.trend;
  return (
    <TextDropdown value={rollingLabel(t.rolling)} label="Each point shows">
      {(close) => (
        <>
          <MenuLabel>Each point shows</MenuLabel>
          {ROLLING.map((m) => (
            <MenuItem key={m} selected={t.rolling === m} onClick={() => { set({ trend: { ...t, rolling: m } }); close(); }}>
              {rollingLabel(m)}
            </MenuItem>
          ))}
          <MenuNote>Longer averages are steadier, but slower to show change. Points that share months can't show a real change.</MenuNote>
        </>
      )}
    </TextDropdown>
  );
}
