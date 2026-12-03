// "Why did this move?" — root-cause diagnosis (Funnel Lab twist #1).
// Evidence renders instantly from the deterministic engine (narrate=false); the
// model-written summary is fetched second and swapped in when it arrives.
import { ArrowRight, Bot, CheckCircle2, ChevronRight, CircleSlash, Lightbulb, Sparkles } from "lucide-react";
import { Fragment, useState } from "react";
import { BRANDS, METRICS, METRIC_LABEL, WAVES, waveLabel, type Metric } from "../../../lib/domain.ts";
import { diagnosisApi, pct, type AiPerceptionItem, type Diagnosis, type Hypothesis } from "../api.ts";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { ASK, useAsync } from "../useAsync.ts";

const pts = (x: number, dp = 1) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(dp)} pts`;
const CONF: Record<Hypothesis["confidence"], string> = {
  high: "bg-mint-100 text-mint-600",
  medium: "bg-amber-100 text-amber-800",
  low: "bg-gray-100 text-gray-600",
};

function Card({ title, children, className = "" }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl bg-white p-4 ${className}`}>
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function DiffBadge({ diff, significant }: { diff: number; significant: boolean }) {
  const tone = !significant ? "bg-gray-100 text-gray-500" : diff > 0 ? "bg-mint-100 text-mint-600" : "bg-red-100 text-red-ok";
  return (
    <span className={`shrink-0 rounded-full px-1.5 text-[11px] tabular-nums ${tone}`} title={significant ? "Statistically significant" : "Within normal variation"}>
      {pts(diff)}
    </span>
  );
}

function HypothesisCard({ h, rank }: { h: Hypothesis; rank: number }) {
  return (
    <article className="rounded-xl bg-white p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="flex size-6 items-center justify-center rounded-full bg-lavender-100 text-xs font-bold">{rank}</span>
        <h3 className="flex-1 font-semibold">{h.title}</h3>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${CONF[h.confidence]}`}>
          {h.confidence} confidence · {h.score} evidence lines
        </span>
      </div>
      <ul className="space-y-1.5 text-sm">
        {h.evidence.map((e) => (
          <li key={e} className="flex gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-mint-600" aria-hidden />{e}</li>
        ))}
      </ul>
      {h.confirm_with.length > 0 && (
        <div className="mt-3 rounded-lg bg-lavender-50 p-2.5 text-sm">
          <span className="font-semibold">How to confirm: </span>
          {h.confirm_with.join(" ")}
        </div>
      )}
      {h.caveats.map((c) => <p key={c} className="mt-2 text-xs text-ink-soft">Caveat: {c}</p>)}
    </article>
  );
}

/** Sentiment of AI-assistant answers by month for the brand vs the top competitor. */
function AiSentimentChart({ items, brands, mark }: { items: AiPerceptionItem[]; brands: string[]; mark: string | null }) {
  const W = 420, H = 140, P = { l: 30, r: 10, t: 10, b: 22 };
  const x = (i: number) => P.l + (i / (WAVES.length - 1)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v + 1) / 2) * (H - P.t - P.b); // sentiment −1..1
  const markIdx = mark ? WAVES.findIndex((_, i) => waveLabel(i) === mark) : -1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="AI assistant sentiment by month">
      {[-1, 0, 1].map((t) => (
        <g key={t}>
          <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} stroke="#ece8f6" />
          <text x={P.l - 4} y={y(t) + 3} textAnchor="end" className="fill-ink-soft text-[9px]">{t > 0 ? "+1" : t}</text>
        </g>
      ))}
      {markIdx >= 0 && (
        <g>
          <line x1={x(markIdx)} x2={x(markIdx)} y1={P.t} y2={H - P.b} stroke="#c8473d" strokeDasharray="3 3" />
          <text x={x(markIdx) + 3} y={P.t + 8} className="fill-red-ok text-[9px]">AI shifts</text>
        </g>
      )}
      {brands.map((b) => {
        const pts = items.filter((i) => i.brand_id === b);
        const color = BRANDS.find((x) => x.id === b)?.color ?? "#999";
        return <path key={b} d={pts.map((p, i) => `${i ? "L" : "M"}${x(WAVES.indexOf(p.period))},${y(p.sentiment)}`).join(" ")} fill="none" stroke={color} strokeWidth={2.2} />;
      })}
      {WAVES.map((w, i) => (i % 2 === 0 ? <text key={w} x={x(i)} y={H - 6} textAnchor="middle" className="fill-ink-soft text-[9px]">{waveLabel(i)}</text> : null))}
    </svg>
  );
}

function Evidence({ d, viewId }: { d: Diagnosis; viewId: string }) {
  const rival = d.competitors[0];
  const ai = useAsync(() => diagnosisApi.aiPerception(viewId, [d.brand_id, rival.brand_id]), [viewId, d.brand_id, rival.brand_id]);
  const maxContribution = Math.max(0.001, ...d.segments.map((s) => Math.abs(s.contribution)));

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Who moved? (share of the change by group)">
        <ul className="space-y-2 text-sm">
          {d.segments.map((s) => (
            <li key={s.dimension + s.segment}>
              <div className="flex items-center gap-2">
                <span className="flex-1 truncate">{s.dimension}: {s.segment}</span>
                <IndicatorBadge indicator={s.indicator} />
                <DiffBadge diff={s.test.diff} significant={s.test.significant} />
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-lavender-50">
                <div className="h-full rounded-full bg-lavender-500" style={{ width: `${(Math.abs(s.contribution) / maxContribution) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
        {d.concentration && (
          <p className="mt-3 rounded-lg bg-lavender-50 p-2.5 text-sm">
            Concentrated among <b>{d.concentration.label}</b>: {pct(d.concentration.previous, 1)} → {pct(d.concentration.current, 1)}{" "}
            ({d.concentration.size} people this period) <IndicatorBadge indicator={d.concentration.indicator} />
          </p>
        )}
      </Card>

      <Card title="Which beliefs moved with it? (among people aware of the brand)">
        <ul className="space-y-2 text-sm">
          {d.statement_drivers.map((s, i) => (
            <li key={s.statement} className={`flex items-center gap-2 rounded-lg px-2 py-1 ${i === 0 && s.test.significant ? "bg-lavender-50 font-semibold" : ""}`}>
              <span className="flex-1">{s.statement}</span>
              <span className="w-24 text-right text-xs tabular-nums text-ink-soft">{pct(s.previous)} → {pct(s.current)}</span>
              <DiffBadge diff={s.test.diff} significant={s.test.significant} />
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-ink-soft">Ranked by change × how strongly the belief relates to {METRIC_LABEL[d.metric].toLowerCase()}.</p>
      </Card>

      <Card title="What AI assistants say about the brand">
        {ai.data && <AiSentimentChart items={ai.data} brands={[d.brand_id, rival.brand_id]} mark={d.ai_signal.first_move} />}
        <div className="mt-1 flex gap-3 text-[11px]">
          {[d.brand_id, rival.brand_id].map((b) => {
            const br = BRANDS.find((x) => x.id === b)!;
            return <span key={b} className="flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: br.color }} />{br.name}</span>;
          })}
          <span className="text-ink-soft">sentiment of answers, −1 to +1</span>
        </div>
        {d.ai_signal.new_associations.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-ink-soft">New in answers:</span>
            {d.ai_signal.new_associations.map((a) => <span key={a} className="rounded-full bg-red-100 px-2 py-0.5 text-red-ok">{a}</span>)}
          </div>
        )}
        {d.ai_signal.sample_answer && (
          <blockquote className="mt-3 border-l-2 border-lavender-300 pl-3 text-xs italic text-ink-soft">
            <Bot className="mr-1 inline size-3.5" aria-hidden />“{d.ai_signal.sample_answer}”
          </blockquote>
        )}
      </Card>

      <Card title="Competitors over the same period">
        <ul className="space-y-1.5 text-sm">
          {d.competitors.map((c) => (
            <li key={c.brand_id} className="flex items-center gap-2">
              <span className="size-2.5 rounded-full" style={{ background: BRANDS.find((b) => b.id === c.brand_id)?.color }} />
              <span className="flex-1">{c.brand_name}</span>
              {c.segment_test && <span className="text-[11px] text-ink-soft">in segment {pts(c.segment_test.diff)}</span>}
              <DiffBadge diff={c.test.diff} significant={c.test.significant} />
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Events in the window" className="lg:col-span-2">
        <div className="grid gap-4 md:grid-cols-2">
          <ul className="space-y-1.5 text-sm">
            {d.events.length === 0 && <li className="text-ink-soft">No logged events.</li>}
            {d.events.map((e) => (
              <li key={e.label} className="flex gap-2">
                <span className="w-14 shrink-0 text-xs text-ink-soft">{waveLabel(WAVES.indexOf(e.period))}</span>
                <span>{e.label} <span className="text-xs text-ink-soft">({e.kind})</span></span>
              </li>
            ))}
          </ul>
          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-soft">Ruled out</p>
            <ul className="space-y-1.5 text-sm">
              {d.ruled_out.length === 0 && <li className="text-ink-soft">Nothing to rule out.</li>}
              {d.ruled_out.map((r) => <li key={r} className="flex gap-2"><CircleSlash className="mt-0.5 size-4 shrink-0 text-ink-soft" aria-hidden />{r}</li>)}
            </ul>
          </div>
        </div>
      </Card>
    </div>
  );
}

const askAi = (text: string) => window.dispatchEvent(new CustomEvent(ASK, { detail: text }));

function Change({ from, to, size = "lg" }: { from: number; to: number; size?: "lg" | "md" }) {
  const diff = Math.round((to - from) * 100);
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className={`font-bold tabular-nums ${size === "lg" ? "text-3xl" : "text-2xl"}`}>
        {pct(from)} <span className="font-normal text-ink-soft">→</span> {pct(to)}
      </span>
      {diff !== 0 && (
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${diff < 0 ? "bg-red-100 text-red-ok" : "bg-mint-100 text-mint-600"}`}>
          {diff < 0 ? "▼" : "▲"} {Math.abs(diff)} pts
        </span>
      )}
    </div>
  );
}

/** One link in the story: step label, the number, a short caption and one supporting line. */
function Step({ n, label, title, change, note, tone = "white" }: {
  n: number; label: string; title: string; change?: { from: number; to: number }; note?: string; tone?: "white" | "mint";
}) {
  return (
    <article className={`flex min-w-0 flex-col rounded-2xl p-4 ${tone === "mint" ? "bg-mint-100" : "bg-white"}`}>
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
        <span className="mr-1.5 inline-flex size-5 items-center justify-center rounded-full bg-lavender-100 text-lavender-700">{n}</span>
        {label}
      </p>
      {change && <Change from={change.from} to={change.to} size="md" />}
      <h3 className={`font-semibold leading-snug ${change ? "mt-2" : "text-lg"}`}>{title}</h3>
      {note && <p className="mt-1.5 text-sm text-ink-soft">{note}</p>}
    </article>
  );
}

const Arrow = () => (
  <div className="hidden items-center justify-center text-lavender-500 lg:flex" aria-hidden>
    <ArrowRight className="size-5" />
  </div>
);

export function Diagnose() {
  const { state } = useView();
  const [metric, setMetric] = useState<Metric>("CONSIDERATION");
  const [brand, setBrand] = useState<string>(BRANDS[0].id);
  const params = { metric, brand_id: brand, end_period: periodOf(state).end_period, filters: toFilterStrings(state.filters) };
  const deps = [state.viewId, metric, brand, params.end_period, JSON.stringify(params.filters)];
  // Facts only: the page's wording comes from the engine, so no model call is needed here.
  const facts = useAsync(() => diagnosisApi.diagnose(state.viewId, { ...params, narrate: false }), deps);
  const d = facts.data;
  const [top] = d?.hypotheses ?? [];
  const causes = (d?.hypotheses ?? []).filter((h) => h.id !== "noise").slice(0, 2);
  const brandLabel = BRANDS.find((b) => b.id === brand)?.name ?? "";
  const question = `Why did ${brandLabel}'s ${METRIC_LABEL[metric].toLowerCase()} change, and what should we do about it?`;

  return (
    <div className="space-y-4">
      <section className="rounded-2xl bg-lavender-100 p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center gap-2 text-lg font-semibold">
          <Lightbulb className="size-5 text-lavender-700" aria-hidden />
          Why did
          <select value={brand} onChange={(e) => setBrand(e.target.value)} className="rounded-md bg-transparent text-lavender-700 underline decoration-dotted">
            {BRANDS.map((b) => <option key={b.id} value={b.id}>{b.name}'s</option>)}
          </select>
          <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)} className="rounded-md bg-transparent text-lavender-700 underline decoration-dotted">
            {METRICS.map((m) => <option key={m} value={m}>{METRIC_LABEL[m].toLowerCase()}</option>)}
          </select>
          change?
        </div>

        {facts.error && <p className="text-red-ok">{facts.error.message}</p>}
        {!d && !facts.error && <p className="text-sm text-ink-soft">Running the numbers…</p>}
        {d && (
          <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl bg-white p-5">
            <div className="min-w-0 max-w-3xl">
              <p className="text-2xl font-semibold leading-snug">{d.plain.headline}</p>
              <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-soft">
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${d.plain.real ? "bg-red-100 text-red-ok" : "bg-gray-100 text-gray-600"}`}>
                  {d.plain.real ? "A real change" : "Normal ups and downs"}
                </span>
                <span>{d.plain.period.split(" vs ").reverse().join(" → ")}</span>
                {d.plain.group && <span>Biggest among {d.plain.group.split(":")[0]}</span>}
                {d.filters.length > 0 && <span>{d.filters_label}</span>}
              </p>
            </div>
            <button
              type="button"
              onClick={() => askAi(question)}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-lavender-700 px-4 py-2 text-sm font-semibold text-white hover:bg-lavender-500"
            >
              <Sparkles className="size-4" aria-hidden /> Ask AI about this
            </button>
          </div>
        )}
      </section>

      {d && top && (
        <>
          {d.plain.real ? (
            <div className="grid gap-3 lg:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr]">
              <Step n={1} label="What changed" change={{ from: d.headline.from, to: d.headline.to }} title={METRIC_LABEL[d.metric]} note={d.plain.stage ?? undefined} />
              {causes.map((h, i) => (
                <Fragment key={h.id}>
                  <Arrow />
                  <Step n={i + 2} label={i === 0 ? "Why" : "Who gained"} change={h.plain.change} title={h.plain.short ?? h.plain.title} note={h.plain.note} />
                </Fragment>
              ))}
              <Arrow />
              <Step n={causes.length + 2} label="Do this" title={top.plain.action ?? top.plain.next_step} note={top.plain.confirm && `To check it worked: ${top.plain.confirm}`} tone="mint" />
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              <Step n={1} label="What changed" change={{ from: d.headline.from, to: d.headline.to }} title={top.plain.title} />
              <Step n={2} label="Do this" title={top.plain.next_step} tone="mint" />
            </div>
          )}

          {d.plain.real && d.ruled_out.length > 0 && (
            <p className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
              <CircleSlash className="size-4" aria-hidden /> Checked, not the cause:
              {d.ruled_out.map((r) => (
                <span key={r} title={r} className="rounded-full bg-white px-2.5 py-0.5 text-ink">{r.split(":")[0]}</span>
              ))}
            </p>
          )}

          <details className="group rounded-xl bg-white/60 p-4">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-lavender-700">
              <ChevronRight className="size-4 transition group-open:rotate-90" aria-hidden />
              Show the evidence <span className="font-normal text-ink-soft">(the statistics behind this, for analysts)</span>
            </summary>
            <div className="mt-4 space-y-4">
              <p className="text-sm">{d.headline.verdict} The change is in {d.funnel_stage.locus}. Survey data shows a link, not proof.</p>
              <section className="space-y-3">
                {d.hypotheses.map((h, i) => <HypothesisCard key={h.id} h={h} rank={i + 1} />)}
              </section>
              {d.plain.real && <Evidence d={d} viewId={state.viewId} />}
              <p className="text-[11px] text-ink-soft">
                Compares the latest 3 months with the 3 months before (no overlap). Statistics pick the explanations.
              </p>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
