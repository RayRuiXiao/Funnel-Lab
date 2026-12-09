// The chat endpoint runs the real SDK tool runner against a scripted fake API, so the loop,
// tool schemas, tool execution and the human-in-the-loop boost are tested without network.
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "./app.ts";
import { setClientFactory } from "./chat.ts";
import { setOpenRouterFetch } from "./llm.ts";

const URL_ = "/v2/labs/category-views/cv_new_cars_nz/chat";
const msg = (content: unknown[], stop_reason: string) => ({
  id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason, stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 10 },
});

/** Fake Messages API: returns scripted replies in order and records each request body. */
function script(replies: object[]) {
  const requests: any[] = [];
  setClientFactory(
    () =>
      new Anthropic({
        apiKey: "test",
        maxRetries: 0,
        fetch: (async (_url: string, init: RequestInit) => {
          requests.push(JSON.parse(String(init.body)));
          const body = replies[requests.length - 1] ?? msg([{ type: "text", text: "(no more script)" }], "end_turn");
          return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
        }) as typeof fetch,
      }),
  );
  return requests;
}
const post = async (messages: unknown, call?: object) => {
  const res = await app.request(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages, call }) });
  return { status: res.status, body: (await res.json()) as any };
};

describe("chat via Anthropic", () => {
  beforeEach(() => { delete process.env.FUNNEL_LAB_DISABLE_LLM; process.env.LLM_PROVIDER = "anthropic"; });
  afterEach(() => { process.env.FUNNEL_LAB_DISABLE_LLM = "1"; delete process.env.LLM_PROVIDER; });

  it("runs tools, feeds results back, and returns the answer with its working", async () => {
    const requests = script([
      msg([{ type: "tool_use", id: "tu_1", name: "get_funnel", input: { filters: ["Region:Auckland"], brand_ids: ["tesla"] } }], "tool_use"),
      msg([{ type: "text", text: "In Auckland, consideration is 35%." }], "end_turn"),
    ]);
    const { status, body } = await post([{ role: "user", content: "How is LRP doing in Auckland?" }]);
    expect(status).toBe(200);
    expect(body.reply).toBe("In Auckland, consideration is 35%.");
    expect(body.tool_calls).toEqual([expect.objectContaining({ name: "get_funnel", ok: true })]);

    // First request: model, system rules and all tools with JSON schemas.
    expect(requests[0].model).toBe("claude-opus-5-5");
    expect(requests[0].system).toMatch(/reliability/);
    expect(requests[0].tools.map((t: any) => t.name)).toContain("diagnose_change");
    expect(requests[0].tools.find((t: any) => t.name === "get_funnel").input_schema.properties.filters.type).toBe("array");
    // Defaulted fields must not be required, and schemas must be inlined (no $refs) for the model.
    expect(requests[0].tools.find((t: any) => t.name === "get_funnel").input_schema.required ?? []).not.toContain("filters");
    expect(JSON.stringify(requests[0].tools)).not.toContain("$ref");
    // Second request carries the tool result, with reliability in it.
    const result = requests[1].messages.at(-1).content[0];
    expect(result.type).toBe("tool_result");
    expect(JSON.stringify(result.content)).toMatch(/indicator/);
  });

  it("surfaces a proposed boost for the user to confirm, and files nothing", async () => {
    script([
      msg([{ type: "tool_use", id: "tu_1", name: "request_sample_boost", input: { filters: ["Region:Otago"] } }], "tool_use"),
      msg([{ type: "text", text: "Click confirm to send it to your Brand Champion." }], "end_turn"),
    ]);
    const { body } = await post([{ role: "user", content: "Yes, boost Otago please" }]);
    expect(body.pending_boost).toMatchObject({ filters: ["Region:Otago"], group: expect.stringMatching(/Otago/) });
    const leads = await (await app.request("/v2/labs/category-views/cv_new_cars_nz/boost-leads")).json();
    expect(leads.items.every((l: any) => l.requested_via !== "chat")).toBe(true);
  });

  it("handles a refusal without leaking a half answer", async () => {
    script([msg([{ type: "text", text: "partial" }], "refusal")]);
    const { body } = await post([{ role: "user", content: "something off-topic" }]);
    expect(body.reply).toMatch(/can't help/);
  });

  it("explains how to switch it on when there are no Claude credentials", async () => {
    const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    setClientFactory(() => new Anthropic({ maxRetries: 0, apiKey: null, authToken: null }));
    try {
      const { status, body } = await post([{ role: "user", content: "hi" }]);
      expect(status).toBe(503);
      expect(body).toMatchObject({ error_code: "llm_not_configured", message: expect.stringMatching(/ANTHROPIC_API_KEY/) });
    } finally {
      if (saved.key) process.env.ANTHROPIC_API_KEY = saved.key;
      if (saved.token) process.env.ANTHROPIC_AUTH_TOKEN = saved.token;
    }
  });

  it("validates the conversation and explains when the assistant is off", async () => {
    expect((await post([{ role: "assistant", content: "hi" }])).body.error_code).toBe("validation_failed");
    process.env.FUNNEL_LAB_DISABLE_LLM = "1";
    const off = await post([{ role: "user", content: "hi" }]);
    expect(off.status).toBe(503);
    expect(off.body.error_code).toBe("llm_disabled");
  });
});

// Automatic prompts (Why? buttons, suggested questions) carry their exact tool call: the server runs it
// once with the settings on screen and offers the model only what can add to it.
const WHY = {
  name: "diagnose_change",
  input: { brand_id: "byd", metric: "CONSIDERATION", filters: [], from_period: "2026-02-01", end_period: "2026-11-01", smoothing: "3mo" },
};

describe("automatic prompts via Anthropic", () => {
  beforeEach(() => { delete process.env.FUNNEL_LAB_DISABLE_LLM; process.env.LLM_PROVIDER = "anthropic"; });
  afterEach(() => { process.env.FUNNEL_LAB_DISABLE_LLM = "1"; delete process.env.LLM_PROVIDER; });

  it("runs a Why? button's diagnosis once, with exactly its settings, and offers only a web search", async () => {
    const requests = script([
      // The model tries the diagnosis again with other settings: refused, not run.
      msg([{ type: "tool_use", id: "tu_1", name: "diagnose_change", input: { brand_id: "byd" } }], "tool_use"),
      msg([{ type: "text", text: "BYD is winning on value." }], "end_turn"),
    ]);
    const { status, body } = await post([{ role: "user", content: "Why did BYD's consideration rise 7 points between February and November 2026?" }], WHY);
    expect(status).toBe(200);
    expect(body.tool_calls).toEqual([{ name: "diagnose_change", title: "Why did this move?", input: WHY.input, ok: true }]);
    expect(requests[0].tools.map((t: any) => t.name).sort()).toEqual(["diagnose_change", "search_web"]);
    expect(requests[0].system).toMatch(/came from a button on the dashboard/);
    const [, toolUse, toolResult] = requests[0].messages;
    expect(toolUse.content[0]).toMatchObject({ type: "tool_use", name: "diagnose_change", input: WHY.input });
    expect(JSON.parse(toolResult.content[0].content).comparison).toBe("Dec 25 – Feb 26 vs Sep 26 – Nov 26");
    expect(JSON.stringify(requests[1].messages.at(-1).content)).toMatch(/already_run/);
    expect(body.views[0]).toMatchObject({ page: "funnel/timeline", metric: "CONSIDERATION", brand: "byd" });
  });
});

describe("automatic prompts via OpenRouter", () => {
  let requests: any[] = [];
  beforeEach(() => {
    delete process.env.FUNNEL_LAB_DISABLE_LLM;
    process.env.LLM_PROVIDER = "openrouter";
    process.env.OPENROUTER_API_KEY = "test";
    requests = [];
    setOpenRouterFetch((async (_u: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      const body = { model: "test", choices: [{ finish_reason: "stop", message: { content: "Yes: that group is solid." } }] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
  });
  afterEach(() => {
    process.env.FUNNEL_LAB_DISABLE_LLM = "1";
    delete process.env.LLM_PROVIDER;
    delete process.env.OPENROUTER_API_KEY;
  });

  it("hands the model a suggestion's call already made, with no other tools", async () => {
    const call = { name: "check_reliability", input: { brand_id: "tesla", metric: "CONSIDERATION", filters: ["Gender:Female", "Age:25 to 34 years", "Region:Auckland"] } };
    const { body } = await post([{ role: "user", content: "Can I trust the numbers for women aged 25–34 in Auckland?" }], call);
    expect(body.reply).toBe("Yes: that group is solid.");
    expect(body.tool_calls).toEqual([expect.objectContaining({ name: "check_reliability", input: call.input, ok: true })]);
    expect(requests).toHaveLength(1);
    expect(requests[0].tools.map((t: any) => t.function.name)).toEqual(["check_reliability"]);
    const [, question, made, result] = requests[0].messages;
    expect(question).toEqual({ role: "user", content: "Can I trust the numbers for women aged 25–34 in Auckland?" });
    expect(made).toMatchObject({ role: "assistant", tool_calls: [{ function: { name: "check_reliability", arguments: JSON.stringify(call.input) } }] });
    expect(result).toMatchObject({ role: "tool", tool_call_id: made.tool_calls[0].id });
  });

  it("answers Summarize from its summarize_trend call, already made with the view's settings, offering nothing else", async () => {
    const call = {
      name: "summarize_trend",
      input: { show: "FULL_FUNNEL", brand_id: "byd", filters: ["Region:Auckland"], start_period: "2025-12-01", end_period: "2026-11-01", smoothing: "3mo" },
    };
    const question = "Summarize this view: Full funnel for BYD, Dec 2025 — Nov 2026, 3-month average, Auckland.";
    const { status, body } = await post([{ role: "user", content: question }], call);
    expect(status).toBe(200);
    expect(body.tool_calls).toEqual([{ name: "summarize_trend", title: "Summarize this trend", input: call.input, ok: true }]);
    expect(requests[0].tools.map((t: any) => t.function.name)).toEqual(["summarize_trend"]);
    const [, , made, result] = requests[0].messages;
    expect(made.tool_calls[0].function).toEqual({ name: "summarize_trend", arguments: JSON.stringify(call.input) });
    expect(JSON.parse(result.content)).toMatchObject({ view: "full_funnel", brand: "BYD", group: "people in Auckland", summary: expect.stringMatching(/^From December 2025 to November 2026, among people in Auckland,/) });
    // Its "Open …" button is the Timeline it summarised.
    expect(body.views).toEqual([
      { page: "funnel/timeline", show: "full-funnel", brand: "byd", filters: ["Region:Auckland"], label: "Open Timeline · Full funnel · BYD · Auckland" },
    ]);
  });

  it("only takes calls the app's own prompts use", async () => {
    const { status, body } = await post([{ role: "user", content: "hi" }], { name: "request_sample_boost", input: { filters: ["Region:Otago"] } });
    expect(status).toBe(422);
    expect(body.error_code).toBe("validation_failed");
    expect(requests).toHaveLength(0);
  });
});
