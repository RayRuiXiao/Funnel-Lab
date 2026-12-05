// Top navbar, laid out like Tracksuit's: logo left, sections centred, brand block right, all
// full width, including when the Ask AI sidebar is docked (it sits under the navbar). It sizes
// to its own width (container queries):
//   wide   → one row: logo · sections · brand
//   narrow → menu button + logo · brand; sections open from the menu
// The brand block never wraps onto its own row; it truncates as a last resort.
import { Menu, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CategoryView } from "../api.ts";

export interface NavRoute { path: string; section: string; tab: string }

export function Navbar({ view, routes, current }: { view?: CategoryView; routes: NavRoute[]; current: NavRoute }) {
  const sections = [...new Set(routes.map((r) => r.section))];
  const hrefFor = (s: string) => `#/${routes.find((r) => r.section === s)!.path}`;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMenuOpen(false), [current.path]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  return (
    <header className="@container bg-header text-white">
      <div className="flex items-center gap-3 px-4 pt-3 @2xl:px-8 @4xl:gap-6">
        {/* Narrow: sections live behind this menu. */}
        <div ref={menuRef} className="relative -mb-0.5 pb-2.5 @4xl:hidden">
          <button
            onClick={() => setMenuOpen((o) => !o)}
            aria-expanded={menuOpen}
            aria-label="Sections menu"
            className="flex items-center rounded-lg p-1.5 hover:bg-white/15"
          >
            {menuOpen ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
          </button>
          {menuOpen && (
            <nav aria-label="Sections" className="absolute left-0 top-full z-40 mt-1 min-w-48 overflow-hidden rounded-xl bg-white py-1 text-sm text-ink shadow-xl">
              {sections.map((s) => (
                <a
                  key={s}
                  href={hrefFor(s)}
                  className={`block px-4 py-2 hover:bg-lavender-50 ${current.section === s ? "bg-lavender-100 font-semibold text-lavender-700" : ""}`}
                >
                  {s}
                </a>
              ))}
            </nav>
          )}
        </div>

        {/* Wordmark only, like Tracksuit's header; the flask mark is the favicon. */}
        <a
          href="#/funnel/overview"
          className="shrink-0 whitespace-nowrap pb-2.5 font-display text-[22px] font-normal leading-none tracking-[-0.015em] @md:text-[26px]"
          aria-label="Funnel Lab home"
        >
          Funnel Lab
        </a>

        {/* Wide: sections inline and centred. */}
        <nav aria-label="Sections" className="hidden flex-1 justify-center gap-6 text-sm @4xl:flex">
          {sections.map((s) => (
            <a
              key={s}
              href={hrefFor(s)}
              className={`whitespace-nowrap border-b-2 pb-2.5 ${current.section === s ? "border-white font-semibold" : "border-transparent opacity-80 hover:opacity-100"}`}
            >
              {s}
            </a>
          ))}
        </nav>

        {view && (
          // Like Tracksuit's "Monzo / Personal Banking, UK". "market" keeps it clear this is the
          // market tracked, not where the brand is from.
          <div className="ml-auto min-w-0 pb-2.5 text-right text-xs leading-snug @4xl:ml-0 @4xl:shrink-0" title={`${view.category.name} · ${view.geography.name} market`}>
            <div className="truncate font-semibold">{view.brand.name}</div>
            <div className="line-clamp-2 opacity-80 @md:truncate">
              {view.category.name}, <span className="@5xl:hidden">{view.geography.id.toUpperCase()}</span>
              <span className="hidden @5xl:inline">{view.geography.name}</span> market
            </div>
          </div>
        )}
      </div>

      <div className="flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] @2xl:px-8">
        {routes.filter((r) => r.section === current.section).map((r) => (
          <a
            key={r.path}
            href={`#/${r.path}`}
            className={`shrink-0 whitespace-nowrap rounded-t-lg px-3 py-1.5 text-xs ${r.path === current.path ? "bg-cream font-semibold text-ink" : "text-white/85 hover:text-white"}`}
          >
            {r.tab}
          </a>
        ))}
      </div>
    </header>
  );
}
