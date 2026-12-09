// Summarize, as in Tracksuit's Timeline: a pill that opens a Summary panel on the right with a short,
// plain-language "What we know" about the trend on screen. The server works out the facts and writes
// every factual phrase; a model (optional) only arranges them (server/summary.ts). Change the view
// afterwards and the panel says the summary is out of date, with a button to rerun it.
// The panel takes a column beside the dashboard, as Tracksuit's does, so the chart, its legend and the
// actions above it stay in view; where the dashboard has no room to spare, it sits over the dashboard's
// right-hand side instead. Either way the Ask AI launcher and a docked chat stay usable.
import { Check, Copy, Lightbulb, Loader2, RotateCw, Sparkles, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BRANDS } from "../../../lib/domain.ts";
import { ApiRequestError, labs, type SummaryReply, type SummaryRequest } from "../api.ts";
import { copyText } from "../chartImage.ts";
import { inline } from "./Markdown.tsx";
import { pillClass } from "./Menu.tsx";

export const SUMMARIZE_TIP = "Run an AI summary of your trends, and rerun it for any filter.";

/** `disabled`: the reason there's nothing to summarise (shown as its tooltip). */
export function SummarizeButton({ onClick, disabled }: { onClick: () => void; disabled?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={!!disabled} title={disabled ?? SUMMARIZE_TIP} className={`${pillClass("light")} disabled:cursor-not-allowed disabled:opacity-50`}>
      <Sparkles className="size-4" aria-hidden />
      Summarize
    </button>
  );
}

/** Where App puts a page's side panel (see App). */
export const SidePanelContext = createContext<HTMLElement | null>(null);

/** A summary run for one request, with the words that describe what it covered. */
export interface SummaryRun { key: string; about: string[]; status: "loading" | "done" | "error"; reply?: SummaryReply; error?: string }

/** A request as a key: brands and filters as sets, so toggling one off and on again changes nothing. */
export const summaryKey = (req: SummaryRequest) =>
  JSON.stringify({
    ...req,
    brand_ids: BRANDS.map((b) => b.id).filter((id) => req.brand_ids.includes(id)),
    filters: [...req.filters].sort(),
  });

/**
 * Runs and keeps the latest summary. `run` asks for the trend on screen; a reply that arrives after a
 * newer run started is dropped.
 */
export function useSummary(viewId: string) {
  const [current, setCurrent] = useState<SummaryRun | null>(null);
  const run = useCallback(async (req: SummaryRequest, about: string[]) => {
    const key = summaryKey(req);
    setCurrent({ key, about, status: "loading" });
    try {
      const reply = await labs.summary(viewId, req);
      setCurrent((c) => (c?.key === key ? { key, about, status: "done", reply } : c));
    } catch (e) {
      const error = e instanceof ApiRequestError ? e.body.message : "Couldn't reach the server.";
      setCurrent((c) => (c?.key === key ? { key, about, status: "error", error } : c));
    }
  }, [viewId]);
  return { current, run };
}

/** The summary as plain text (no bold markers), for Copy text. */
export const summaryText = (about: string[], paragraphs: string[]) =>
  [`Summary: ${about.join(" | ")}`, ...paragraphs.map((p) => p.replace(/\*\*/g, ""))].join("\n\n");

const FALLBACK_NOTE: Record<NonNullable<SummaryReply["fallback"]>, string> = {
  no_model: "Written from the numbers alone: no AI model is set up here.",
  limit: "Written from the numbers alone: the AI limit has been reached for now.",
  model_error: "Written from the numbers alone: the AI model didn't answer this time.",
};

/**
 * The panel's frame. In App's side slot: a column beside the dashboard when the dashboard's column has
 * room for both (a container query on it), else over the dashboard's right-hand side; its content stays
 * in view as the page scrolls. Rendered on its own (tests): a drawer on the right.
 */
function Frame({ children }: { children: ReactNode }) {
  const slot = useContext(SidePanelContext);
  if (!slot) {
    return (
      <aside aria-label="Summary" className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-lavender-100 bg-cream shadow-[-12px_0_32px_rgba(59,47,92,0.12)] sm:w-[380px]">
        {children}
      </aside>
    );
  }
  return createPortal(
    <aside
      aria-label="Summary"
      className="absolute inset-y-0 right-0 z-20 w-full max-w-[380px] border-l border-lavender-100 bg-cream shadow-[-12px_0_32px_rgba(59,47,92,0.12)] @3xl/dash:static @3xl/dash:w-80 @3xl/dash:shrink-0 @3xl/dash:shadow-none @7xl/dash:w-[380px]"
    >
      {/* At most the window's height under the navbar, so its end (Copy text) is in view without scrolling the page. */}
      <div className="sticky top-0 flex max-h-[calc(100dvh-var(--nav-h,0px))] flex-col">{children}</div>
    </aside>,
    slot,
  );
}

/** The right-hand panel. `stale`: the view has changed since this summary was run. */
export function SummaryPanel({ run, stale, onRerun, onClose }: { run: SummaryRun; stale: boolean; onRerun: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    // Esc closes the panel, unless it's closing a menu (a filter, say) first.
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("[role=menu]") && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(t);
  }, [copied]);
  const reply = run.status === "done" ? run.reply : undefined;
  const loading = run.status === "loading";

  return (
    <Frame>
      <header className="flex items-center gap-2 px-5 pb-1 pt-5">
        <Sparkles className="size-5" aria-hidden />
        <h2 className="flex-1 font-semibold">Summary</h2>
        <button type="button" onClick={onClose} aria-label="Close summary" title="Close" className="rounded-full p-1.5 hover:bg-lavender-100">
          <X className="size-4" aria-hidden />
        </button>
      </header>
      {/* Room at the bottom, so the last lines scroll clear of the Ask AI launcher. */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-24">
        <p className="mt-2 text-sm italic leading-snug text-ink-soft">
          {reply?.source === "template" ? "This summary" : "This AI summary"} has been created based on the filters you have selected
        </p>
        <p className="mt-2 text-[11px] leading-snug text-ink-soft">{run.about.join("  |  ")}</p>

        {stale && !loading && (
          <div role="status" className="mt-3 flex items-center gap-3 rounded-xl bg-amber-50 px-3 py-2.5 text-xs text-amber-900 ring-1 ring-amber-200">
            <span className="flex-1">Out of date: the view has changed since this summary.</span>
            <button type="button" onClick={onRerun} className={pillClass("light", true)}>
              <RotateCw className="size-3.5" aria-hidden />
              Rerun
            </button>
          </div>
        )}

        <section aria-busy={loading} className="mt-4 rounded-3xl bg-lavender-50 p-5">
          <p className="mb-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-lavender-700">
            <Lightbulb className="size-4" aria-hidden />
            What we know
          </p>
          {loading && (
            <div className="space-y-2.5">
              <p className="flex items-center gap-2 text-sm text-lavender-700"><Loader2 className="size-4 animate-spin" aria-hidden /> Summarizing your trends…</p>
              {[100, 92, 96, 70].map((w, i) => <div key={i} className="h-3 animate-pulse rounded-full bg-lavender-100" style={{ width: `${w}%` }} />)}
            </div>
          )}
          {run.status === "error" && (
            <div className="space-y-2 text-sm">
              <p className="text-red-ok">Couldn't write a summary: {run.error}</p>
              <button type="button" onClick={onRerun} className={pillClass("light", true)}>
                <RotateCw className="size-3.5" aria-hidden />
                Try again
              </button>
            </div>
          )}
          {reply && (
            <div className="space-y-3 text-sm leading-relaxed text-lavender-700">
              {reply.paragraphs.map((p, i) => <p key={i}>{inline(p)}</p>)}
            </div>
          )}
        </section>
        {reply?.fallback && <p className="mt-2 px-1 text-[11px] text-ink-soft">{FALLBACK_NOTE[reply.fallback]}</p>}

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            disabled={!reply}
            onClick={async () => reply && setCopied(await copyText(summaryText(run.about, reply.paragraphs)))}
            className={`${pillClass("filled")} disabled:opacity-50`}
          >
            {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
            {copied ? "Copied" : "Copy text"}
          </button>
        </div>
      </div>
    </Frame>
  );
}
