// What a public deployment relies on: CORS for the Pages origin only, a health check, and caps
// on paid model calls and on boost requests.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "./app.ts";
import { resetLimits } from "./limits.ts";

const VIEW = "/v2/labs/category-views/cv_dermo_skincare_nz";
const PAGES = "https://rayruixiao.github.io";
const from = (ip: string, init: RequestInit = {}) => ({ ...init, headers: { "x-forwarded-for": `${ip}, 10.0.0.1`, "content-type": "application/json", ...(init.headers ?? {}) } });

describe("hosting", () => {
  beforeEach(() => resetLimits());
  afterEach(() => {
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.MODEL_CALLS_PER_VISITOR_PER_HOUR;
    delete process.env.MODEL_CALLS_PER_DAY;
    delete process.env.BOOSTS_PER_VISITOR_PER_HOUR;
  });

  it("points to the docs from the root instead of 404", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ start_here: "/v2/category-views", health: "/healthz" });
  });

  it("answers the health check", async () => {
    const res = await app.request("/healthz");
    expect(await res.json()).toEqual({ ok: true });
  });

  it("allows CORS only for configured origins", async () => {
    process.env.ALLOWED_ORIGINS = `${PAGES}, http://localhost:4173`;
    const ok = await app.request("/v2/category-views", { headers: { origin: PAGES } });
    expect(ok.headers.get("access-control-allow-origin")).toBe(PAGES);
    const preflight = await app.request(`${VIEW}/chat`, { method: "OPTIONS", headers: { origin: PAGES, "access-control-request-method": "POST" } });
    expect(preflight.status).toBe(204);
    const other = await app.request("/v2/category-views", { headers: { origin: "https://evil.example" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("sends no CORS headers when no origins are configured", async () => {
    const res = await app.request("/v2/category-views", { headers: { origin: PAGES } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("caps chat turns per visitor, without affecting other visitors", async () => {
    process.env.MODEL_CALLS_PER_VISITOR_PER_HOUR = "1";
    const body = JSON.stringify({ messages: [{ role: "user", content: "hi" }] });
    const first = await app.request(`${VIEW}/chat`, from("1.1.1.1", { method: "POST", body }));
    expect(first.status).toBe(503); // assistant is off in tests, but the call was counted
    const second = await app.request(`${VIEW}/chat`, from("1.1.1.1", { method: "POST", body }));
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ error_code: "rate_limited", message: expect.stringMatching(/this hour/) });
    const someoneElse = await app.request(`${VIEW}/chat`, from("2.2.2.2", { method: "POST", body }));
    expect(someoneElse.status).toBe(503);
  });

  it("caps model calls for the whole server per day", async () => {
    process.env.MODEL_CALLS_PER_DAY = "1";
    const body = JSON.stringify({ messages: [{ role: "user", content: "hi" }] });
    await app.request(`${VIEW}/chat`, from("3.3.3.3", { method: "POST", body }));
    const res = await app.request(`${VIEW}/chat`, from("4.4.4.4", { method: "POST", body }));
    expect(await res.json()).toMatchObject({ error_code: "rate_limited", message: expect.stringMatching(/today/) });
  });

  it("falls back to the template summary over the limit instead of failing the diagnosis", async () => {
    process.env.MODEL_CALLS_PER_VISITOR_PER_HOUR = "0";
    const res = await app.request(`${VIEW}/diagnosis?narrate=true`, from("5.5.5.5"));
    expect(res.status).toBe(200);
    expect((await res.json()).narrative.source).toBe("template");
  });

  it("caps boost requests per visitor", async () => {
    process.env.BOOSTS_PER_VISITOR_PER_HOUR = "1";
    const body = JSON.stringify({ filters: ["Region:Otago"] });
    expect((await app.request(`${VIEW}/boost-leads`, from("6.6.6.6", { method: "POST", body }))).status).toBe(201);
    expect((await app.request(`${VIEW}/boost-leads`, from("6.6.6.6", { method: "POST", body }))).status).toBe(429);
  });
});
