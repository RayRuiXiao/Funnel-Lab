import { FlaskConical } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { AskPanel, type AskMode } from "./components/AskPanel.tsx";
import { FilterBar } from "./components/FilterBar.tsx";
import { ReliabilityMeter } from "./components/ReliabilityMeter.tsx";
import { Conversion } from "./pages/Conversion.tsx";
import { Diagnose } from "./pages/Diagnose.tsx";
import { FunnelOverview } from "./pages/FunnelOverview.tsx";
import { Profile } from "./pages/Profile.tsx";
import { Statements } from "./pages/Statements.tsx";
import { Timeline } from "./pages/Timeline.tsx";
import { ViewContext, initialState, type ViewState } from "./state.ts";
import { API_ERROR, API_OK, RETRY, useAsync } from "./useAsync.ts";

interface Route { path: string; section: string; tab: string; render: () => ReactNode; brandsFilter?: boolean; demographicsFilter?: boolean }
const ROUTES: Route[] = [
  { path: "funnel/overview", section: "Funnel", tab: "Overview", render: () => <FunnelOverview />, brandsFilter: false },
  { path: "funnel/timeline", section: "Funnel", tab: "Timeline", render: () => <Timeline /> },
  { path: "conversion", section: "Conversion", tab: "Overview", render: () => <Conversion /> },
  { path: "statements", section: "Statements", tab: "Overview", render: () => <Statements /> },
  { path: "category/profile", section: "Category", tab: "Profile", render: () => <Profile />, brandsFilter: false, demographicsFilter: false },
  // Funnel Lab twist: root-cause diagnosis (not in Tracksuit's dashboard).
  { path: "diagnose", section: "Why? ✦", tab: "Diagnose", render: () => <Diagnose />, brandsFilter: false },
];
const SECTIONS = [...new Set(ROUTES.map((r) => r.section))];

function useHashRoute() {
  const read = () => window.location.hash.replace(/^#\/?/, "") || ROUTES[0].path;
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

  const [state, setState] = useState<ViewState | null>(null);
  useEffect(() => {
    if (view && !state) setState(initialState(view.id));
  }, [view, state]);
  const set = useCallback((patch: Partial<ViewState>) => setState((s) => (s ? { ...s, ...patch } : s)), []);
  const ctx = useMemo(() => (state ? { state, set } : null), [state, set]);

  const dashboard = (
    <div className="min-w-0 flex-1">
      <header className="bg-header text-white">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-4 pt-3">
          <a href="#/funnel/overview" className="flex shrink-0 items-center gap-2 whitespace-nowrap text-xl font-semibold tracking-tight">
            <FlaskConical className="size-5" aria-hidden /> Funnel Lab
          </a>
          <nav className="flex flex-1 justify-center gap-5 text-sm" aria-label="Sections">
            {SECTIONS.map((s) => (
              <a
                key={s}
                href={`#/${ROUTES.find((r) => r.section === s)!.path}`}
                className={`whitespace-nowrap border-b-2 pb-2 ${route.section === s ? "border-white font-semibold" : "border-transparent opacity-80 hover:opacity-100"}`}
              >
                {s}
              </a>
            ))}
          </nav>
          {view && (
            <div className="pb-2 text-right text-xs leading-tight">
              <div className="font-semibold">{view.brand.name}</div>
              <div className="opacity-80">Tracking: {view.category.name} · {view.geography.name} market</div>
            </div>
          )}
        </div>
        <div className="mx-auto flex max-w-6xl gap-1 px-4">
          {ROUTES.filter((r) => r.section === route.section).map((r) => (
            <a
              key={r.path}
              href={`#/${r.path}`}
              className={`rounded-t-lg px-3 py-1.5 text-xs ${r.path === route.path ? "bg-cream text-ink font-semibold" : "text-white/85 hover:text-white"}`}
            >
              {r.tab}
            </a>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 px-4 py-5">
        {apiError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-red-100 px-4 py-3 text-sm text-red-ok">
            <span className="flex-1">
              Couldn't load data: {apiError}. Check the API is running (<code>npm run dev</code>).
            </span>
            <button onClick={() => window.dispatchEvent(new Event(RETRY))} className="rounded-full bg-white px-3 py-1 font-semibold">
              Retry
            </button>
          </div>
        )}
        {ctx && (
          <>
            <FilterBar
              showBrands={route.brandsFilter !== false}
              showDemographics={route.demographicsFilter !== false}
              right={route.demographicsFilter !== false ? <ReliabilityMeter /> : undefined}
            />
            {route.render()}
          </>
        )}
      </main>
    </div>
  );

  if (!ctx) return <div className="min-h-screen">{dashboard}</div>;
  // Ask AI: launcher at the bottom right → floating window → docked sidebar (its own column,
  // narrowing the dashboard). One mounted component, so the conversation survives every switch.
  return (
    <ViewContext.Provider value={ctx}>
      <div className="flex min-h-screen">
        {dashboard}
        <AskPanel mode={askMode} onMode={setAskMode} />
      </div>
    </ViewContext.Provider>
  );
}
