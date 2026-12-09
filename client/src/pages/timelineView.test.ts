import { describe, expect, it } from "vitest";
import { BRANDS, LATEST_YEAR_START as Y, METRICS, WAVES, type BrandId, type Metric } from "../../../lib/domain.ts";
import type { FunnelItem } from "../api.ts";
import {
  ACCENT_COLORS, CHANGE_COLOR, FULL_FUNNEL, STAGE_COLOR, chartTitle, legendRows, parseTrendLink, seriesQuery, summaryAsk, trendCsvRows, trendLines, trendLinkParams, type TrendView,
} from "./timelineView.ts";

// Colour distance as people see it: CIELAB ΔE (1976), sRGB with a D65 white. Over ~25 reads as a different colour.
const linear = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const toHex = (rgb: number[]) =>
  `#${rgb.map((c) => Math.min(1, Math.max(0, c))).map((c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)).map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("")}`;
function lab(hex: string) {
  const [r, g, b] = linear(hex);
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [x, y, z] = [(0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047, 0.2126729 * r + 0.7151522 * g + 0.072175 * b, (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883].map(f);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const deltaE = (a: string, b: string) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));
// Colour-blind vision at full strength (Machado, Oliveira & Fernandes 2009).
const MACHADO = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const simulate = (hex: string, kind: keyof typeof MACHADO) => {
  const rgb = linear(hex);
  return toHex(MACHADO[kind].map((row) => row.reduce((s, m, i) => s + m * rgb[i], 0)));
};

const item =(brand_id: BrandId, metric: Metric, wave: number, percent: number) => ({ brand_id, metric, period: WAVES[wave], value: { percent } }) as unknown as FunnelItem;
const consideration: TrendView = { kind: "metric", metric: "CONSIDERATION" };
const bydFunnel: TrendView = { kind: "funnel", brand: "byd" };

describe("Show trends for: a metric, or Full funnel", () => {
  it("asks for one metric for the brands in the Brands filter, or every stage for one brand", () => {
    expect(seriesQuery(consideration, ["tesla", "byd"])).toEqual({ brand_ids: ["tesla", "byd"], metrics: ["CONSIDERATION"] });
    expect(seriesQuery(bydFunnel, ["tesla", "byd", "kia"])).toEqual({ brand_ids: ["byd"], metrics: [...METRICS] });
  });

  it("draws a line per brand for a metric, in each brand's colour, points in month order", () => {
    const items = [item("byd", "CONSIDERATION", 2, 0.3), item("tesla", "CONSIDERATION", 1, 0.2), item("byd", "CONSIDERATION", 1, 0.25), item("tesla", "USAGE", 1, 0.05)];
    const lines = trendLines(consideration, items);
    expect(lines.map((l) => [l.id, l.name, l.color])).toEqual([
      ["byd", "BYD", BRANDS.find((b) => b.id === "byd")!.color],
      ["tesla", "Tesla", BRANDS.find((b) => b.id === "tesla")!.color],
    ]);
    expect(lines[0].points.map((p) => p.period)).toEqual([WAVES[1], WAVES[2]]);
    // A metric left over from Full funnel (while the new one loads) never joins a brand's line.
    expect(lines[1].points).toHaveLength(1);
  });

  it("draws a line per funnel stage for one brand, top of the funnel first, in the stage colours", () => {
    const items = [...METRICS].reverse().flatMap((m, i) => [item("byd", m, 0, 0.1 * (i + 1)), item("tesla", m, 0, 0.5)]);
    const lines = trendLines(bydFunnel, items);
    expect(lines.map((l) => l.name)).toEqual(["Awareness", "Consideration", "Investigation", "Usage", "Preference"]);
    expect(lines.map((l) => l.color)).toEqual(METRICS.map((m) => STAGE_COLOR[m]));
    expect(lines.every((l) => l.points.length === 1 && l.points[0].brand_id === "byd")).toBe(true);
  });

  it("gives each stage a colour clearly unlike the others, the change badges' red and green, and the lavender accents", () => {
    const stages = Object.values(STAGE_COLOR);
    for (const [i, a] of stages.entries()) {
      for (const b of stages.slice(i + 1)) expect(deltaE(a, b), `${a} vs ${b}`).toBeGreaterThan(30);
      for (const b of [CHANGE_COLOR.down, CHANGE_COLOR.up]) expect(deltaE(a, b), `${a} vs badge ${b}`).toBeGreaterThan(30);
      for (const b of ACCENT_COLORS) expect(deltaE(a, b), `${a} vs accent ${b}`).toBeGreaterThan(20);
    }
  });

  it("keeps the stages apart for colour-blind readers too", () => {
    const stages = Object.values(STAGE_COLOR);
    for (const kind of ["protan", "deutan", "tritan"] as const) {
      for (const [i, a] of stages.entries()) {
        for (const b of stages.slice(i + 1)) expect(deltaE(simulate(a, kind), simulate(b, kind)), `${kind}: ${a} vs ${b}`).toBeGreaterThan(15);
      }
    }
  });

  it("ranks brands in the legend by the last month, but keeps the funnel's order for stages", () => {
    const end = 3;
    const brands = trendLines(consideration, [item("tesla", "CONSIDERATION", end, 0.2), item("kia", "CONSIDERATION", end, 0.4), item("mg", "CONSIDERATION", end - 1, 0.9)]);
    // MG has no point in the last month, so no row.
    expect(legendRows(consideration, brands, end).map((r) => r.line.id)).toEqual(["kia", "tesla"]);
    const stages = trendLines(bydFunnel, [item("byd", "PREFERENCE", end, 0.08), item("byd", "USAGE", end, 0.07), item("byd", "PROMPTED_AWARENESS", end, 0.75)]);
    expect(legendRows(bydFunnel, stages, end).map((r) => [r.line.name, r.point.value.percent])).toEqual([["Awareness", 0.75], ["Usage", 0.07], ["Preference", 0.08]]);
  });

  it("names the card after the metric, or the brand's full funnel", () => {
    expect(chartTitle(consideration)).toBe("Consideration over time");
    expect(chartTitle(bydFunnel)).toBe("Full funnel over time for BYD");
  });
});

describe("Timeline links", () => {
  it("opens a metric for all brands with the linked brand highlighted (Ask AI's Open buttons)", () => {
    expect(parseTrendLink({ metric: "CONSIDERATION", brand: "byd" })).toEqual({ show: "CONSIDERATION", brand: "byd" });
    expect(parseTrendLink({ metric: "USAGE" })).toEqual({ show: "USAGE" });
  });
  it("opens a brand's full funnel, or the client brand's without one", () => {
    expect(parseTrendLink({ show: "full-funnel", brand: "byd" })).toEqual({ show: FULL_FUNNEL, brand: "byd" });
    expect(parseTrendLink({ show: "full-funnel", metric: "USAGE" })).toEqual({ show: FULL_FUNNEL, brand: "tesla" });
  });
  it("ignores anything it doesn't know", () => {
    expect(parseTrendLink({ metric: "NOPE", brand: "nope" })).toEqual({});
    expect(parseTrendLink({ show: "full-funnel", brand: "nope" })).toEqual({ show: FULL_FUNNEL, brand: "tesla" });
    expect(parseTrendLink({ show: "everything", brand: "kia" })).toEqual({ brand: "kia" });
    expect(parseTrendLink({ show: null, metric: null, brand: null })).toEqual({});
  });
});

describe("Timeline share links and data", () => {
  const read = (p: Record<string, string>) => parseTrendLink({ show: p.show ?? null, metric: p.metric ?? null, brand: p.brand ?? null, lines: p.lines ?? null });
  it("carry what's shown and exactly the highlighted lines, and read back the same", () => {
    expect(trendLinkParams(consideration, ["tesla", "byd"])).toEqual({ metric: "CONSIDERATION", lines: "tesla,byd" });
    expect(read(trendLinkParams(consideration, ["tesla", "byd"]))).toEqual({ show: "CONSIDERATION", lines: ["tesla", "byd"] });
    expect(read(trendLinkParams(bydFunnel, ["PROMPTED_AWARENESS", "USAGE"]))).toEqual({ show: FULL_FUNNEL, brand: "byd", lines: ["PROMPTED_AWARENESS", "USAGE"] });
    // Nothing highlighted is a choice too.
    expect(read(trendLinkParams(consideration, []))).toEqual({ show: "CONSIDERATION", lines: [] });
  });
  it("keep only lines that belong to the view", () => {
    expect(parseTrendLink({ metric: "USAGE", lines: "tesla,USAGE,ford" })).toEqual({ show: "USAGE", lines: ["tesla"] });
    expect(parseTrendLink({ show: "full-funnel", lines: "tesla,USAGE" })).toEqual({ show: FULL_FUNNEL, brand: "tesla", lines: ["USAGE"] });
  });

  it("give a CSV row per line and month, with the range, people and months averaged", () => {
    const point = (brand_id: BrandId, metric: Metric, wave: number) =>
      ({ brand_id, metric, period: WAVES[wave], value: { percent: 0.4567 }, precision: { ci: [0.41, 0.502] }, sample: { size: 150, indicator: "DIRECTIONAL" } }) as unknown as FunnelItem;
    const rows = trendCsvRows(consideration, trendLines(consideration, [point("byd", "CONSIDERATION", 0) /* the survey's first month */, point("byd", "CONSIDERATION", 5)]), 3, "Female");
    expect(rows).toEqual([
      ["Month", "Brand", "Metric", "Value (%)", "Likely low (%)", "Likely high (%)", "People", "Reliability", "Months averaged", "Demographics"],
      ["2024-12", "BYD", "Consideration", "45.7", "41.0", "50.2", 150, "Directional", 1, "Female"],
      ["2025-05", "BYD", "Consideration", "45.7", "41.0", "50.2", 150, "Directional", 3, "Female"],
    ]);
    const funnelRows = trendCsvRows(bydFunnel, trendLines(bydFunnel, [point("byd", "USAGE", 4)]), 1, "All demographics");
    expect(funnelRows[1].slice(0, 3)).toEqual(["2025-04", "BYD", "Usage"]);
  });
});

describe("Summarize", () => {
  const ALL = BRANDS.map((b) => b.id);
  it("asks Ask AI about the view on screen, naming it, with the summarize_trend call for exactly that view", () => {
    const awareness = summaryAsk({ view: { kind: "metric", metric: "PROMPTED_AWARENESS" }, from: Y, to: Y + 11, rolling: 3, filters: [], brands: ALL });
    expect(awareness.question).toBe(`Summarize this view: Awareness, Dec 2025 — Nov 2026, 3-month average, all demographics, ${ALL.length} brands.`);
    expect(awareness.call).toEqual({
      name: "summarize_trend",
      input: { show: "PROMPTED_AWARENESS", brand_ids: ALL, filters: [], start_period: WAVES[Y], end_period: WAVES[Y + 11], smoothing: "3mo" },
    });
    const funnel = summaryAsk({ view: { kind: "funnel", brand: "byd" }, from: Y + 5, to: Y + 10, rolling: 1, filters: ["Gender:Female", "Region:Auckland"], brands: ["tesla"] });
    expect(funnel.question).toBe("Summarize this view: Full funnel for BYD, May 2026 — Oct 2026, no rolling average, Female, Auckland.");
    expect(funnel.call.input).toEqual({
      show: FULL_FUNNEL, brand_id: "byd", filters: ["Gender:Female", "Region:Auckland"], start_period: WAVES[Y + 5], end_period: WAVES[Y + 10], smoothing: "1mo",
    });
  });
});
