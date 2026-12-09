// The Timeline's Display menu: which of the chart's extras are drawn. Like Conversion's Display, the
// choice is kept while you move around the app. The Timeline's address carries it too
// (display=milestones,pills, or display=none), so a reload or a share link keeps it; a fresh visit to a
// plain #/funnel/timeline starts at Recommended (everything).

export const DISPLAY_OPTIONS = [
  { id: "milestones", label: "Milestones" },
  { id: "ranges", label: "Likely ranges" },
  { id: "badges", label: "Change badges" },
  { id: "pills", label: "Value pills" },
] as const;
export type DisplayOption = (typeof DISPLAY_OPTIONS)[number]["id"];
export const RECOMMENDED: DisplayOption[] = DISPLAY_OPTIONS.map((o) => o.id);

/** In the menu's order, without repeats. */
const ordered = (ids: string[]) => RECOMMENDED.filter((id) => ids.includes(id));

/** For a link: the options that are on, or "none". */
export const encodeDisplay = (on: DisplayOption[]) => ordered(on).join(",") || "none";

/** A link's display param, or null when it has none (then the remembered choice applies). Unknown options are ignored. */
export function parseDisplay(param: string | null): DisplayOption[] | null {
  if (param === null) return null;
  return param === "none" ? [] : ordered(param.split(","));
}

export const isRecommended = (on: DisplayOption[]) => RECOMMENDED.every((id) => on.includes(id));

// Kept while you move around the app (a reload reads it from the address instead).
let remembered: DisplayOption[] = RECOMMENDED;
export const rememberedDisplay = () => remembered;
export const rememberDisplay = (on: DisplayOption[]) => (remembered = ordered(on));
