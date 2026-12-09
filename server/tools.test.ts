// The shared tool registry (used by MCP and the in-app chat), and the MCP server on top of it.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServer } from "./mcp.ts";
import { listBoostLeads } from "./reliability.ts";
import { TOOLS, runTool, type ToolContext } from "./tools.ts";

const byName = (n: string) => TOOLS.find((t) => t.name === n)!;
const chatCtx = (): ToolContext => ({ surface: "chat", pending: [] });
const call = (n: string, input: unknown = {}, ctx = chatCtx()) => runTool(byName(n), input, ctx) as Promise<any>;

describe("tool registry", () => {
  it("every number carries its reliability", async () => {
    const f = await call("get_funnel", { filters: ["Gender:Female", "Age:18 to 24 years", "Region:Auckland"] });
    expect(f.rows.length).toBe(11 * 5);
    for (const r of f.rows) {
      expect(["RELIABLE", "DIRECTIONAL", "INSUFFICIENT"]).toContain(r.indicator);
      expect(r.range[0]).toBeLessThanOrEqual(r.percent);
      expect(r.sample_size).toBeGreaterThan(0);
    }
    expect(f.rows[0].indicator).not.toBe("RELIABLE"); // a small group is flagged, never passed off as solid
  });

  it("returns a readable error the model can correct, instead of throwing", async () => {
    expect(await call("get_funnel", { filters: ["Planet:Mars"] })).toMatchObject({ error: "invalid_filter_string" });
    expect(await call("get_trend", { metric: "LOVE" })).toMatchObject({ error: "invalid_input" });
  });

  it("diagnose_change finds the planted cause", async () => {
    const d = await call("diagnose_change", {});
    expect(d.headline.significant).toBe(true);
    expect(d.hypotheses[0].title).toMatch(/value for money/);
  });

  it("only calls the team's own entries theirs: calendar campaigns are labelled as the market calendar", async () => {
    const d = await call("diagnose_change", {});
    const cited = d.hypotheses.flatMap((h: any) => [...h.evidence, ...h.plain.points]).filter((t: string) => /Pick Your Perk/.test(t));
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.join(" ")).toMatch(/a campaign on the market calendar/);
    expect(cited.join(" ")).not.toMatch(/your (team|milestone|logged|record)|\blogged\b/i); // ("Pick Your Perk" is the offer's name)
    expect(d.events_in_window.every((e: any) => typeof e.source === "string")).toBe(true);
    expect(d.events_in_window.find((e: any) => /Pick Your Perk/.test(e.label)).source).toMatch(/^market calendar \(.*not added by the team\)$/);
    const events = await call("get_events");
    expect(new Set(events.map((e: any) => e.source))).toContain("market calendar (researched for the demo, not added by the team)");
    const { INSTRUCTIONS } = await import("./tools.ts");
    expect(INSTRUCTIONS).toMatch(/Market calendar events aren't the team's/);
    expect(byName("get_events").description).not.toMatch(/team's logged/);
  });

  it("trend, statements, reliability, AI perception and events all answer", async () => {
    expect((await call("get_trend", { metric: "CONSIDERATION", brand_ids: ["tesla"] })).brands[0].latest_change.significant).toBe(true);
    expect((await call("get_statements", {})).rows.some((r: any) => r.statement === "Is good value for money")).toBe(true);
    expect((await call("check_reliability", { filters: ["Region:Otago", "Age:18 to 24 years"] })).status.indicator).toBe("INSUFFICIENT");
    const ai = (input: object) => call("get_ai_perception", { brand_ids: ["byd"], ...input }).then((r: any) => r[0].months);
    expect((await ai({})).map((m: any) => m.month).slice(0, 1)).toEqual(["Dec 25"]); // the latest 12 months
    expect(await ai({})).toHaveLength(12);
    expect(await ai({ start_period: "2024-12-01" })).toHaveLength(24); // Dec 2024 – Nov 2026
    expect((await call("get_events")).length).toBeGreaterThan(0);
  });

  it("get_trend shows the dashboard's 12 months by default, every point a full average, and reaches back on request", async () => {
    const months = async (input: object) => (await call("get_trend", { metric: "CONSIDERATION", brand_ids: ["tesla"], ...input })).brands[0].series.split(", ") as string[];
    const year = await months({});
    expect(year).toHaveLength(12);
    expect(year[0]).toMatch(/^Dec 25: /);
    expect((await months({ start_period: "2024-12-01" }))[0]).toMatch(/^Feb 25: /); // the survey's first full 3-month average
    expect((await months({ start_period: "2025-06-01", smoothing: "12mo" }))[0]).toMatch(/^Nov 25: /);
    expect(await call("get_trend", { metric: "CONSIDERATION", start_period: "2024-11-01" })).toMatchObject({ error: "validation_failed" });
    const { INSTRUCTIONS } = await import("./tools.ts");
    expect(INSTRUCTIONS).toMatch(/The survey runs monthly from December 2024 to November 2026/);
    expect(INSTRUCTIONS).toMatch(/add the year to any month outside the latest 12/); // two of every month: "August" alone is ambiguous
  });

  it("in chat, a boost is only proposed: nothing is filed until the user confirms", async () => {
    const before = listBoostLeads().length;
    const ctx = chatCtx();
    const r = await call("request_sample_boost", { filters: ["Region:Otago"] }, ctx);
    expect(r.status).toBe("awaiting_user_confirmation");
    expect(ctx.pending).toHaveLength(1);
    expect(ctx.pending[0].group).toMatch(/Otago/);
    expect(listBoostLeads().length).toBe(before);
  });

  it("over MCP (where the client approves each call), a boost files a lead", async () => {
    const r = await call("request_sample_boost", { filters: ["Region:Otago"], note: "test" }, { surface: "mcp", pending: [] });
    expect(r.id).toBeGreaterThan(0);
    expect(r.next_step).toMatch(/Brand Champion/);
  });
});

describe("MCP server", () => {
  async function connect() {
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await createMcpServer().connect(serverT);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientT);
    return client;
  }

  it("lists every MCP tool with read-only hints and instructions (web search is chat-only)", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.filter((t) => !t.surfaces || t.surfaces.includes("mcp")).map((t) => t.name).sort());
    expect(tools.map((t) => t.name)).not.toContain("search_web");
    expect(tools.find((t) => t.name === "get_funnel")!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "request_sample_boost")!.annotations?.readOnlyHint).toBe(false);
    expect(tools.find((t) => t.name === "summarize_trend")!.annotations?.readOnlyHint).toBe(true); // the Timeline's Summarize, for Claude too
    expect(client.getInstructions()).toMatch(/reliability/);
  });

  it("calls a tool and flags errors with isError", async () => {
    const client = await connect();
    const ok = (await client.callTool({ name: "get_funnel", arguments: { brand_ids: ["byd"] } })) as any;
    expect(JSON.parse(ok.content[0].text).result.rows[0].brand).toBe("BYD");
    const bad = (await client.callTool({ name: "get_funnel", arguments: { filters: ["Planet:Mars"] } })) as any;
    expect(bad.isError).toBe(true);
  });
});
