// Contract tests for the v2-shaped API, run against a freshly seeded test DB (see vitest.setup.ts).
import { describe, expect, it } from "vitest";
import { app } from "./app.ts";

const VIEW = "/v2/category-views/cv_new_cars_nz";
const get = async (path: string) => {
  const res = await app.request(path);
  return { status: res.status, body: (await res.json()) as any };
};
const q = (params: Record<string, string>) => "?" + new URLSearchParams(params).toString();

describe("category views", () => {
  it("lists views with a null next_token on the last page", async () => {
    const { status, body } = await get("/v2/category-views");
    expect(status).toBe(200);
    expect(body.items[0]).toMatchObject({ id: "cv_new_cars_nz", brand: { name: "Tesla" } });
    expect(body.next_token).toBeNull();
  });
  it("returns metadata with name/value dimensions", async () => {
    const { body } = await get(VIEW);
    expect(body.dimensions).toContainEqual({ name: "Age", value: "18 to 24 years" });
    expect(body.metrics).toContain("PROMPTED_AWARENESS");
  });
  it("404s with the v2 error envelope for an unknown view", async () => {
    const { status, body } = await get("/v2/category-views/nope");
    expect(status).toBe(404);
    expect(body).toEqual({ code: "404", message: expect.any(String), error_code: "category_view_not_found" });
  });
});

describe("funnel", () => {
  const base = { start_period: "2026-11-01", end_period: "2026-11-01" };

  it("returns percent as a 0–1 decimal with a sample indicator", async () => {
    const { body } = await get(`${VIEW}/funnel${q(base)}`);
    const pt = body.items.find((i: any) => i.brand_id === "tesla" && i.metric === "CONSIDERATION");
    expect(pt.value.percent).toBeGreaterThan(0);
    expect(pt.value.percent).toBeLessThan(1);
    expect(pt.sample.indicator).toBe("RELIABLE");
    expect(pt.is_account_brand).toBe(true);
  });

  it("detects the planted Tesla consideration drop as significant", async () => {
    const { body } = await get(`${VIEW}/funnel${q({ ...base, brand_ids: '["tesla"]', metrics: '["CONSIDERATION"]' })}`);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].change.diff).toBeLessThan(-0.03);
    expect(body.items[0].change.is_significant).toBe(true);
  });

  // The Comparison page reads each brand's last 3 or 6 months and its change against the same number of months just before.
  it("compares a longer window with the one just before it, and has no change when that's before the first wave", async () => {
    const six = await get(`${VIEW}/funnel${q({ ...base, smoothing: "6mo", metrics: '["PROMPTED_AWARENESS"]' })}`);
    expect(six.body.items).toHaveLength(11);
    expect(six.body.items[0].change.vs_period).toBe("2026-05-01");
    const twelve = await get(`${VIEW}/funnel${q({ ...base, smoothing: "12mo", metrics: '["PROMPTED_AWARENESS"]' })}`);
    expect(twelve.body.items[0].change.vs_period).toBe("2025-11-01"); // the survey's earlier year
    const first = { start_period: "2025-11-01", end_period: "2025-11-01", smoothing: "12mo", metrics: '["PROMPTED_AWARENESS"]' };
    expect((await get(`${VIEW}/funnel${q(first)}`)).body.items[0].change).toBeNull(); // Dec 2024 – Nov 2025: nothing before it
  });

  it("intersects across dimension types and drops thin points by default (minimum_indicator=DIRECTIONAL)", async () => {
    const filters = JSON.stringify(["Gender:Male", "Age:65+ years", "Region:Otago"]);
    const thin = await get(`${VIEW}/funnel${q({ ...base, filters })}`);
    expect(thin.body.items).toHaveLength(0);
    const all = await get(`${VIEW}/funnel${q({ ...base, filters, minimum_indicator: "INSUFFICIENT" })}`);
    expect(all.body.items[0].sample.indicator).toBe("INSUFFICIENT");
  });

  it("rejects filters without a colon (invalid_filter_string)", async () => {
    const { status, body } = await get(`${VIEW}/funnel${q({ ...base, filters: '["Age 18-24"]' })}`);
    expect(status).toBe(400);
    expect(body.error_code).toBe("invalid_filter_string");
  });

  it("rejects bad smoothing and non-first-of-month periods", async () => {
    expect((await get(`${VIEW}/funnel${q({ ...base, smoothing: "13mo" })}`)).body.error_code).toBe("invalid_smoothing_value");
    expect((await get(`${VIEW}/funnel${q({ start_period: "2026-11-15", end_period: "2026-11-01" })}`)).status).toBe(400);
    expect((await get(`${VIEW}/funnel${q({ end_period: "2026-11-01" })}`)).status).toBe(422);
  });

  it("paginates with an opaque next_token until it is null", async () => {
    const params = { start_period: "2026-09-01", end_period: "2026-11-01", page_size: "10" };
    let token: string | null = null;
    let total = 0;
    let pages = 0;
    do {
      const { body } = await get(`${VIEW}/funnel${q(token ? { ...params, next_token: token } : params)}`);
      total += body.items.length;
      token = body.next_token;
      pages++;
    } while (token && pages < 50);
    expect(token).toBeNull();
    expect(total).toBe(3 * 11 * 5); // periods × brands × metrics
  });

  it("rejects a tampered next_token", async () => {
    const { status, body } = await get(`${VIEW}/funnel${q({ ...base, next_token: "abc.def" })}`);
    expect(status).toBe(400);
    expect(body.error_code).toBe("invalid_next_token");
  });
});

describe("competitor average (labs)", () => {
  const AVG = "/v2/labs/category-views/cv_new_cars_nz/competitor-average";
  const six = { start_period: "2026-11-01", end_period: "2026-11-01", smoothing: "6mo" };
  const metrics = '["PROMPTED_AWARENESS","CONSIDERATION","USAGE"]';

  it("is the mean of the competitors' percentages, with a change against the preceding window", async () => {
    const { body } = await get(`${AVG}${q({ ...six, metrics })}`);
    const brands = (await get(`${VIEW}/funnel${q({ ...six, metrics, minimum_indicator: "INSUFFICIENT" })}`)).body.items.filter((i: any) => i.brand_id !== "tesla");
    expect(body.items).toHaveLength(3);
    for (const a of body.items) {
      const rivals = brands.filter((b: any) => b.metric === a.metric);
      expect(rivals).toHaveLength(10);
      expect(a.value.percent).toBeCloseTo(rivals.reduce((s: number, b: any) => s + b.value.percent, 0) / rivals.length, 10);
      expect(a.competitors).not.toContain("tesla");
      expect(a.change.vs_period).toBe("2026-05-01");
      expect(a.sample.size).toBe(rivals[0].sample.size);
    }
  });

  it("tests its change on respondent rows: small moves across every competitor are real", async () => {
    // Each person answers for every competitor, so their average is far steadier than any one brand.
    const { body } = await get(`${AVG}${q({ ...six, metrics })}`);
    const by = Object.fromEntries(body.items.map((a: any) => [a.metric, a]));
    expect(by.PROMPTED_AWARENESS.change.diff).toBeGreaterThan(0.01);
    expect(by.PROMPTED_AWARENESS.change.p_value).toBeLessThan(0.0001);
    expect(by.CONSIDERATION.change.p_value).toBeLessThan(0.05);
    expect(by.USAGE.change.p_value).toBeLessThan(0.05);
    for (const a of body.items) {
      expect(a.change.is_significant).toBe(true);
      expect(a.precision.ci[0]).toBeLessThan(a.value.percent);
      expect(a.precision.ci[1]).toBeGreaterThan(a.value.percent);
    }
  });

  it("averages only the competitors in brand_ids, and needs two of them", async () => {
    const two = await get(`${AVG}${q({ ...six, metrics: '["CONSIDERATION"]', brand_ids: '["tesla","byd","mg"]' })}`);
    const pair = (await get(`${VIEW}/funnel${q({ ...six, metrics: '["CONSIDERATION"]', brand_ids: '["byd","mg"]' })}`)).body.items;
    expect(two.body.items[0].competitors).toEqual(["byd", "mg"]);
    expect(two.body.items[0].value.percent).toBeCloseTo((pair[0].value.percent + pair[1].value.percent) / 2, 10);
    const one = await get(`${AVG}${q({ ...six, brand_ids: '["tesla","byd"]' })}`);
    expect(one.status).toBe(422);
    expect(one.body.error_code).toBe("validation_failed");
  });

  it("has no change when the window before would start before the first wave", async () => {
    const { body } = await get(`${AVG}${q({ start_period: "2025-11-01", end_period: "2025-11-01", smoothing: "12mo", metrics: '["CONSIDERATION"]' })}`);
    expect(body.items[0].change).toBeNull();
    const latest = await get(`${AVG}${q({ ...six, smoothing: "12mo", metrics: '["CONSIDERATION"]' })}`);
    expect(latest.body.items[0].change.vs_period).toBe("2025-11-01");
  });
});

describe("conversion, statements, profile", () => {
  const base = { start_period: "2026-09-01", end_period: "2026-11-01" };
  it("conversion_rate = to_weight / from_weight", async () => {
    const { body } = await get(`${VIEW}/conversion${q(base)}`);
    const c = body.items[0];
    expect(c.value.conversion_rate).toBeCloseTo(c.value.to_weight / c.value.from_weight, 10);
    // The likely range is based on the people at the earlier stage, so it's no bigger than the whole sample.
    expect(c.base_sample.size).toBeLessThanOrEqual(c.sample.size);
    expect(c.precision.ci[0]).toBeLessThanOrEqual(Math.min(1, c.value.conversion_rate));
    expect(c.precision.ci[1]).toBeGreaterThanOrEqual(Math.min(1, c.value.conversion_rate) - 1e-9);
  });
  it("statements are gated by PROMPTED_AWARENESS by default", async () => {
    const { body } = await get(`${VIEW}/statements${q(base)}`);
    expect(body.items[0].metric).toBe("PROMPTED_AWARENESS");
  });
  it("profile requires metric and rejects filters", async () => {
    expect((await get(`${VIEW}/profile${q(base)}`)).status).toBe(422);
    expect((await get(`${VIEW}/profile${q({ ...base, metric: "CONSIDERATION", filters: '["Gender:Female"]' })}`)).status).toBe(400);
    const { body } = await get(`${VIEW}/profile${q({ ...base, metric: "CONSIDERATION" })}`);
    expect(body.items[0].demographic).toEqual({ name: "Gender", value: "Female" });
    expect(body.items[0].category.value.percent).toBeGreaterThan(0);
  });
});

describe("investigation stage", () => {
  const period = { start_period: "2026-11-01", end_period: "2026-11-01" };
  it("sits between consideration and usage for every brand (the funnel is nested)", async () => {
    const { body } = await get(`${VIEW}/funnel${q({ ...period, minimum_indicator: "INSUFFICIENT" })}`);
    const items = body.items as any[];
    const brands = [...new Set(items.map((i) => i.brand_id))];
    expect(brands).toHaveLength(11);
    for (const b of brands) {
      const v = (m: string) => items.find((r) => r.brand_id === b && r.metric === m).value.percent;
      expect(v("INVESTIGATION")).toBeLessThanOrEqual(v("CONSIDERATION"));
      expect(v("INVESTIGATION")).toBeGreaterThanOrEqual(v("USAGE"));
    }
  });
  it("adds two conversion steps: consideration → investigation → usage", async () => {
    const { body } = await get(`${VIEW}/conversion${q({ ...period, brand_ids: '["tesla"]' })}`);
    expect(body.items.map((i: any) => i.metric)).toEqual([
      "PROMPTED_AWARENESS-CONSIDERATION", "CONSIDERATION-INVESTIGATION", "INVESTIGATION-USAGE", "USAGE-PREFERENCE",
      "CONSIDERATION-USAGE",
    ]);
    for (const i of body.items) expect(i.value.conversion_rate).toBeGreaterThan(0);
  });
  it("returns Consideration to Usage on the consideration base", async () => {
    const { body } = await get(`${VIEW}/conversion${q({ ...period, brand_ids: '["tesla"]' })}`);
    const r = (m: string) => body.items.find((i: any) => i.metric === m);
    const cu = r("CONSIDERATION-USAGE");
    expect(cu.value.from_weight).toBe(r("CONSIDERATION-INVESTIGATION").value.from_weight);
    expect(cu.value.to_weight).toBe(r("INVESTIGATION-USAGE").value.to_weight);
    expect(cu.value.conversion_rate).toBeCloseTo(cu.value.to_weight / cu.value.from_weight, 10);
    expect(cu.base_sample).toEqual(r("CONSIDERATION-INVESTIGATION").base_sample);
  });
});
