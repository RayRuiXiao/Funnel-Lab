// The chat endpoint runs the real SDK tool runner against a scripted fake API, so the loop,
// tool schemas, tool execution and the human-in-the-loop boost are tested without network.
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "./app.ts";
import { setClientFactory } from "./chat.ts";

const URL_ = "/v2/labs/category-views/cv_dermo_skincare_nz/chat";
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
const post = async (messages: unknown) => {
  const res = await app.request(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages }) });
  return { status: res.status, body: (await res.json()) as any };
};

describe("chat via Anthropic", () => {
  beforeEach(() => { delete process.env.FUNNEL_LAB_DISABLE_LLM; process.env.LLM_PROVIDER = "anthropic"; });
  afterEach(() => { process.env.FUNNEL_LAB_DISABLE_LLM = "1"; delete process.env.LLM_PROVIDER; });

  it("runs tools, feeds results back, and returns the answer with its working", async () => {
    const requests = script([
      msg([{ type: "tool_use", id: "tu_1", name: "get_funnel", input: { filters: ["Region:Auckland"], brand_ids: ["la-roche-posay"] } }], "tool_use"),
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
    const leads = await (await app.request("/v2/labs/category-views/cv_dermo_skincare_nz/boost-leads")).json();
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
