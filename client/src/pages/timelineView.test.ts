import { describe, expect, it } from "vitest";
import { BRANDS, METRICS, WAVES, type BrandId, type Metric } from "../../../lib/domain.ts";
import type { FunnelItem } from "../api.ts";
import { FULL_FUNNEL, STAGE_COLOR, chartTitle, legendRows, parseTrendLink, seriesQuery, trendLines, type TrendView } from "./timelineView.ts";

const item = (brand_id: BrandId, metric: Metric, wave: number, percent: number) => ({ brand_id, metric, period: WAVES[wave], value: { percent } }) as unknown as FunnelItem;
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

  it("gives each stage its own colour, none of them the change badges' red or green", () => {
    const colors = Object.values(STAGE_COLOR);
    expect(new Set(colors).size).toBe(METRICS.length);
    expect(colors).not.toContain("#c8473d");
    expect(colors).not.toContain("#3f8f5b");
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
