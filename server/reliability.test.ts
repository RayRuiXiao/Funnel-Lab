// Behaviour tests for the reliability fixer (Funnel Lab extension, /v2/labs/...).
import { describe, expect, it } from "vitest";
import { app } from "./app.ts";

const LABS = "/v2/labs/category-views/cv_new_cars_nz";
const get = async (path: string) => {
  const res = await app.request(path);
  return { status: res.status, body: (await res.json()) as any };
};
const reliability = (filters: string[], extra: Record<string, string> = {}) =>
  get(`${LABS}/reliability?${new URLSearchParams({ filters: JSON.stringify(filters), ...extra })}`);

describe("reliability report", () => {
  it("calls the whole category Reliable and suggests no fixes", async () => {
    const { body } = await reliability([]);
    expect(body.status).toMatchObject({ indicator: "RELIABLE", label: "Reliable", tone: "green" });
    expect(body.fixes).toEqual([]);
  });

  it("explains a thin stacked cut in plain language with a range, not a % confidence score", async () => {
    const { body } = await reliability(["Gender:Male", "Age:18 to 24 years", "Region:Wellington"]);
    expect(body.status.indicator).toBe("INSUFFICIENT");
    expect(body.plain_language).toMatch(/realistically anywhere from \d+% to \d+%/);
    expect(body.range[0]).toBeLessThan(body.value);
    expect(body.range[1]).toBeGreaterThan(body.value);
    expect(JSON.stringify(body)).not.toMatch(/confiden/i);
  });

  it("only offers free fixes that actually improve the indicator, best first", async () => {
    const { body } = await reliability(["Gender:Female", "Age:18 to 24 years", "Region:Auckland"]);
    const free = body.fixes.filter((f: any) => f.cost === "free");
    expect(free.length).toBeGreaterThan(0);
    const rank = { INSUFFICIENT: 0, DIRECTIONAL: 1, RELIABLE: 2 } as const;
    for (const f of free) expect(rank[f.result.indicator as keyof typeof rank]).toBeGreaterThan(rank[body.status.indicator as keyof typeof rank]);
    const ranks = free.map((f: any) => rank[f.result.indicator as keyof typeof rank]);
    expect([...ranks].sort((a, b) => b - a)).toEqual(ranks);
  });

  it("gives applyable parameters for each free fix", async () => {
    const { body } = await reliability(["Gender:Male", "Age:18 to 24 years", "Region:Wellington"]);
    for (const f of body.fixes.filter((x: any) => x.cost === "free")) expect(f.apply.smoothing ?? f.apply.filters).toBeDefined();
  });

  it("never offers more months than the page can show (max_smoothing), and ranks its best fixes among the rest", async () => {
    const thin = ["Gender:Female", "Age:65+ years"];
    const titles = async (extra: Record<string, string>) =>
      (await reliability(thin, { smoothing: "3mo", ...extra })).body.fixes.filter((f: any) => f.cost === "free").map((f: any) => f.title);
    expect(await titles({})).toEqual(["Use 6 months of data", "Add 55 to 64 years", "Use 12 months of data"]);
    // The 12-month fix is left out before the best three are picked, so the next-best fix takes its place.
    expect(await titles({ max_smoothing: "6mo" })).toEqual(["Use 6 months of data", "Add 55 to 64 years", "Remove the age filter"]);
    expect((await reliability(thin, { max_smoothing: "13mo" })).status).toBe(400);
  });

  it("always ends with a paid boost estimate (a range, with the rolling-window lag)", async () => {
    const { body } = await reliability(["Gender:Male", "Age:18 to 24 years", "Region:Wellington"]);
    const boost = body.fixes.at(-1);
    expect(boost.kind).toBe("boost");
    const [lo, hi] = boost.boost.extra_completes_per_month;
    expect(hi).toBeGreaterThan(lo);
    expect(boost.boost.months_until_readable).toBe(3);
  });
});

describe("boost leads", () => {
  it("creates a lead for the account team, not an order", async () => {
    const res = await app.request(`${LABS}/boost-leads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filters: ["Gender:Female", "Age:18 to 24 years", "Region:Auckland"], requested_via: "dashboard" }),
    });
    expect(res.status).toBe(201);
    const lead = (await res.json()) as any;
    expect(lead).toMatchObject({ status: "new", next_step: expect.stringContaining("Brand Champion") });
    const list = await get(`${LABS}/boost-leads`);
    expect(list.body.items.some((l: any) => l.id === lead.id)).toBe(true);
  });

  it("rejects a boost with no filters (that's the whole category)", async () => {
    const res = await app.request(`${LABS}/boost-leads`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(422);
  });
});
