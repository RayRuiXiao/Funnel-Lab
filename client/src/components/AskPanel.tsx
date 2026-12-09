// "Ask AI" sidebar — in-app chat with a model (OpenRouter or Claude) over the same tools as the MCP server.
// Shows its working (which tools ran) and never files a boost without the user's click.
// Closed, it's a round chat button (as in Tracksuit). Docked, it sits under the navbar and its
// left edge drags to resize it.
import { ArrowUpRight, Check, Globe, Loader2, PanelRight, PictureInPicture2, Send, Sparkles, Wrench, X } from "lucide-react";
import { useEffect, useReducer, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { ApiRequestError, chatApi, labs, type ChatReply, type ChatTurn, type DashboardView, type PendingBoost } from "../api.ts";
import { ACCOUNT_BRAND, WAVES, plainGroup, type AskCall } from "../../../lib/domain.ts";
import { shareQuery } from "../share.ts";
import {
  OPEN_PARAM, activePeriod, comparisonOf, dashboardContext, periodKind, smoothingOf, toFilterStrings, usePagePeriod, useView, viewStateFor,
  type PagePeriod, type PeriodKind, type ViewState,
} from "../state.ts";
import { ASK, type AskDetail } from "../useAsync.ts";
import { Markdown } from "./Markdown.tsx";

interface Shown { role: "user" | "assistant"; content: string; reply?: ChatReply }

/**
 * Suggested questions, each with the exact tool call it needs, made with the settings on screen (the
 * server runs it, so the answer can't drift to other data). A group is named when filters are on.
 * The period is the page's: its date range, or on the Timeline the rolling window behind the last point.
 * The "why" compares exactly what the page compares (a date range with the months just before, or the
 * Timeline's first point with its last), and isn't offered when the page has nothing it can compare.
 * `page`: a page with its own period (Comparison) asks about what it shows, not the dashboard's Date range.
 */
export function suggestions(s: ViewState, kind: PeriodKind, page?: PagePeriod | null): { question: string; call: AskCall }[] {
  const filters = toFilterStrings(s.filters);
  const among = filters.length ? ` among ${plainGroup(filters)}` : "";
  const p = page ? { end: page.end, months: page.months } : activePeriod(s, kind);
  const period = { end_period: WAVES[p.end], smoothing: smoothingOf(p) };
  const cmp = page ?? comparisonOf(s, kind);
  return [
    ...(cmp
      ? [{
          question: `Why did our consideration drop${among}?`,
          call: {
            name: "diagnose_change" as const,
            input: {
              brand_id: ACCOUNT_BRAND, metric: "CONSIDERATION", filters,
              from_period: WAVES[cmp.from], end_period: WAVES[cmp.end], smoothing: `${cmp.months}mo`,
            },
          },
        }]
      : []),
    {
      question: "Can I trust the numbers for women aged 25–34 in Auckland?",
      call: { name: "check_reliability", input: { brand_id: ACCOUNT_BRAND, metric: "CONSIDERATION", filters: ["Gender:Female", "Age:25 to 34 years", "Region:Auckland"], ...period } },
    },
    {
      question: `How do we compare with BYD on value for money${among}?`,
      call: { name: "get_statements", input: { brand_ids: [ACCOUNT_BRAND, "byd"], filters, ...period } },
    },
    { question: "What are AI assistants saying about us lately?", call: { name: "get_ai_perception", input: { brand_ids: [ACCOUNT_BRAND] } } },
  ];
}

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
      <p className="font-semibold">Request a boost for {boost.group}?</p>
      <p className="mt-1 text-ink-soft">
        About {low}–{high} extra people a month for {boost.estimate.months_until_readable} months. No cost until you agree a quote.
      </p>
      {status === "sent" ? (
        <p className="mt-2 flex items-center gap-1 font-semibold text-mint-600"><Check className="size-4" aria-hidden /> Sent (request #{lead})</p>
      ) : (
        <button
          onClick={send}
          disabled={status === "sending"}
          className="mt-2 rounded-full bg-lavender-700 px-3 py-1 font-semibold text-white disabled:opacity-60"
        >
          {status === "sending" ? "Sending…" : "Request boost"}
        </button>
      )}
      {status === "error" && <p className="mt-1 text-red-ok">Couldn't send. Try again.</p>}
    </div>
  );
}

/** Opens an answer's view: a link to the page with that view (as a share link carries it), then its state. */
function ViewButtons({ views }: { views: DashboardView[] }) {
  const { state, set } = useView();
  // Always the view the button names, whatever is toggled now: the answer's period (else the defaults)
  // as that page shows it (a date range, or the Timeline's rolling average), every brand, only this
  // view's filters, and (via OPEN_PARAM) a freshly mounted page, so its own choices (metric,
  // highlighted brands, hidden rows) start from the link. The link carries the period, filters and brands
  // too, so App applies them with the page in one update (and a reload reopens it). The address is set
  // first, so a page re-rendering with the new state never mistakes it for its own view.
  // Comparison has its own period, which goes in the link (`months`): the Date range and the Timeline's
  // period stay as they are, so opening it changes no other page.
  const open = (v: DashboardView) => {
    const linked = viewStateFor(state.viewId, v);
    const next = v.page === "funnel/comparison" ? { ...linked, range: state.range, trend: state.trend } : linked;
    const q = shareQuery(next, periodKind(v.page), { show: v.show, metric: v.metric, brand: v.brand, months: v.months ? String(v.months) : undefined });
    q.set(OPEN_PARAM, String(Date.now()));
    window.location.hash = `#/${v.page}?${q}`;
    set(next);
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

/** Tracksuit's chat launcher: a white speech bubble with three dots, in the button's colour. */
function ChatBubble() {
  return (
    <svg viewBox="0 0 24 24" className="size-6" aria-hidden>
      <path d="M12 4.5c-4.97 0-9 3.13-9 7 0 2.03 1.1 3.85 2.87 5.13L5.3 19.8a.4.4 0 0 0 .55.47l3.57-1.66c.83.2 1.69.3 2.58.3 4.97 0 9-3.14 9-7s-4.03-7-9-7Z" fill="white" />
      <circle cx="8.3" cy="11.5" r="1.15" fill="currentColor" />
      <circle cx="12" cy="11.5" r="1.15" fill="currentColor" />
      <circle cx="15.7" cy="11.5" r="1.15" fill="currentColor" />
    </svg>
  );
}

// Docked width: dragged between these, remembered per browser. The dashboard always keeps room.
const WIDTH = { min: 320, initial: 380, max: 600 };
const DASHBOARD_MIN = 480;
const WIDTH_KEY = "funnel-lab:ask-width";
const maxWidth = () => Math.max(WIDTH.min, Math.min(WIDTH.max, window.innerWidth - DASHBOARD_MIN));
const clampWidth = (w: number) => Math.round(Math.min(maxWidth(), Math.max(WIDTH.min, w)));

/** The width the user chose, shown clamped to the current window (re-clamped when it resizes). */
function useAskWidth() {
  const [chosen, setChosen] = useState(() => {
    try {
      return Number(localStorage.getItem(WIDTH_KEY)) || WIDTH.initial;
    } catch {
      return WIDTH.initial;
    }
  });
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener("resize", rerender);
    return () => window.removeEventListener("resize", rerender);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, String(chosen));
    } catch {
      /* storage unavailable: still resizes, just not remembered */
    }
  }, [chosen]);
  return [clampWidth(chosen), (w: number) => setChosen(clampWidth(w))] as const;
}

/** The docked sidebar's left edge: drag it, or focus it and use the arrow keys. Double-click resets. */
function ResizeHandle({ width, onWidth }: { width: number; onWidth: (w: number) => void }) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    const body = document.body.style;
    const before = { select: body.userSelect, cursor: body.cursor };
    body.userSelect = "none";
    body.cursor = "col-resize";
    return () => { body.userSelect = before.select; body.cursor = before.cursor; };
  }, [dragging]);
  const stop = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 80 : 20;
    const next = { ArrowLeft: width + step, ArrowRight: width - step, Home: WIDTH.min, End: WIDTH.max }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onWidth(next);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize Ask AI"
      aria-valuemin={WIDTH.min}
      aria-valuemax={maxWidth()}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize"
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); }}
      onPointerMove={(e) => dragging && onWidth(window.innerWidth - e.clientX)}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={() => onWidth(WIDTH.initial)}
      onKeyDown={onKey}
      // The line below is the focus indicator; the page-wide focus outline would box the whole strip.
      style={{ outline: "none" }}
      className="group absolute inset-y-0 -left-1.5 z-10 hidden w-3 cursor-col-resize touch-none md:block"
    >
      <span className={`absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 transition ${dragging ? "bg-lavender-500" : "group-hover:bg-lavender-300 group-focus-visible:bg-lavender-500"}`} />
    </div>
  );
}

export type AskMode = "closed" | "float" | "docked";

export function AskPanel({ mode, onMode }: { mode: AskMode; onMode: (m: AskMode) => void }) {
  const { state, kind } = useView();
  const page = usePagePeriod();
  const [shown, setShown] = useState<Shown[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useAskWidth();
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect must not return one.
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [shown, busy]);

  // `call`: an automatic prompt's exact tool call. It carries the settings itself, so the free-text
  // dashboard note (for typed questions) isn't added.
  const ask = async (text: string, call?: AskCall) => {
    if (!text.trim() || busy) return;
    const next: Shown[] = [...shown, { role: "user", content: text.trim() }];
    setShown(next);
    setDraft("");
    setBusy(true);
    setError(null);
    // Tell the model what the dashboard is showing, so "this group" or "this period" means something.
    // A page with its own period (Comparison) describes itself.
    const context = page?.note ?? dashboardContext(state, kind);
    const history: ChatTurn[] = next.map((m, i) => ({ role: m.role, content: i === next.length - 1 && !call ? `${m.content}\n\n${context}` : m.content }));
    try {
      const reply = await chatApi.send(state.viewId, history, call);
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
      const { question, call } = (e as CustomEvent<AskDetail>).detail;
      void ask(question, call);
    };
    window.addEventListener(ASK, onAsk);
    return () => window.removeEventListener(ASK, onAsk);
  });

  // Closed: just the launcher. The component stays mounted, so the conversation is kept.
  if (mode === "closed") {
    return (
      <button
        onClick={() => onMode("float")}
        aria-label="Ask AI"
        title="Ask AI"
        className="fixed bottom-5 right-5 z-30 grid size-12 place-items-center rounded-full bg-header text-header shadow-lg transition hover:scale-105 hover:bg-lavender-700"
      >
        <ChatBubble />
      </button>
    );
  }

  const docked = mode === "docked";
  // Docked, the header is light like the page under the navbar; floating, it's purple like the launcher.
  const iconButton = `rounded-full p-1.5 ${docked ? "hover:bg-lavender-100" : "hover:bg-white/15"}`;
  return (
    <aside
      aria-label="Ask AI"
      style={{ "--ask-w": `${width}px` } as CSSProperties}
      className={
        docked
          ? // A column under the navbar, beside the dashboard (full screen on phones).
            "fixed inset-0 z-40 flex flex-col bg-cream md:relative md:inset-auto md:z-auto md:h-full md:w-(--ask-w) md:shrink-0 md:border-l md:border-lavender-100"
          : // Small floating window above the launcher's spot.
            "fixed inset-x-3 bottom-3 z-40 flex h-[70vh] flex-col overflow-hidden rounded-2xl bg-cream shadow-2xl ring-1 ring-lavender-300/60 sm:inset-x-auto sm:bottom-5 sm:right-5 sm:h-[540px] sm:max-h-[calc(100vh-2.5rem)] sm:w-[380px]"
      }
    >
      {docked && <ResizeHandle width={width} onWidth={setWidth} />}
      <header className={`flex items-center gap-1 px-4 py-3 ${docked ? "border-b border-lavender-100 text-ink" : "bg-header text-white"}`}>
        <Sparkles className="mr-1 size-4" aria-hidden />
        <h2 className="flex-1 font-semibold">Ask AI</h2>
        <button
          onClick={() => onMode(docked ? "float" : "docked")}
          className={`hidden md:block ${iconButton}`}
          title={docked ? "Pop out" : "Open as sidebar"}
          aria-label={docked ? "Pop out" : "Open as sidebar"}
        >
          {docked ? <PictureInPicture2 className="size-4" aria-hidden /> : <PanelRight className="size-4" aria-hidden />}
        </button>
        <button onClick={() => onMode("closed")} aria-label="Close" title="Close" className={iconButton}><X className="size-4" /></button>
      </header>
      <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
        {shown.length === 0 && (
          <div className="space-y-2">
            {suggestions(state, kind, page).map((s) => (
              <button key={s.question} onClick={() => ask(s.question, s.call)} className="block w-full rounded-xl bg-white px-3 py-2 text-left text-sm hover:bg-lavender-50">{s.question}</button>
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
