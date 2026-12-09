import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { API_BASE, api } from "./api.ts";
import { AskPanel, type AskMode } from "./components/AskPanel.tsx";
import { FilterBar } from "./components/FilterBar.tsx";
import { Navbar } from "./components/Navbar.tsx";
import { Comparison } from "./pages/Comparison.tsx";
import { Conversion } from "./pages/Conversion.tsx";
import { FunnelOverview } from "./pages/FunnelOverview.tsx";
import { Profile } from "./pages/Profile.tsx";
import { Statements } from "./pages/Statements.tsx";
import { Timeline } from "./pages/Timeline.tsx";
import { hashQuery, viewFromLink } from "./share.ts";
import { OPEN_PARAM, ViewContext, initialState, periodKind, useHashParam, type ViewState } from "./state.ts";
import { API_ERROR, API_OK, RETRY, useAsync } from "./useAsync.ts";

// ownFilters: the page puts its own title above the filter row (Tracksuit's layout), so App doesn't render one.
interface Route { path: string; section: string; tab: string; render: () => ReactNode; brandsFilter?: boolean; demographicsFilter?: boolean; ownFilters?: boolean }
const ROUTES: Route[] = [
  { path: "funnel/overview", section: "Funnel", tab: "Overview", render: () => <FunnelOverview />, ownFilters: true },
  { path: "funnel/timeline", section: "Funnel", tab: "Timeline", render: () => <Timeline />, ownFilters: true },
  { path: "funnel/comparison", section: "Funnel", tab: "Comparison", render: () => <Comparison />, ownFilters: true },
  { path: "conversion", section: "Conversion", tab: "Overview", render: () => <Conversion /> },
  { path: "statements", section: "Statements", tab: "Overview", render: () => <Statements />, ownFilters: true },
  { path: "category/profile", section: "Category", tab: "Profile", render: () => <Profile />, ownFilters: true },
];

function useHashRoute() {
  // Strip "?metric=…" so links from Ask AI land on the right page.
  const read = () => window.location.hash.replace(/^#\/?/, "").split("?")[0] || ROUTES[0].path;
  const [path, setPath] = useState(read);
  useEffect(() => {
    const on = () => setPath(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return ROUTES.find((r) => r.path === path) ?? ROUTES[0];
}

function useApiStatus() {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const onError = (e: Event) => setError((e as CustomEvent<string>).detail);
    const onOk = () => setError(null);
    window.addEventListener(API_ERROR, onError);
    window.addEventListener(API_OK, onOk);
    return () => {
      window.removeEventListener(API_ERROR, onError);
      window.removeEventListener(API_OK, onOk);
    };
  }, []);
  return error;
}

const ASK_KEY = "funnel-lab:ask-mode";
function useAskMode() {
  const [mode, setMode] = useState<AskMode>(() => {
    try {
      const v = localStorage.getItem(ASK_KEY);
      return v === "docked" ? "docked" : "closed"; // a floating window doesn't reopen by itself on reload
    } catch {
      return "closed";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(ASK_KEY, mode);
    } catch {
      /* storage unavailable: still works, just not remembered */
    }
  }, [mode]);
  return [mode, setMode] as const;
}

export function App() {
  const views = useAsync(() => api.categoryViews(), []);
  const view = views.data?.[0];
  const route = useHashRoute();
  const apiError = useApiStatus();
  const [askMode, setAskMode] = useAskMode();

  // A view link from Ask AI sets a new OPEN_PARAM on each click: keying the page on it remounts the
  // page, so it opens exactly as linked even when you're already on it with other things toggled.
  const opened = useHashParam(OPEN_PARAM);

  // The page's kind of period: a date range on snapshot pages, a span and rolling average on the Timeline.
  const kind = periodKind(route.path);
  const [state, setState] = useState<ViewState | null>(null);
  useEffect(() => {
    // A share link opens its own period, filters and brands (see share.ts); anything else starts at the defaults.
    if (view && !state) setState(viewFromLink(hashQuery(), kind, initialState(view.id)) ?? initialState(view.id));
  }, [view, state, kind]);
  const set = useCallback((patch: Partial<ViewState>) => setState((s) => (s ? { ...s, ...patch } : s)), []);
  // A share link pasted into this tab: the hash changes, so apply its view state too. Ask AI's links
  // carry no period, so they're left to set the state themselves.
  useEffect(() => {
    const onHash = () => {
      const path = window.location.hash.replace(/^#\/?/, "").split("?")[0];
      setState((s) => (s ? viewFromLink(hashQuery(), periodKind(path), s) ?? s : s));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const ctx = useMemo(() => (state ? { state, set, kind } : null), [state, set, kind]);

  const navbar = <Navbar view={view} routes={ROUTES} current={route} />;
  const dashboard = (
    <main className="mx-auto max-w-6xl space-y-4 px-4 py-5">
      {apiError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-red-100 px-4 py-3 text-sm text-red-ok">
          <span className="flex-1">
            Couldn't load data: {apiError}.{" "}
            {API_BASE || import.meta.env.PROD ? (
              "The API sleeps when nobody has used it for a while and takes up to a minute to wake. Retry shortly."
            ) : (
              <>Check the API is running (<code>npm run dev</code>).</>
            )}
          </span>
          <button onClick={() => window.dispatchEvent(new Event(RETRY))} className="rounded-full bg-white px-3 py-1 font-semibold">
            Retry
          </button>
        </div>
      )}
      {ctx && (
        <>
          {/* The reliability chip sits in each chart card's "Filtered by" line, not here. */}
          {!route.ownFilters && <FilterBar showBrands={route.brandsFilter !== false} showDemographics={route.demographicsFilter !== false} />}
          <Fragment key={`${route.path}|${opened ?? ""}`}>{route.render()}</Fragment>
        </>
      )}
    </main>
  );

  if (!ctx) return <div className="min-h-screen">{navbar}{dashboard}</div>;
  // Ask AI: launcher at the bottom right → floating window → docked sidebar. Docked, the page
  // becomes a fixed-height shell (as in Tracksuit): the navbar stays across the top, the dashboard
  // scrolls in its own column, and the sidebar fills the space under the navbar on the right.
  // One mounted component, so the conversation survives every switch.
  const docked = askMode === "docked";
  return (
    <ViewContext.Provider value={ctx}>
      <div className={docked ? "flex h-dvh flex-col" : "min-h-screen"}>
        {navbar}
        <div className={docked ? "flex min-h-0 flex-1" : undefined}>
          <div className={docked ? "min-w-0 flex-1 overflow-y-auto" : undefined}>{dashboard}</div>
          <AskPanel mode={askMode} onMode={setAskMode} />
        </div>
      </div>
    </ViewContext.Provider>
  );
}
