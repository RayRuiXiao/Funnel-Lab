import { describe, expect, it } from "vitest";
import { BRANDS, LATEST_YEAR_START as Y } from "../../lib/domain.ts";
import { fileName, shareQuery, shareUrl, toCsv, viewFromLink } from "./share.ts";
import { initialState, type ViewState } from "./state.ts";

const base = initialState("cv_new_cars_nz");
const ALL = BRANDS.map((b) => b.id);
const custom: ViewState = {
  ...base,
  range: { from: Y + 5, to: Y + 9 }, // May – Sep 2026
  trend: { months: 6, to: Y + 10, rolling: 1 },
  filters: { Gender: ["Female"], "Household income": ["$50,000 - $99,999", "$100,000 - $149,999"] },
  brands: ["tesla", "kia", "byd"], // the order of BRANDS, as a link writes them
};
/** A link as the app reads it: the query after the hash route's "?". */
const reopen = (q: URLSearchParams, kind: "range" | "trend") => viewFromLink(new URLSearchParams(q.toString()), kind, base);

describe("share links", () => {
  it("reopen the Timeline's period, filters and brands exactly", () => {
    const q = shareQuery(custom, "trend", { metric: "CONSIDERATION", lines: "tesla,byd" });
    expect(q.get("metric")).toBe("CONSIDERATION");
    expect(reopen(q, "trend")).toEqual({ ...base, trend: custom.trend, filters: custom.filters, brands: custom.brands });
  });

  it("reopen a snapshot page's date range, and leave the other kind of period alone", () => {
    const q = shareQuery(custom, "range");
    expect([q.get("from"), q.get("to"), q.get("months")]).toEqual(["2026-05", "2026-09", null]);
    expect(reopen(q, "range")).toEqual({ ...base, range: custom.range, filters: custom.filters, brands: custom.brands });
  });

  it("keep commas and dollar signs in filter values (income bands) intact", () => {
    const url = shareUrl("funnel/timeline", shareQuery(custom, "trend"), "https://example.test/");
    expect(url).toMatch(/^https:\/\/example\.test\/#\/funnel\/timeline\?/);
    const q = new URLSearchParams(url.split("?")[1]);
    expect(q.getAll("filter")).toEqual(["Gender:Female", "Household income:$50,000 - $99,999", "Household income:$100,000 - $149,999"]);
  });

  it("leave out brands when all are on, or when the page always shows every brand", () => {
    expect(shareQuery(base, "range").has("brands")).toBe(false);
    expect(shareQuery(custom, "range", {}, { brands: false }).has("brands")).toBe(false);
    expect(reopen(shareQuery(base, "trend"), "trend")!.brands).toEqual(ALL);
  });

  it("are the only links that set the view: Ask AI's links and plain pages carry no period", () => {
    expect(viewFromLink(new URLSearchParams("metric=CONSIDERATION&brand=byd&open=1712345"), "trend", base)).toBeNull();
    expect(viewFromLink(new URLSearchParams(""), "range", base)).toBeNull();
  });

  it("ignore anything unknown, and always keep your brand", () => {
    const q = new URLSearchParams("to=2026-08&months=7&rolling=5&filter=Planet:Mars&filter=Region:Otago&brands=ford,byd");
    expect(viewFromLink(q, "trend", base)).toEqual({
      ...base, trend: { months: base.trend.months, to: Y + 8, rolling: base.trend.rolling }, filters: { Region: ["Otago"] }, brands: ["tesla", "byd"],
    });
    expect(viewFromLink(new URLSearchParams("to=2027-01"), "trend", base)).toBeNull();
    expect(viewFromLink(new URLSearchParams("from=2026-10&to=2026-08"), "range", base)!.range).toEqual({ from: Y + 8, to: Y + 8 });
  });
});

describe("CSV", () => {
  it("quotes a field with a comma, quote or line break", () => {
    expect(toCsv([["Brand", "Group"], ["Tesla", "$50,000 - $99,999"], ['Say "hi"', "a\nb"], [12.5, 3]])).toBe(
      'Brand,Group\r\nTesla,"$50,000 - $99,999"\r\n"Say ""hi""","a\nb"\r\n12.5,3',
    );
  });
  it("names files plainly", () => {
    expect(fileName("funnel-lab", "Full funnel over time for BYD", "2025-12", "to", "2026-11")).toBe("funnel-lab-full-funnel-over-time-for-byd-2025-12-to-2026-11");
  });
});
