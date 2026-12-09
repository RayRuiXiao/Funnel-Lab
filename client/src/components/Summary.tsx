// Summarize, as in Tracksuit's Timeline: a pill that opens a Summary panel on the right with a short,
// plain-language "What we know" about the trend on screen. The server works out the facts and a model
// (or, without one, a template) writes them up (server/summary.ts). Change the filters afterwards and
// the panel says the summary is out of date, with a button to rerun it.
import { Check, Copy, Lightbulb, Loader2, RotateCw, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiRequestError, labs, type SummaryReply, type SummaryRequest } from "../api.ts";
import { copyText } from "../chartImage.ts";
import { inline } from "./Markdown.tsx";
import { pillClass } from "./Menu.tsx";

export const SUMMARIZE_TIP = "Run an AI summary of your trends, and rerun it for any filter.";

export function SummarizeButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={SUMMARIZE_TIP} className={pillClass("light")}>
      <Sparkles className="size-4" aria-hidden />
      Summarize
    </button>
  );
}

/** A summary run for one request, with the words that describe what it covered. */
export interface SummaryRun { key: string; about: string[]; status: "loading" | "done" | "error"; reply?: SummaryReply; error?: string }

/**
 * Runs and keeps the latest summary. `run` asks for the trend on screen; a reply that arrives after a
 * newer run started is dropped.
 */
export function useSummary(viewId: string) {
  const [current, setCurrent] = useState<SummaryRun | null>(null);
  const run = useCallback(async (req: SummaryRequest, about: string[]) => {
    const key = JSON.stringify(req);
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
  limit: "Written from the numbers alone: you've reached this hour's AI limit.",
  model_error: "Written from the numbers alone: the AI model didn't answer this time.",
};

/** The right-hand panel. `stale`: the filters have changed since this summary was run. */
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
    <aside
      aria-label="Summary"
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-lavender-100 bg-cream shadow-[-12px_0_32px_rgba(59,47,92,0.12)] sm:w-[380px]"
    >
      <header className="flex items-center gap-2 px-5 pb-1 pt-5">
        <Sparkles className="size-5" aria-hidden />
        <h2 className="flex-1 font-semibold">Summary</h2>
        <button type="button" onClick={onClose} aria-label="Close summary" title="Close" className="rounded-full p-1.5 hover:bg-lavender-100">
          <X className="size-4" aria-hidden />
        </button>
      </header>
      <div className="flex-1 overflow-y-auto px-5 pb-24">
        <p className="mt-2 text-sm italic leading-snug text-ink-soft">
          {reply?.source === "template" ? "This summary" : "This AI summary"} has been created based on the filters you have selected
        </p>
        <p className="mt-2 text-[11px] leading-snug text-ink-soft">{run.about.join("  |  ")}</p>

        {stale && !loading && (
          <div role="status" className="mt-3 flex items-center gap-3 rounded-xl bg-amber-50 px-3 py-2.5 text-xs text-amber-900 ring-1 ring-amber-200">
            <span className="flex-1">Out of date: the filters have changed since this summary.</span>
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
    </aside>
  );
}
