// Campaign finder against a fake OpenRouter: a find search, then a verify search. Only verified,
// real campaigns in mainstream channels with 2+ sources on different sites (pages the searches
// actually returned) become suggestions, and nothing reaches the timeline until a person keeps it.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "./app.ts";
import { parseItems, sameCampaign } from "./campaigns.ts";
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

const DEALER = "https://www.giltrapporsche.co.nz/offers/macan-finance/"; // independent (a dealer group)
const MEDIA = "https://www.nzautocar.co.nz/porsche-macan-finance-offer"; // independent (motoring media)
const DEALER2 = "https://www.giltrapporsche.co.nz/models/"; // same site as DEALER
const OFFICIAL = "https://www.porsche.com/nz/events/test-drive-weekend/"; // Porsche's own NZ pages
const SOCIAL = "https://www.facebook.com/PorscheNewZealand/posts/123"; // Porsche's NZ social account
const FAN = "https://www.facebook.com/porschefansclub/posts/9"; // a fan page: not official
const base = { month: "2025-12", kind: "promotion", retailer: "Porsche Centres", channel: "major retailer", scope: "range", dates: "1–14 Dec 2025" };
const CANDIDATES = [
  { ...base, label: "Porsche 1.9% finance on the Macan range", detail: "1.9% finance on every Macan model at Porsche Centres nationwide.", sources: [DEALER] }, // 0: kept, two independent sites
  { ...base, label: "Porsche one demo car reduced", scope: "single product", sources: [DEALER, MEDIA] }, // 1: one dealer's car
  { ...base, label: "Porsche summer brochure", sources: [DEALER, DEALER2] }, // 2: two pages, same independent site
  { ...base, label: "Porsche pop-up", sources: [DEALER, MEDIA] }, // 3: not verified
  { ...base, label: "Porsche old offer", month: "2024-03", sources: [DEALER, MEDIA] }, // 4: before the survey
  { ...base, kind: "campaign", label: "Porsche test-drive weekend", sources: [OFFICIAL] }, // 5: kept, one official page
  { ...base, kind: "campaign", label: "Porsche owners' convoy", sources: [SOCIAL] }, // 6: kept, the brand's NZ social account
  { ...base, kind: "campaign", label: "Porsche fan meet", sources: [FAN] }, // 7: a fan page alone isn't enough
  { month: "soon", kind: "promotion", label: "x" }, // unreadable
];
const VERDICTS = [
  { index: 0, verified: true, sources: [DEALER, MEDIA, "https://made-up.example/never-searched"] },
  { index: 1, verified: true, scope: "single product", sources: [DEALER, MEDIA] },
  { index: 2, verified: true, sources: [DEALER, DEALER2] },
  { index: 3, verified: false, sources: [] },
  { index: 4, verified: true, sources: [DEALER, MEDIA] },
  { index: 5, verified: true, sources: [OFFICIAL] },
  { index: 6, verified: true, sources: [SOCIAL] },
  { index: 7, verified: true, sources: [FAN] },
];
// Two focused find searches (offers; launches and prices), then the verify search.
const script = () => fake(reply(CANDIDATES, [DEALER]), reply([CANDIDATES[0]], []), reply(VERDICTS, [DEALER, MEDIA, DEALER2, OFFICIAL, SOCIAL, FAN]));

beforeEach(() => { process.env.OPENROUTER_API_KEY = "test-key"; resetLimits(); });
afterEach(() => { delete process.env.OPENROUTER_API_KEY; delete process.env.WEB_SEARCHES_PER_DAY; });
afterAll(() => {
  getDb().prepare("DELETE FROM events WHERE source = 'web' AND brand_id = ?").run(BRAND);
  getDb().prepare("DELETE FROM campaign_suggestions WHERE brand_id = ?").run(BRAND);
});

describe("campaign finder", () => {
  it("finds, then verifies: keeps real campaigns from one official source or two independent sites", async () => {
    script();
    const { status, body } = await search();
    expect(status).toBe(200);
    expect(requests).toHaveLength(3);
    expect(requests[0].plugins).toEqual([{ id: "web", max_results: 10 }]);
    // The default model thinks first; with its thinking on it once used the whole budget and wrote nothing.
    expect(requests[0].reasoning).toEqual({ enabled: false });
    expect(requests[0].max_tokens).toBeGreaterThanOrEqual(8000);
    expect(requests[0].messages[1].content).toMatch(/^Porsche New Zealand 2025–2026 offers, giveaways and competitions: test drive to win/);
    expect(requests[1].messages[1].content).toMatch(/^Porsche New Zealand 2025–2026 new model launches/);
    expect(requests[0].messages[0].content).toMatch(/one-off deal from a single dealership on one car is NOT a campaign/);
    expect(requests[2].messages[1].content).toMatch(/^0\. Porsche: Porsche 1\.9% finance on the Macan range/);
    expect(requests[2].messages[1].content.split("\n")).toHaveLength(8); // the same find from both searches is checked once
    expect(body.found.map((f: any) => f.label)).toEqual(["Porsche 1.9% finance on the Macan range", "Porsche test-drive weekend", "Porsche owners' convoy"]);
    expect(body.found[0]).toMatchObject({
      period: "2025-12-01", status: "pending", url: DEALER,
      sources: [DEALER, MEDIA], // the made-up link is dropped: no search returned it
    });
    expect(body.found[1].sources).toEqual([OFFICIAL]);
    expect(body.found[2].sources).toEqual([SOCIAL]);
    // Same-site pages and a fan page alone aren't trusted.
    expect(body.dropped).toEqual({ not_verified: 1, not_a_campaign: 1, too_few_sources: 2, outside_survey: 1, unreadable: 1 });

    // Searching again shows the same finds as they stand, rather than hiding them as duplicates.
    script();
    const again = await search();
    expect(again.body.found.map((f: any) => f.id)).toEqual(body.found.map((f: any) => f.id));
  });

  it("skips the verify search when nothing was found", async () => {
    fake(reply([], []), reply([], []));
    const { body } = await search();
    expect(body.found).toEqual([]);
    expect(requests).toHaveLength(2);
  });

  it("puts nothing on the timeline until it's kept, then keeps every source", async () => {
    const pending = (await req("/campaign-suggestions?status=pending")).body.items.filter((s: any) => s.brand_id === BRAND && s.label.includes("finance"));
    expect(pending).toHaveLength(1);
    expect((await req("/events")).body.items.some((e: any) => e.source === "web" && e.brand_id === BRAND)).toBe(false);

    const kept = await req(`/campaign-suggestions/${pending[0].id}/keep`, { method: "POST" });
    expect(kept.body).toMatchObject({ status: "kept", event_id: expect.any(Number) });
    expect((await req("/events")).body.items).toContainEqual(expect.objectContaining({
      brand_id: BRAND, source: "web", url: DEALER, sources: [DEALER, MEDIA], label: "Porsche 1.9% finance on the Macan range", retailer: "Porsche Centres", period: "2025-12-01",
    }));
    expect((await req(`/campaign-suggestions/${pending[0].id}/dismiss`, { method: "POST" })).status).toBe(409);
  });

  it("searches for the user's words in their time frame, and drops finds that started outside it", async () => {
    const taycan = { ...base, kind: "promotion", label: "Porsche test drive to win a Taycan", dates: "1–31 Dec 2025", sources: [OFFICIAL] };
    const later = { ...taycan, month: "2026-03", label: "Porsche win a Taycan, round two" }; // in the survey, outside the time frame
    fake(reply([taycan, later], [OFFICIAL]), reply([], []), reply([{ index: 0, verified: true, sources: [OFFICIAL] }, { index: 1, verified: true, sources: [OFFICIAL] }], [OFFICIAL]));
    const { status, body } = await req("/campaign-suggestions/search", {
      method: "POST", body: { brand_id: BRAND, keywords: "  win a Taycan ", from: "2025-12", to: "2025-12" },
    });
    expect(status).toBe(200);
    expect(requests[0].messages[1].content).toBe('Porsche New Zealand 2025 "win a Taycan"');
    expect(requests[1].messages[1].content).toMatch(/^Porsche NZ win a Taycan 2025: promotion terms and conditions/);
    expect(requests[0].messages[0].content).toMatch(/started in New Zealand between 2025-12 and 2025-12/);
    expect(requests[0].messages[0].content).toMatch(/Only campaigns that match "win a Taycan"/);
    expect(requests[0].messages[0].content).toMatch(/terms and conditions page on the brand's NZ site is strong evidence/);
    expect(body.found.map((f: any) => f.label)).toEqual(["Porsche test drive to win a Taycan"]);
    expect(body.found[0]).toMatchObject({ period: "2025-12-01", sources: [OFFICIAL] });
    expect(body.dropped.outside_survey).toBe(1);
  });

  it("checks the time frame and the words", async () => {
    const find = (b: object) => req("/campaign-suggestions/search", { method: "POST", body: { brand_id: BRAND, ...b } });
    for (const bad of [{ from: "2026-05", to: "2026-02" }, { from: "2024-01" }, { to: "2026-13" }, { to: "2026-12" }, { keywords: "x".repeat(81) }]) {
      const r = await find(bad);
      expect(r.status, JSON.stringify(bad)).toBe(422);
      expect(r.body.error_code).toBe("validation_failed");
    }
  });

  it("keeps a find with the links a person adds (e.g. an Instagram post), after the found sources", async () => {
    const pending = (await req("/campaign-suggestions?status=pending")).body.items.find((s: any) => s.brand_id === BRAND && s.label === "Porsche test drive to win a Taycan");
    const IG = "https://www.instagram.com/p/DYlSXnWlFvm/";
    const keep = (links: unknown) => req(`/campaign-suggestions/${pending.id}/keep`, { method: "POST", body: { links } });
    expect((await keep(["javascript:alert(1)"])).status).toBe(422);
    expect((await keep(["not a link"])).status).toBe(422);
    expect((await keep([IG, IG, IG, IG])).status).toBe(422); // at most 3
    const kept = await keep([IG, `${OFFICIAL}`]); // the official page is already a source: not repeated
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({ status: "kept", sources: [OFFICIAL, IG] });
    expect((await req("/events")).body.items).toContainEqual(expect.objectContaining({
      brand_id: BRAND, source: "web", label: "Porsche test drive to win a Taycan", url: OFFICIAL, sources: [OFFICIAL, IG],
    }));
  });

  it("removes a kept find for good, so the same search can find it again", async () => {
    const all = async () => (await req("/campaign-suggestions")).body.items.filter((s: any) => s.brand_id === BRAND);
    const kept = (await all()).find((s: any) => s.label === "Porsche test drive to win a Taycan");
    expect(kept).toMatchObject({ status: "kept", event_id: expect.any(Number) });
    const removed = await req(`/campaign-suggestions/${kept.id}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect((await all()).some((s: any) => s.id === kept.id)).toBe(false);
    expect((await req("/events")).body.items.some((e: any) => e.id === kept.event_id)).toBe(false);
    expect((await req(`/campaign-suggestions/${kept.id}`, { method: "DELETE" })).status).toBe(404);

    const taycan = { ...base, kind: "promotion", label: "Porsche test drive to win a Taycan", dates: "1–31 Dec 2025", sources: [OFFICIAL] };
    fake(reply([taycan], [OFFICIAL]), reply([], []), reply([{ index: 0, verified: true, sources: [OFFICIAL] }], [OFFICIAL]));
    const again = await req("/campaign-suggestions/search", { method: "POST", body: { brand_id: BRAND, keywords: "win a Taycan", from: "2025-12", to: "2025-12" } });
    expect(again.body.found.map((f: any) => f.label)).toEqual(["Porsche test drive to win a Taycan"]);
    expect(again.body.found[0]).toMatchObject({ status: "pending", event_id: null }); // found afresh, not kept
  });

  it("taking a kept campaign off the timeline puts it back with the finds, ready to add again", async () => {
    const pending = (await req("/campaign-suggestions?status=pending")).body.items.find((s: any) => s.brand_id === BRAND && s.label === "Porsche test drive to win a Taycan");
    const kept = await req(`/campaign-suggestions/${pending.id}/keep`, { method: "POST" });
    expect((await req(`/events/${kept.body.event_id}`, { method: "PATCH", body: { hidden: true } })).status).toBe(409); // web: use DELETE
    const del = await req(`/events/${kept.body.event_id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    expect(del.body).toMatchObject({ source: "web", label: "Porsche test drive to win a Taycan" });
    expect((await req("/events")).body.items.some((e: any) => e.id === kept.body.event_id)).toBe(false);
    const back = (await req("/campaign-suggestions")).body.items.find((s: any) => s.id === pending.id);
    expect(back).toMatchObject({ status: "pending", event_id: null });
    expect((await req(`/campaign-suggestions/${pending.id}/keep`, { method: "POST" })).body.status).toBe("kept");
  });

  it("corrects a find's name, details and links, and a kept one's timeline event with it", async () => {
    const find = (await req("/campaign-suggestions")).body.items.find((s: any) => s.brand_id === BRAND && s.label === "Porsche test drive to win a Taycan");
    expect(find.status).toBe("kept");
    const edit = (body: object) => req(`/campaign-suggestions/${find.id}`, { method: "PATCH", body });
    for (const bad of [{}, { label: " " }, { label: "x".repeat(121) }, { detail: "x".repeat(501) }, { sources: [] }, { sources: ["javascript:alert(1)"] }]) {
      expect((await edit(bad)).status, JSON.stringify(bad)).toBe(422);
    }
    const IG = "https://www.instagram.com/p/DYlSXnWlFvm/";
    const r = await edit({ label: "Test drive a Porsche, win a Taycan", detail: "  Book a test drive in December to enter.  ", sources: [IG, OFFICIAL, IG.slice(0, -1)] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ label: "Test drive a Porsche, win a Taycan", detail: "Book a test drive in December to enter.", url: IG, sources: [IG, OFFICIAL], status: "kept" });
    expect(r.body).not.toHaveProperty("found_label");
    expect((await req("/events")).body.items).toContainEqual(expect.objectContaining({
      id: find.event_id, label: "Test drive a Porsche, win a Taycan", detail: "Book a test drive in December to enter.", url: IG, sources: [IG, OFFICIAL],
    }));
    expect((await edit({ detail: null })).body).toMatchObject({ detail: null, label: "Test drive a Porsche, win a Taycan", sources: [IG, OFFICIAL] }); // only what's sent changes
    expect((await req("/campaign-suggestions/999999", { method: "PATCH", body: { label: "x" } })).status).toBe(404);

    // Corrected from its timeline event, the find follows; a kept campaign keeps at least one link.
    const viaEvent = await req(`/events/${find.event_id}`, { method: "PATCH", body: { label: "Porsche Taycan test-drive prize draw" } });
    expect(viaEvent.body).toMatchObject({ source: "web", label: "Porsche Taycan test-drive prize draw", sources: [IG, OFFICIAL] });
    expect((await req("/campaign-suggestions")).body.items.find((s: any) => s.id === find.id)).toMatchObject({ label: "Porsche Taycan test-drive prize draw", sources: [IG, OFFICIAL] });
    expect((await req(`/events/${find.event_id}`, { method: "PATCH", body: { sources: [] } })).status).toBe(422);
    expect((await req(`/events/${find.event_id}`, { method: "PATCH", body: { hidden: true, label: "x" } })).status).toBe(409); // a web campaign comes off with DELETE
    expect((await req("/events")).body.items.find((e: any) => e.id === find.event_id).label).toBe("Porsche Taycan test-drive prize draw"); // refused: nothing changed

    // A later search still knows it by the name it was found under: it comes back as edited, not as a second copy.
    const taycan = { ...base, kind: "promotion", label: "Porsche test drive to win a Taycan", dates: "1–31 Dec 2025", sources: [OFFICIAL] };
    fake(reply([taycan], [OFFICIAL]), reply([], []), reply([{ index: 0, verified: true, sources: [OFFICIAL] }], [OFFICIAL]));
    const again = await req("/campaign-suggestions/search", { method: "POST", body: { brand_id: BRAND, keywords: "win a Taycan", from: "2025-12", to: "2025-12" } });
    expect(again.body.found).toEqual([expect.objectContaining({ id: find.id, label: "Porsche Taycan test-drive prize draw", status: "kept" })]);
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

  it("merges the same campaign found twice under different wording, but not different campaigns on one page", () => {
    const tc = "https://www.honda.co.nz/im:ba93d1ec-e553-419f-bd43-b1db8f61991e/";
    const a = { month: "2026-05", label: "Test drive any new Honda to win a brand-new Honda Prelude", sources: [tc] };
    expect(sameCampaign(a, { month: "2026-05", label: "Test drive any Honda to win a new Prelude worth $69,990", sources: [] }, "Honda")).toBe(true);
    expect(sameCampaign(
      { month: "2026-04", label: "All-new Honda Prelude pricing confirmed at $69,990 +ORC; orders open", sources: [] },
      { month: "2026-04", label: "All-new Honda Prelude hybrid pricing confirmed at $69,990+ORC", sources: [] }, "Honda",
    )).toBe(true);
    expect(sameCampaign(a, { ...a, month: "2026-06" }, "Honda")).toBe(false); // another month
    expect(sameCampaign({ month: "2025-12", label: "Porsche one demo car reduced", sources: [DEALER] }, { month: "2025-12", label: "Porsche pop-up", sources: [DEALER] }, "Porsche")).toBe(false);
  });

  it("reads a JSON array out of prose or a code fence, and survives junk", () => {
    expect(parseItems('Sure! [{"a":1}] hope that helps')).toEqual([{ a: 1 }]);
    expect(parseItems("No results.")).toEqual([]);
    expect(parseItems("[not json]")).toEqual([]);
  });
});

describe("official sources", () => {
  it("knows each brand's own NZ website and NZ social accounts", async () => {
    const { isOfficialSource } = await import("../lib/domain.ts");
    expect(isOfficialSource("honda", "https://www.honda.co.nz/im:ba93d1ec/")).toBe(true);
    expect(isOfficialSource("tesla", "https://www.tesla.com/en_nz/model3")).toBe(true);
    expect(isOfficialSource("tesla", "https://www.tesla.com/en_au/model3")).toBe(false); // global site: NZ pages only
    expect(isOfficialSource("honda", "https://www.facebook.com/HondaNewZealand/posts/1")).toBe(true);
    expect(isOfficialSource("honda", "https://www.instagram.com/@hondanz/")).toBe(true);
    expect(isOfficialSource("honda", "https://www.facebook.com/hondafans/posts/1")).toBe(false); // names the brand, not NZ
    expect(isOfficialSource("honda", "https://www.inghamdriven.nz/honda/special/43/1339/")).toBe(false); // a dealer group is independent
    expect(isOfficialSource("byd", "https://www.honda.co.nz/")).toBe(false); // another brand's site
  });
});
