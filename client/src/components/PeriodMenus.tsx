// The period controls, as in Tracksuit. Snapshot pages (one figure per brand) choose a "Date range";
// the Timeline chooses its "Rolling period" (the months the chart shows) in the filter row, and its
// rolling average in the underlined note under the chart's axis. They change different parts of the
// view state (range / trend), so one never turns into the other.
import { useState } from "react";
import { LATEST_WAVE, WAVES, monthLabel, rangeLabel } from "../../../lib/domain.ts";
import { RANGE_PRESETS, ROLLING, TREND_SPANS, lastMonths, rangeMonths, trendWaves, useView, type DateRange } from "../state.ts";
import { Dropdown, MenuDivider, MenuItem, MenuLabel, MenuNote, TextDropdown } from "./Menu.tsx";

const months = (m: number) => (m === 1 ? "1 month" : `${m} months`);
export const rollingLabel = (m: number) => (m === 1 ? "Single months" : `${m}-month rolling average`);

/** The filter row's period: a Date range on snapshot pages, the Rolling period on the Timeline. */
export function PeriodDropdown() {
  const { kind } = useView();
  return kind === "trend" ? <RollingPeriodDropdown /> : <DateRangeDropdown />;
}

/** Snapshot pages: a preset (the last 3, 6 or 12 months) or any first and last month. */
export function DateRangeDropdown() {
  const { state, set } = useView();
  const r = state.range;
  return (
    <Dropdown label="Date range" value={rangeLabel(r.from, r.to)} width="w-72">
      {(close) => (
        <>
          <div className="pt-1">
            {RANGE_PRESETS.map((n) => (
              <MenuItem key={n} selected={r.to === LATEST_WAVE && rangeMonths(r) === n} onClick={() => { set({ range: lastMonths(n) }); close(); }}>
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
  const other = hover ?? anchor;
  const shown = anchor === null || other === null ? value : { from: Math.min(anchor, other), to: Math.max(anchor, other) };
  const pick = (i: number) => (anchor === null ? setAnchor(i) : onPick({ from: Math.min(anchor, i), to: Math.max(anchor, i) }));
  return (
    <div className="px-3 pb-1.5">
      <div className="grid grid-cols-3 gap-1" onMouseLeave={() => setHover(null)}>
        {WAVES.map((_, i) => {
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
      <div className="max-h-48 overflow-auto">
        {WAVES.map((_, i) => i).filter((i) => i >= 2).reverse().map((i) => (
          <MenuItem key={i} selected={t.to === i} onClick={() => set({ trend: { ...t, to: i } })}>
            {monthLabel(i)}
          </MenuItem>
        ))}
      </div>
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
          <MenuNote>Longer averages are steadier, but slower to show change.</MenuNote>
        </>
      )}
    </TextDropdown>
  );
}
