// Campaign finder against a fake OpenRouter: only sourced, in-range results become suggestions,
// and nothing reaches the timeline until a person keeps it. No network, no real key.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "./app.ts";
import { parseItems } from "./campaigns.ts";
import { getDb } from "./db.ts";
import { resetLimits } from "./limits.ts";
import { setOpenRouterFetch } from "./llm.ts";

const LABS = "/v2/labs/category-views/cv_dermo_skincare_nz";
const BRAND = "avene"; // wave 0 (Dec 2025) for Avène: outside every window the other test files diagnose

const reply = (items: object[], cited: string[]) => ({
  model: "test",
  choices: [{
    finish_reason: "stop",
    message: {
      content: "Here you go:\n```json\n" + JSON.stringify(items) + "\n```",
      annotations: cited.map((url) => ({ type: "url_citation", url_citation: { url, title: "Source" } })),
    },
  }],
});

let requests: any[] = [];
function fake(body: object) {
  requests = [];
  setOpenRouterFetch((async (_u: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
}
const req = async (path: string, init?: { method: string; body?: object }) => {
  const res = await app.request(LABS + path, init && { method: init.method, headers: { "content-type": "application/json" }, body: JSON.stringify(init.body ?? {}) });
  return { status: res.status, body: (await res.json()) as any };
};
const search = () => req("/campaign-suggestions/search", { method: "POST", body: { brand_id: BRAND } });

const GOOD = {
  month: "2025-12", kind: "promotion", label: "Avène 30% off sun care", retailer: "Chemist Warehouse", url: "https://www.chemistwarehouse.co.nz/avene-sale/",
  detail: "30% off the Avène sun care range in store and online.", dates: "1–14 Dec 2025",
};
const RESULTS = [
  GOOD,
  { ...GOOD, label: "Made-up deal", url: "https://example.com/not-in-the-search" }, // not a page the search returned
  { ...GOOD, month: "2024-03", url: "https://lifepharmacy.co.nz/old" }, // before the survey started
  { month: "soon", kind: "promotion", label: "x", retailer: "y", url: "nope" }, // unreadable
];

beforeEach(() => { process.env.OPENROUTER_API_KEY = "test-key"; resetLimits(); });
afterEach(() => { delete process.env.OPENROUTER_API_KEY; });
afterAll(() => {
  getDb().prepare("DELETE FROM events WHERE source = 'web' AND brand_id = ?").run(BRAND);
  getDb().prepare("DELETE FROM campaign_suggestions WHERE brand_id = ?").run(BRAND);
});

describe("campaign finder", () => {
  it("keeps only results that cite a searched page and fall inside the survey", async () => {
    fake(reply(RESULTS, ["https://chemistwarehouse.co.nz/avene-sale", "https://lifepharmacy.co.nz/old"]));
    const { status, body } = await search();
    expect(status).toBe(200);
    expect(requests[0].plugins).toEqual([{ id: "web", max_results: 6 }]);
    expect(requests[0].messages[1].content).toMatch(/^Avène New Zealand promotions/);
    expect(body.found).toHaveLength(1);
    expect(body.found[0]).toMatchObject({ brand_name: "Avène", period: "2025-12-01", kind: "promotion", status: "pending", retailer: "Chemist Warehouse", detail: GOOD.detail, dates: GOOD.dates });
    expect(body.dropped).toEqual({ no_source: 1, outside_survey: 1, duplicate: 0, unreadable: 1 });

    // The same search again finds nothing new.
    const again = await search();
    expect(again.body.found).toHaveLength(0);
    expect(again.body.dropped.duplicate).toBe(1);
  });

  it("puts nothing on the timeline until it's kept", async () => {
    const pending = (await req("/campaign-suggestions?status=pending")).body.items.filter((s: any) => s.brand_id === BRAND);
    expect(pending).toHaveLength(1);
    const before = (await req("/events")).body.items;
    expect(before.some((e: any) => e.source === "web" && e.brand_id === BRAND)).toBe(false);

    const kept = await req(`/campaign-suggestions/${pending[0].id}/keep`, { method: "POST" });
    expect(kept.body).toMatchObject({ status: "kept", event_id: expect.any(Number) });
    const after = (await req("/events")).body.items;
    expect(after).toContainEqual(expect.objectContaining({
      brand_id: BRAND, source: "web", url: GOOD.url, label: "Avène 30% off sun care", retailer: "Chemist Warehouse", detail: GOOD.detail, dates: GOOD.dates, period: "2025-12-01",
    }));

    // Reviewing twice is refused.
    expect((await req(`/campaign-suggestions/${pending[0].id}/dismiss`, { method: "POST" })).status).toBe(409);
  });

  it("needs a web search key, and validates the brand", async () => {
    expect((await req("/campaign-suggestions/search", { method: "POST", body: { brand_id: "nope" } })).status).toBe(422);
    delete process.env.OPENROUTER_API_KEY;
    const r = await search();
    expect(r.status).toBe(503);
    expect(r.body.error_code).toBe("web_search_unavailable");
  });

  it("reads a JSON array out of prose or a code fence, and survives junk", () => {
    expect(parseItems('Sure! [{"a":1}] hope that helps')).toEqual([{ a: 1 }]);
    expect(parseItems("No results.")).toEqual([]);
    expect(parseItems("[not json]")).toEqual([]);
  });
});
