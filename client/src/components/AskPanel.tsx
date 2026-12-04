// "Ask AI" sidebar — in-app chat with a model (OpenRouter or Claude) over the same tools as the MCP server.
// Shows its working (which tools ran) and never files a boost without the user's click.
import { ArrowUpRight, Check, Globe, Loader2, PanelRight, PictureInPicture2, Send, Sparkles, SquarePen, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiRequestError, chatApi, labs, type ChatReply, type ChatTurn, type DashboardView, type PendingBoost } from "../api.ts";
import { fromFilterStrings, periodOf, toFilterStrings, useView } from "../state.ts";
import { ASK } from "../useAsync.ts";
import { Markdown } from "./Markdown.tsx";

interface Shown { role: "user" | "assistant"; content: string; reply?: ChatReply }

const SUGGESTIONS = [
  "Why did our consideration drop?",
  "Can I trust the numbers for women aged 18–24 in Auckland?",
  "How do we compare with CeraVe on value for money?",
  "What are AI assistants saying about us lately?",
];

function BoostConfirm({ boost }: { boost: PendingBoost }) {
  const { state } = useView();
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [lead, setLead] = useState<number | null>(null);
  const [low, high] = boost.estimate.extra_completes_per_month;
  const send = async () => {
    setStatus("sending");
    try {
      const r = await labs.createBoostLead(state.viewId, { filters: boost.filters, end_period: boost.end_period, smoothing: boost.smoothing, note: boost.note, requested_via: "chat" });
      setLead(r.id);
      setStatus("sent");
    } catch {
      setStatus("error");
    }
  };
  return (
    <div className="mt-2 rounded-lg border border-lavender-300 bg-white p-3 text-xs">
      <p className="font-semibold">Send a boost request for {boost.group}?</p>
      <p className="mt-1 text-ink-soft">
        Roughly {low}–{high} extra people a month for {boost.estimate.months_until_readable} months. This goes to your Brand Champion as a request; nothing is bought.
      </p>
      {status === "sent" ? (
        <p className="mt-2 flex items-center gap-1 font-semibold text-mint-600"><Check className="size-4" aria-hidden /> Sent (request #{lead})</p>
      ) : (
        <button
          onClick={send}
          disabled={status === "sending"}
          className="mt-2 rounded-full bg-lavender-700 px-3 py-1 font-semibold text-white disabled:opacity-60"
        >
          {status === "sending" ? "Sending…" : "Send to my Brand Champion"}
        </button>
      )}
      {status === "error" && <p className="mt-1 text-red-ok">Couldn't send. Try again.</p>}
    </div>
  );
}

/** Applies an answer's view: filters into the dashboard state, then the page (with metric/brand in the hash). */
function ViewButtons({ views }: { views: DashboardView[] }) {
  const { set } = useView();
  const open = (v: DashboardView) => {
    set({ filters: fromFilterStrings(v.filters) });
    const q = new URLSearchParams();
    if (v.metric) q.set("metric", v.metric);
    if (v.brand) q.set("brand", v.brand);
    window.location.hash = `#/${v.page}${q.size ? `?${q}` : ""}`;
  };
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {views.map((v) => (
        <button
          key={v.label}
          type="button"
          onClick={() => open(v)}
          className="flex items-center gap-1 rounded-full border border-lavender-300 bg-white px-2.5 py-1 text-[11px] font-medium text-lavender-700 hover:bg-lavender-50"
        >
          {v.label} <ArrowUpRight className="size-3" aria-hidden />
        </button>
      ))}
    </div>
  );
}

function Message({ m }: { m: Shown }) {
  if (m.role === "user") return <div className="ml-8 self-end rounded-2xl rounded-br-sm bg-lavender-700 px-3 py-2 text-sm text-white">{m.content}</div>;
  return (
    <div className="mr-4 self-start">
      {m.reply && m.reply.tool_calls.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1">
          {m.reply.tool_calls.map((t, i) => (
            <span key={i} title={JSON.stringify(t.input)} className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ${t.ok ? "bg-lavender-100 text-lavender-700" : "bg-red-100 text-red-ok"}`}>
              {t.name === "search_web" ? <Globe className="size-3" aria-hidden /> : <Wrench className="size-3" aria-hidden />}{t.title}
            </span>
          ))}
        </div>
      )}
      <div className="rounded-2xl rounded-bl-sm bg-white px-3.5 py-2.5 text-sm"><Markdown text={m.content} /></div>
      {m.reply && m.reply.views?.length > 0 && <ViewButtons views={m.reply.views} />}
      {m.reply?.pending_boost && <BoostConfirm boost={m.reply.pending_boost} />}
    </div>
  );
}

export type AskMode = "closed" | "float" | "docked";

export function AskPanel({ mode, onMode }: { mode: AskMode; onMode: (m: AskMode) => void }) {
  const { state } = useView();
  const [shown, setShown] = useState<Shown[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect must not return one.
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [shown, busy]);

  const ask = async (text: string) => {
    if (!text.trim() || busy) return;
    const next: Shown[] = [...shown, { role: "user", content: text.trim() }];
    setShown(next);
    setDraft("");
    setBusy(true);
    setError(null);
    // Tell the model what the dashboard is showing, so "this group" means something.
    const f = toFilterStrings(state.filters);
    const context = `(Dashboard context: period ending ${periodOf(state).end_period}, ${state.smoothing}mo rolling, filters ${f.length ? JSON.stringify(f) : "none"}.)`;
    const history: ChatTurn[] = next.map((m, i) => ({ role: m.role, content: i === next.length - 1 ? `${m.content}\n\n${context}` : m.content }));
    try {
      const reply = await chatApi.send(state.viewId, history);
      setShown([...next, { role: "assistant", content: reply.reply, reply }]);
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.body.message : "Couldn't reach the assistant.");
      setShown(next.slice(0, -1));
      setDraft(text);
    } finally {
      setBusy(false);
    }
  };

  // Other pages open the chat with a question ("Why?" next to a significant change).
  useEffect(() => {
    const onAsk = (e: Event) => {
      if (mode === "closed") onMode("float");
      void ask((e as CustomEvent<string>).detail);
    };
    window.addEventListener(ASK, onAsk);
    return () => window.removeEventListener(ASK, onAsk);
  });

  // Closed: just the launcher. The component stays mounted, so the conversation is kept.
  if (mode === "closed") {
    return (
      <button
        onClick={() => onMode("float")}
        className="fixed bottom-5 right-5 z-30 flex items-center gap-2 rounded-full bg-header px-4 py-2.5 font-semibold text-white shadow-lg hover:bg-lavender-700"
      >
        <Sparkles className="size-4" aria-hidden /> Ask AI
      </button>
    );
  }

  const docked = mode === "docked";
  return (
    <aside
      aria-label="Ask AI"
      className={
        docked
          ? // Its own column beside the dashboard (full screen on phones).
            "fixed inset-0 z-40 flex flex-col bg-cream md:sticky md:top-0 md:h-screen md:w-[380px] md:shrink-0 md:border-l md:border-lavender-100"
          : // Small floating window above the launcher's spot.
            "fixed inset-x-3 bottom-3 z-40 flex h-[70vh] flex-col overflow-hidden rounded-2xl bg-cream shadow-2xl ring-1 ring-lavender-300/60 sm:inset-x-auto sm:bottom-5 sm:right-5 sm:h-[540px] sm:max-h-[calc(100vh-2.5rem)] sm:w-[380px]"
      }
    >
      <header className="flex items-center gap-1 bg-header px-4 py-3 text-white">
        <Sparkles className="mr-1 size-4" aria-hidden />
        <h2 className="flex-1 font-semibold">Ask AI</h2>
        {shown.length > 0 && (
          <button onClick={() => { setShown([]); setError(null); }} className="rounded-full p-1.5 hover:bg-white/15" title="New chat" aria-label="New chat">
            <SquarePen className="size-4" aria-hidden />
          </button>
        )}
        <button
          onClick={() => onMode(docked ? "float" : "docked")}
          className="hidden rounded-full p-1.5 hover:bg-white/15 md:block"
          title={docked ? "Pop out" : "Open as sidebar"}
          aria-label={docked ? "Pop out" : "Open as sidebar"}
        >
          {docked ? <PictureInPicture2 className="size-4" aria-hidden /> : <PanelRight className="size-4" aria-hidden />}
        </button>
        <button onClick={() => onMode("closed")} aria-label="Close" title="Close" className="rounded-full p-1.5 hover:bg-white/15"><X className="size-4" /></button>
      </header>
      <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
        {shown.length === 0 && (
          <div className="space-y-2">
            {SUGGESTIONS.map((s) => (
              <button key={s} onClick={() => ask(s)} className="block w-full rounded-xl bg-white px-3 py-2 text-left text-sm hover:bg-lavender-50">{s}</button>
            ))}
          </div>
        )}
        {shown.map((m, i) => <Message key={i} m={m} />)}
        {busy && <p className="flex items-center gap-2 text-xs text-ink-soft"><Loader2 className="size-4 animate-spin" aria-hidden /> Checking the data…</p>}
        {error && <p className="rounded-lg bg-red-100 p-2 text-xs text-red-ok">{error}</p>}
        <div ref={end} />
      </div>

      <form onSubmit={(e) => { e.preventDefault(); ask(draft); }} className="flex gap-2 border-t border-lavender-100 bg-white p-3">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask about your brand…"
          aria-label="Your question"
          autoFocus
          className="flex-1 rounded-full bg-lavender-50 px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-lavender-300"
        />
        <button type="submit" disabled={busy || !draft.trim()} aria-label="Send" className="rounded-full bg-lavender-700 p-2 text-white disabled:opacity-50">
          <Send className="size-4" />
        </button>
      </form>
    </aside>
  );
}
