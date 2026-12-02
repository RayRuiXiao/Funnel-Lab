// "Ask ✦" — in-app chat with Claude over the same tools as the MCP server.
// Shows its working (which tools ran) and never files a boost without the user's click.
import { Check, Loader2, Send, Sparkles, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { WAVES, waveLabel } from "../../../lib/domain.ts";
import { ApiRequestError, chatApi, labs, type ChatReply, type ChatTurn, type PendingBoost } from "../api.ts";
import { periodOf, toFilterStrings, useView } from "../state.ts";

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

function Message({ m }: { m: Shown }) {
  if (m.role === "user") return <div className="ml-8 self-end rounded-2xl rounded-br-sm bg-lavender-700 px-3 py-2 text-sm text-white">{m.content}</div>;
  return (
    <div className="mr-4 self-start">
      {m.reply && m.reply.tool_calls.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1">
          {m.reply.tool_calls.map((t, i) => (
            <span key={i} title={JSON.stringify(t.input)} className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ${t.ok ? "bg-lavender-100 text-lavender-700" : "bg-red-100 text-red-ok"}`}>
              <Wrench className="size-3" aria-hidden />{t.title}
            </span>
          ))}
        </div>
      )}
      <div className="whitespace-pre-line rounded-2xl rounded-bl-sm bg-white px-3 py-2 text-sm">{m.content}</div>
      {m.reply?.pending_boost && <BoostConfirm boost={m.reply.pending_boost} />}
    </div>
  );
}

export function AskPanel() {
  const { state } = useView();
  const [open, setOpen] = useState(false);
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

  return (
    <>
      {!open && (
        <button
          onClick={() => setOpen(true)}
          className="fixed bottom-5 right-5 z-30 flex items-center gap-2 rounded-full bg-header px-4 py-2.5 font-semibold text-white shadow-lg hover:bg-lavender-700"
        >
          <Sparkles className="size-4" aria-hidden /> Ask
        </button>
      )}
      {open && (
        <aside className="fixed inset-y-0 right-0 z-30 flex w-full max-w-md flex-col bg-cream shadow-2xl" aria-label="Ask the assistant">
          <header className="flex items-center gap-2 bg-header px-4 py-3 text-white">
            <Sparkles className="size-4" aria-hidden />
            <div className="flex-1">
              <p className="font-semibold">Ask</p>
              <p className="text-[11px] opacity-80">Claude, using the same tools as the MCP server · {waveLabel(state.endWave)} data</p>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Close"><X className="size-5" /></button>
          </header>

          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
            {shown.length === 0 && (
              <div className="space-y-2">
                <p className="text-sm text-ink-soft">Ask about the funnel, a change, or whether a group is big enough to act on. Every number comes with how much you can trust it.</p>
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
              placeholder="Ask a question…"
              aria-label="Your question"
              className="flex-1 rounded-full bg-lavender-50 px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-lavender-300"
            />
            <button type="submit" disabled={busy || !draft.trim()} aria-label="Send" className="rounded-full bg-lavender-700 p-2 text-white disabled:opacity-50">
              <Send className="size-4" />
            </button>
          </form>
          <p className="bg-white px-3 pb-2 text-[10px] text-ink-soft">Synthetic demo data. Answers can be wrong; check the numbers on the dashboard. {WAVES.length} months tracked.</p>
        </aside>
      )}
    </>
  );
}
