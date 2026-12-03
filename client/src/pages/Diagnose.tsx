// "Why did this move?" — root-cause diagnosis (Funnel Lab twist #1).
// Evidence renders instantly from the deterministic engine (narrate=false); the
// model-written summary is fetched second and swapped in when it arrives.
import { ArrowRight, Bot, CheckCircle2, ChevronRight, CircleSlash, Info, Lightbulb, Sparkles } from "lucide-react";
import { useState } from "react";
import { BRANDS, METRICS, METRIC_LABEL, WAVES, waveLabel, type Metric } from "../../../lib/domain.ts";
import { diagnosisApi, pct, type AiPerceptionItem, type Diagnosis, type Hypothesis } from "../api.ts";
import { IndicatorBadge } from "../components/IndicatorBadge.tsx";
import { periodOf, toFilterStrings, useView } from "../state.ts";
import { useAsync } from "../useAsync.ts";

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

/** One plain finding: a title, up to three points and (optionally) its next step. */
function PlainCard({ icon, eyebrow, title, points, tone = "white", children }: {
  icon: React.ReactNode; eyebrow: string; title: string; points?: string[]; tone?: "white" | "lavender" | "mint"; children?: React.ReactNode;
}) {
  const bg = tone === "mint" ? "bg-mint-100" : tone === "lavender" ? "bg-lavender-50" : "bg-white";
  return (
    <article className={`flex flex-col rounded-xl p-4 ${bg}`}>
      <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{icon}{eyebrow}</p>
      <h3 className="font-semibold leading-snug">{title}</h3>
      {points && points.length > 0 && (
        <ul className="mt-2 space-y-1.5 text-sm text-ink">
          {points.slice(0, 3).map((p) => <li key={p} className="flex gap-2"><span className="mt-2 size-1 shrink-0 rounded-full bg-lavender-500" />{p}</li>)}
        </ul>
      )}
      {children}
    </article>
  );
}

export function Diagnose() {
  const { state } = useView();
  const [metric, setMetric] = useState<Metric>("CONSIDERATION");
  const [brand, setBrand] = useState<string>(BRANDS[0].id);
  const params = { metric, brand_id: brand, end_period: periodOf(state).end_period, filters: toFilterStrings(state.filters) };
  const deps = [state.viewId, metric, brand, params.end_period, JSON.stringify(params.filters)];
  const facts = useAsync(() => diagnosisApi.diagnose(state.viewId, { ...params, narrate: false }), deps);
  const story = useAsync(() => diagnosisApi.diagnose(state.viewId, { ...params, narrate: true }), deps);
  const d = facts.data;
  const narrative = story.data?.narrative ?? d?.narrative;
  const [top, ...others] = d?.hypotheses ?? [];
  const down = (d?.headline.diff ?? 0) < 0;

  return (
    <div className="space-y-4">
      <section className="rounded-2xl bg-lavender-100 p-5">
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
          <div className="grid gap-5 rounded-xl bg-white p-5 md:grid-cols-[200px_1fr]">
            <div>
              <p className="text-xs text-ink-soft">{d.plain.period.split(" vs ").reverse().join(" → ")}</p>
              <p className="mt-1 text-3xl font-bold tabular-nums">
                {pct(d.headline.from)} <span className="text-ink-soft">→</span> {pct(d.headline.to)}
              </p>
              <span
                className={`mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  !d.plain.real ? "bg-gray-100 text-gray-600" : down ? "bg-red-100 text-red-ok" : "bg-mint-100 text-mint-600"
                }`}
              >
                {d.plain.real ? `${down ? "▼" : "▲"} ${Math.round(Math.abs(d.headline.diff) * 100)} points · a real change` : "Normal ups and downs"}
              </span>
              {d.filters.length > 0 && <p className="mt-2 text-xs text-ink-soft">{d.filters_label}</p>}
            </div>
            <div>
              <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-lavender-700">
                <Sparkles className="size-3.5" aria-hidden />
                {story.loading ? "Writing a summary…" : "In plain words"}
              </p>
              <p className="leading-relaxed">{narrative?.text}</p>
              <p className="mt-2 text-[11px] text-ink-soft">
                {narrative?.source === "llm" ? `Written by ${narrative.model ?? "AI"} from the findings below only.` : "Written from the findings below."} Survey data shows a link, not proof.
              </p>
            </div>
          </div>
        )}
      </section>

      {d && top && (
        <>
          <div className={`grid gap-4 ${d.plain.real ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
            <PlainCard
              icon={<Info className="size-3.5" aria-hidden />}
              eyebrow="What happened"
              title={d.plain.real ? `${d.plain.verdict}.` : `${d.plain.verdict}. ${top.plain.title.split(": ")[0]}.`}
              points={[d.plain.stage, d.plain.group && `Biggest drop: ${d.plain.group}`].filter((x): x is string => !!x)}
            />
            {d.plain.real && (
              <PlainCard icon={<Lightbulb className="size-3.5" aria-hidden />} eyebrow="Why, most likely" title={top.plain.title} points={top.plain.points} tone="lavender" />
            )}
            <PlainCard icon={<ArrowRight className="size-3.5" aria-hidden />} eyebrow="What to do next" title={top.plain.next_step} tone="mint" />
          </div>

          {d.plain.real && (others.length > 0 || d.ruled_out.length > 0) && (
            <div className="grid gap-4 md:grid-cols-2">
              {others.map((h) => (
                <PlainCard key={h.id} icon={<Lightbulb className="size-3.5" aria-hidden />} eyebrow="Also playing a part" title={h.plain.title} points={h.plain.points}>
                  <p className="mt-3 text-sm"><span className="font-semibold">Next: </span>{h.plain.next_step}</p>
                </PlainCard>
              ))}
              {d.ruled_out.length > 0 && (
                <PlainCard icon={<CircleSlash className="size-3.5" aria-hidden />} eyebrow="Checked and ruled out" title="These don't explain it" points={d.ruled_out} />
              )}
            </div>
          )}

          <details className="group rounded-xl bg-white/60 p-4">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-lavender-700">
              <ChevronRight className="size-4 transition group-open:rotate-90" aria-hidden />
              Show the evidence <span className="font-normal text-ink-soft">(the statistics behind this, for analysts)</span>
            </summary>
            <div className="mt-4 space-y-4">
              <p className="text-sm">{d.headline.verdict} The change is in {d.funnel_stage.locus}.</p>
              <section className="space-y-3">
                {d.hypotheses.map((h, i) => <HypothesisCard key={h.id} h={h} rank={i + 1} />)}
              </section>
              {d.plain.real && <Evidence d={d} viewId={state.viewId} />}
              <p className="text-[11px] text-ink-soft">
                Compares the latest 3 months with the 3 months before (no overlap). Statistics pick the explanations; AI only writes the summary.
              </p>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
