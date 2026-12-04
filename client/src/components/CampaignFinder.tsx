// "Find campaigns": web-searches a brand's real promotions (Chemist Warehouse, Life Pharmacy,
// Farmers…) and campaigns, and lists them for review. Nothing reaches the timeline until a person
// clicks Keep; the source link is right there to check first.
import { ExternalLink, Globe, Loader2 } from "lucide-react";
import { useState } from "react";
import { BRANDS, waveLabel, WAVES } from "../../../lib/domain.ts";
import { labs, type CampaignSearch, type CampaignSuggestion } from "../api.ts";
import { Dropdown, MenuItem } from "./Menu.tsx";

const KIND_LABEL: Record<string, string> = { promotion: "Promotion", pricing: "Price change", campaign: "Campaign", product: "Product", seasonality: "Season" };
export const kindLabel = (k: string) => KIND_LABEL[k] ?? k;
const colorOf = (id: string) => BRANDS.find((b) => b.id === id)?.color ?? "#999";
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

export function CampaignFinder({ viewId, pending, onSearched, onChanged }: {
  viewId: string;
  pending: CampaignSuggestion[];
  /** A brand was searched: highlight it on the chart so its markers show. */
  onSearched: (brandId: string) => void;
  /** Suggestions or events changed: reload them. */
  onChanged: () => void;
}) {
  const [brand, setBrand] = useState<string>(BRANDS.find((b) => b.id === "cerave")?.id ?? BRANDS[0].id);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CampaignSearch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<number | null>(null);

  const search = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await labs.findCampaigns(viewId, brand);
      setResult(r);
      onSearched(brand);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const review = async (s: CampaignSuggestion, action: "keep" | "dismiss") => {
    setReviewing(s.id); setError(null);
    try {
      await labs.reviewCampaign(viewId, s.id, action);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReviewing(null);
    }
  };
  const brandName = BRANDS.find((b) => b.id === brand)?.name ?? brand;
  const dropped = result ? result.dropped.no_source + result.dropped.outside_survey + result.dropped.unreadable : 0;

  return (
    <section className="rounded-3xl bg-lavender-100 p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-xl">
          <h2 className="text-lg">Campaigns and promotions</h2>
          <p className="text-[13px] text-ink-soft">
            Search the web for a brand's discounts at Chemist Warehouse, Life Pharmacy, Farmers and others, price changes and ad campaigns between {waveLabel(0)} and {waveLabel(WAVES.length - 1)}. Check each source, then keep the real ones: they appear on the chart and in "why" answers.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Dropdown label="Brand" value={brandName} width="w-56" align="right">
            {(close) => BRANDS.map((b) => (
              <MenuItem key={b.id} selected={b.id === brand} onClick={() => { setBrand(b.id); close(); }}>{b.name}</MenuItem>
            ))}
          </Dropdown>
          <button
            type="button"
            onClick={search}
            disabled={busy}
            className="flex h-12 items-center gap-2 rounded-xl bg-ink px-4 text-sm font-medium text-white transition hover:bg-ink/90 disabled:opacity-60"
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Globe className="size-4" aria-hidden />}
            {busy ? "Searching…" : "Find campaigns"}
          </button>
        </div>
      </div>

      <div className="rounded-2xl bg-[#fbf9f5] p-4 sm:p-5">
        {busy && <p className="mb-3 text-[13px] text-ink-soft">Searching the web for {brandName}. This can take up to a minute.</p>}
        {error && <p role="alert" className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>}
        {result && (
          <p className="mb-3 text-[13px] text-ink-soft">
            Found {result.found.length} new for {brandName}.
            {dropped > 0 && ` Left out ${dropped} that had no source page from the search or fell outside the survey months.`}
            {result.dropped.duplicate > 0 && ` ${result.dropped.duplicate} were already found.`}
          </p>
        )}
        {pending.length === 0 ? (
          <p className="text-[13px] text-ink-soft">Nothing waiting for review. Pick a brand and click Find campaigns.</p>
        ) : (
          <ul className="divide-y divide-[#efeaf5]">
            {pending.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
                <span className="w-14 shrink-0 text-[12px] font-semibold tabular-nums text-ink-soft">{waveLabel(WAVES.indexOf(s.period))}</span>
                <span className="flex min-w-0 flex-1 basis-64 items-start gap-2">
                  <span className="mt-1.5 size-2.5 shrink-0 rotate-45 border-[1.5px] border-dashed" style={{ borderColor: colorOf(s.brand_id) }} aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-sm">{s.label}</span>
                    <span className="block text-[12px] text-ink-soft">
                      {s.brand_name} · {kindLabel(s.kind)} · {s.retailer} ·{" "}
                      <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 underline decoration-dotted hover:text-ink">
                        {host(s.url)} <ExternalLink className="size-3" aria-hidden />
                      </a>
                    </span>
                  </span>
                </span>
                <span className="flex shrink-0 gap-1.5">
                  <button type="button" disabled={reviewing === s.id} onClick={() => review(s, "keep")} className="rounded-full bg-ink px-3 py-1 text-[12px] font-medium text-white hover:bg-ink/90 disabled:opacity-60">Keep</button>
                  <button type="button" disabled={reviewing === s.id} onClick={() => review(s, "dismiss")} className="rounded-full bg-white px-3 py-1 text-[12px] font-medium ring-1 ring-[#e4dfec] hover:bg-lavender-50 disabled:opacity-60">Dismiss</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[11px] leading-snug text-ink-soft">
          Found by an AI web search, so check the source before keeping. Results without a page from the search are left out. The survey data is synthetic; these campaigns are real, so treat any match as a lead, not proof.
        </p>
      </div>
    </section>
  );
}
