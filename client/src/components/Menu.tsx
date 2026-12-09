// Dropdowns styled like Tracksuit's dashboard: a labelled trigger ("Date range / Sep 2026 — Nov 2026")
// that opens a cream panel directly beneath it, with plain rows, a soft lavender highlight on the
// selected row, small section labels, and an optional note. One kit, used by every page.
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

type Children = ReactNode | ((close: () => void) => ReactNode);

export function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/** `up`: opens above its trigger (for one at the bottom of a card). */
export const Panel = ({ children, width, align = "left", up }: { children: ReactNode; width: string; align?: "left" | "right"; up?: boolean }) => (
  <div
    role="menu"
    className={`absolute z-30 ${up ? "bottom-full mb-1" : "top-full mt-1"} ${align === "right" ? "right-0" : "left-0"} ${width} max-w-[calc(100vw-2rem)] rounded-xl border border-[#e4dfec] bg-[#fbf9f5] py-1.5 shadow-[0_8px_24px_rgba(59,47,92,0.12)]`}
  >
    {children}
  </div>
);

/** The filter-row dropdown: small label above the value, chevron on the right. */
/** `shrink`: starts narrow and grows into spare room (value truncates), so a filter row fits on one line where it can. */
export function Dropdown({ label, value, children, width = "w-64", align, shrink }: { label: string; value: string; children: Children; width?: string; align?: "left" | "right"; shrink?: boolean }) {
  const { open, setOpen, ref } = usePopover();
  return (
    <div className={`relative ${shrink ? "min-w-32 max-w-72 shrink grow basis-32" : "shrink-0"}`} ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`flex h-12 w-full max-w-72 items-center ${shrink ? "min-w-0" : "min-w-40"} justify-between gap-3 rounded-xl border bg-white px-3.5 text-left transition ${open ? "border-lavender-500" : "border-[#e4dfec] hover:border-lavender-300"}`}
      >
        <span className="min-w-0">
          <span className="block text-[10px] leading-tight text-ink-soft">{label}</span>
          <span className="block truncate text-sm leading-snug">{value}</span>
        </span>
        <ChevronDown className={`size-4 shrink-0 text-ink transition ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && <Panel width={width} align={align}>{typeof children === "function" ? children(() => setOpen(false)) : children}</Panel>}
    </div>
  );
}

/** A heading with an inline choice, e.g. "Show trends for: Awareness ⌄". */
export function TitleDropdown({ value, children, width = "w-60" }: { value: string; children: Children; width?: string }) {
  const { open, setOpen, ref } = usePopover();
  return (
    <span className="relative inline-flex" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" className="inline-flex items-center gap-1.5 text-lavender-500 hover:text-lavender-700">
        {value}
        <ChevronDown className={`size-5 transition ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && (
        <div className="text-base font-normal">
          <Panel width={width}>{typeof children === "function" ? children(() => setOpen(false)) : children}</Panel>
        </div>
      )}
    </span>
  );
}

/** A choice inside small text, underlined like a link, e.g. "3-month rolling average ⌄" under a chart (its menu opens above it). */
export function TextDropdown({ value, children, width = "w-56", label }: { value: string; children: Children; width?: string; label?: string }) {
  const { open, setOpen, ref } = usePopover();
  return (
    <span className="relative inline-flex" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={label ? `${label}: ${value}` : undefined}
        className="inline-flex items-center gap-0.5 text-ink underline decoration-ink-soft/60 underline-offset-2 hover:text-lavender-700 hover:decoration-lavender-700"
      >
        {value}
        <ChevronDown className={`size-3.5 transition ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && <Panel width={width} up>{typeof children === "function" ? children(() => setOpen(false)) : children}</Panel>}
    </span>
  );
}

/**
 * A pill like Tracksuit's actions above a chart: `light` (Summarize, Display), `filled` (Share, the
 * main action) or `white` (Display on a lavender card, as on Conversion).
 */
export type PillTone = "light" | "filled" | "white";
const PILL_TONE: Record<PillTone, string> = {
  light: "bg-lavender-100 font-medium text-lavender-700 hover:bg-[#d9cff4]",
  filled: "bg-lavender-700 font-medium text-white hover:bg-[#4f3d87]",
  white: "border border-[#e4dfec] bg-white hover:border-lavender-300",
};
/** `small`: a pill inside a panel or note (Rerun). */
export const pillClass = (tone: PillTone, small = false) =>
  `flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full transition ${small ? "h-7 px-2.5 text-xs" : "h-9 px-3.5 text-sm"} ${PILL_TONE[tone]}`;

/** A pill that opens a menu beneath it: icon, label, chevron. */
export function PillMenu({ icon: Icon, label, tone = "light", width = "w-64", align = "right", children }: {
  icon: LucideIcon; label: string; tone?: PillTone; width?: string; align?: "left" | "right"; children: Children;
}) {
  const { open, setOpen, ref } = usePopover();
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" className={pillClass(tone)}>
        <Icon className="size-4" aria-hidden />
        {label}
        <ChevronDown className={`size-4 transition ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && <Panel width={width} align={align}>{typeof children === "function" ? children(() => setOpen(false)) : children}</Panel>}
    </div>
  );
}

/** A round radio row, e.g. Display's "Recommended" (on when every option below it is ticked). */
export function MenuRadio({ checked, onClick, children }: { checked: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={onClick}
      className="mx-1.5 flex w-[calc(100%-0.75rem)] items-start gap-2.5 rounded-lg px-3 py-1.5 text-left text-sm hover:bg-lavender-50"
    >
      <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border ${checked ? "border-lavender-700" : "border-[#cfc7de] bg-white"}`}>
        {checked && <span className="size-2 rounded-full bg-lavender-700" />}
      </span>
      <span>{children}</span>
    </button>
  );
}

/** One choice. `selected` gets the lavender highlight; `disabled` is greyed with an explanation. */
export function MenuItem({ children, selected, disabled, onClick, title }: { children: ReactNode; selected?: boolean; disabled?: boolean; onClick?: () => void; title?: string }) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      title={title}
      data-selected={selected || undefined}
      className={`mx-1.5 flex w-[calc(100%-0.75rem)] items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ${
        disabled ? "cursor-not-allowed text-ink-soft/45" : selected ? "bg-lavender-100 font-semibold" : "hover:bg-lavender-50"
      }`}
    >
      {children}
    </button>
  );
}

/** A tick-box row for multi-select lists (brands, demographic values). */
export function MenuCheck({ children, checked, disabled, onChange }: { children: ReactNode; checked: boolean; disabled?: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={onChange}
      className={`mx-1.5 flex w-[calc(100%-0.75rem)] items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-sm ${disabled ? "cursor-default" : "hover:bg-lavender-50"}`}
    >
      <span className={`flex size-4 shrink-0 items-center justify-center rounded border ${checked ? "border-lavender-700 bg-lavender-700 text-white" : "border-[#cfc7de] bg-white"} ${disabled ? "opacity-60" : ""}`}>
        {checked && <Check className="size-3" strokeWidth={3} aria-hidden />}
      </span>
      {children}
    </button>
  );
}

export const MenuLabel = ({ children }: { children: ReactNode }) => <p className="px-4 pb-1 pt-2 text-[11px] text-ink-soft">{children}</p>;
export const MenuDivider = () => <hr className="mx-3 my-1.5 border-[#ece7f3]" />;
export const MenuNote = ({ children }: { children: ReactNode }) => (
  <p className="mx-2 mb-1.5 rounded-lg bg-[#efecf3] px-3 py-2 text-[11px] leading-snug text-ink-soft">{children}</p>
);

/** A collapsible group inside a menu (one per demographic dimension, as in Tracksuit). */
export function MenuGroup({ label, count, children, defaultOpen }: { label: string; count?: number; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <div className="border-b border-[#ece7f3] last:border-b-0">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center justify-between px-4 py-2.5 text-left text-sm hover:bg-lavender-50/60">
        <span>
          {label}
          {!!count && <span className="ml-1.5 rounded-full bg-lavender-100 px-1.5 text-[10px] font-semibold text-lavender-700">{count}</span>}
        </span>
        <ChevronDown className={`size-4 text-ink-soft transition ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && <div className="pb-1.5">{children}</div>}
    </div>
  );
}
