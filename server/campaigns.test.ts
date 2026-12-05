// Campaign finder against a fake OpenRouter: a find search, then a verify search. Only verified,
// real campaigns in mainstream channels with 2+ sources on different sites (pages the searches
// actually returned) become suggestions, and nothing reaches the timeline until a person keeps it.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "./app.ts";
import { parseItems } from "./campaigns.ts";
import { getDb } from "./db.ts";
import { resetLimits } from "./limits.ts";
import { setOpenRouterFetch } from "./llm.ts";

const LABS = "/v2/labs/category-views/cv_new_cars_nz";
const BRAND = "porsche"; // Dec 2025 for Porsche: outside every window the other test files diagnose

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
function fake(...replies: object[]) {
  requests = [];
  setOpenRouterFetch((async (_u: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    const r = replies[requests.length - 1] ?? reply([], []);
    return new Response(JSON.stringify(r), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
}
const req = async (path: string, init?: { method: string; body?: object }) => {
  const res = await app.request(LABS + path, init && { method: init.method, headers: { "content-type": "application/json" }, body: JSON.stringify(init.body ?? {}) });
  return { status: res.status, body: (await res.json()) as any };
};
const search = () => req("/campaign-suggestions/search", { method: "POST", body: { brand_id: BRAND } });

const CW = "https://www.porsche.com/nz/offers/macan-finance/";
const FARMERS = "https://www.nzautocar.co.nz/porsche-macan-finance-offer";
const CW2 = "https://www.porsche.com/nz/models/";
const base = { month: "2025-12", kind: "promotion", retailer: "Porsche Centres", channel: "major retailer", scope: "range", dates: "1–14 Dec 2025" };
const CANDIDATES = [
  { ...base, label: "Porsche 1.9% finance on the Macan range", detail: "1.9% finance on every Macan model at Porsche Centres nationwide.", sources: [CW] }, // 0: kept
  { ...base, label: "Porsche one demo car reduced", scope: "single product", sources: [CW, FARMERS] }, // 1: one product
  { ...base, label: "Porsche summer brochure", sources: [CW, CW2] }, // 2: two pages, same site
  { ...base, label: "Porsche pop-up", sources: [CW, FARMERS] }, // 3: not verified
  { ...base, label: "Porsche old offer", month: "2024-03", sources: [CW, FARMERS] }, // 4: before the survey
  { month: "soon", kind: "promotion", label: "x" }, // unreadable
];
const VERDICTS = [
  { index: 0, verified: true, sources: [CW, FARMERS, "https://made-up.example/never-searched"] },
  { index: 1, verified: true, scope: "single product", sources: [CW, FARMERS] },
  { index: 2, verified: true, sources: [CW, CW2] },
  { index: 3, verified: false, sources: [] },
  { index: 4, verified: true, sources: [CW, FARMERS] },
];
// Two focused find searches (offers; launches and prices), then the verify search.
const script = () => fake(reply(CANDIDATES, [CW]), reply([CANDIDATES[0]], []), reply(VERDICTS, [CW, FARMERS, CW2]));

beforeEach(() => { process.env.OPENROUTER_API_KEY = "test-key"; resetLimits(); });
afterEach(() => { delete process.env.OPENROUTER_API_KEY; delete process.env.WEB_SEARCHES_PER_DAY; });
afterAll(() => {
  getDb().prepare("DELETE FROM events WHERE source = 'web' AND brand_id = ?").run(BRAND);
  getDb().prepare("DELETE FROM campaign_suggestions WHERE brand_id = ?").run(BRAND);
});

describe("campaign finder", () => {
  it("finds, then verifies: keeps only real campaigns with 2+ sources on different sites", async () => {
    script();
    const { status, body } = await search();
    expect(status).toBe(200);
    expect(requests).toHaveLength(3);
    expect(requests[0].plugins).toEqual([{ id: "web", max_results: 10 }]);
    expect(requests[0].messages[1].content).toMatch(/^Porsche New Zealand 2025–2026 offers, giveaways and competitions: test drive to win/);
    expect(requests[1].messages[1].content).toMatch(/^Porsche New Zealand 2025–2026 new model launches/);
    expect(requests[0].messages[0].content).toMatch(/one-off deal from a single dealership on one car is NOT a campaign/);
    expect(requests[2].messages[1].content).toMatch(/^0\. Porsche: Porsche 1\.9% finance on the Macan range/);
    expect(requests[2].messages[1].content.split("\n")).toHaveLength(5); // the same find from both searches is checked once
    expect(body.found).toHaveLength(1);
    expect(body.found[0]).toMatchObject({
      label: "Porsche 1.9% finance on the Macan range", period: "2025-12-01", status: "pending", url: CW,
      sources: [CW, FARMERS], // the made-up link is dropped: no search returned it
    });
    expect(body.dropped).toEqual({ not_verified: 1, not_a_campaign: 1, too_few_sources: 1, outside_survey: 1, duplicate: 0, unreadable: 1 });

    script();
    const again = await search();
    expect(again.body.found).toHaveLength(0);
    expect(again.body.dropped.duplicate).toBe(1);
  });

  it("skips the verify search when nothing was found", async () => {
    fake(reply([], []), reply([], []));
    const { body } = await search();
    expect(body.found).toEqual([]);
    expect(requests).toHaveLength(2);
  });

  it("puts nothing on the timeline until it's kept, then keeps every source", async () => {
    const pending = (await req("/campaign-suggestions?status=pending")).body.items.filter((s: any) => s.brand_id === BRAND);
    expect(pending).toHaveLength(1);
    expect((await req("/events")).body.items.some((e: any) => e.source === "web" && e.brand_id === BRAND)).toBe(false);

    const kept = await req(`/campaign-suggestions/${pending[0].id}/keep`, { method: "POST" });
    expect(kept.body).toMatchObject({ status: "kept", event_id: expect.any(Number) });
    expect((await req("/events")).body.items).toContainEqual(expect.objectContaining({
      brand_id: BRAND, source: "web", url: CW, sources: [CW, FARMERS], label: "Porsche 1.9% finance on the Macan range", retailer: "Porsche Centres", period: "2025-12-01",
    }));
    expect((await req(`/campaign-suggestions/${pending[0].id}/dismiss`, { method: "POST" })).status).toBe(409);
  });

  it("needs a key and room for both searches in today's cap", async () => {
    expect((await req("/campaign-suggestions/search", { method: "POST", body: { brand_id: "nope" } })).status).toBe(422);
    process.env.WEB_SEARCHES_PER_DAY = "2";
    expect((await search()).status).toBe(429);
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
