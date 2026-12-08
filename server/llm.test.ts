// The OpenRouter path (default model: DeepSeek) against a scripted fake API: provider choice,
// the tool loop, error mapping and the diagnosis summary. No network, no real key.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "./app.ts";
import { OPENROUTER_DEFAULT_MODEL, llmProvider, setOpenRouterFetch } from "./llm.ts";

const VIEW = "/v2/labs/category-views/cv_new_cars_nz";
const choice = (message: object, finish_reason = "stop") => ({ model: "deepseek/deepseek-v4.1-flash-1017", choices: [{ finish_reason, message }] });
const call = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } });

/** Fake chat-completions endpoint: scripted replies in order; records each request. */
function script(replies: (object | { status: number; body: object })[]) {
  const requests: { headers: Headers; body: any }[] = [];
  setOpenRouterFetch((async (_url: string, init: RequestInit) => {
    requests.push({ headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    const r: any = replies[requests.length - 1] ?? choice({ content: "(no more script)" });
    return "status" in r
      ? new Response(JSON.stringify(r.body), { status: r.status })
      : new Response(JSON.stringify(r), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  return requests;
}
const post = async (content: string) => {
  const res = await app.request(`${VIEW}/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content }] }) });
  return { status: res.status, body: (await res.json()) as any };
};

describe("provider choice", () => {
  afterEach(() => { delete process.env.OPENROUTER_API_KEY; delete process.env.LLM_PROVIDER; });
  it("uses OpenRouter when its key is set, unless LLM_PROVIDER says otherwise", () => {
    expect(llmProvider()).toBe("anthropic");
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    expect(llmProvider()).toBe("openrouter");
    process.env.LLM_PROVIDER = "anthropic";
    expect(llmProvider()).toBe("anthropic");
  });
});

describe("chat via OpenRouter", () => {
  beforeEach(() => {
    delete process.env.FUNNEL_LAB_DISABLE_LLM;
    process.env.OPENROUTER_API_KEY = "sk-or-test";
  });
  afterEach(() => {
    process.env.FUNNEL_LAB_DISABLE_LLM = "1";
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_MODEL;
  });

  it("runs tools in a loop and returns the answer with its working", async () => {
    const requests = script([
      choice({ content: null, tool_calls: [call("c1", "get_funnel", { filters: ["Region:Auckland"], brand_ids: ["tesla"] })] }, "tool_calls"),
      choice({ content: "In Auckland, consideration is 35%." }),
    ]);
    const { status, body } = await post("How is LRP doing in Auckland?");
    expect(status).toBe(200);
    expect(body).toMatchObject({ reply: "In Auckland, consideration is 35%.", model: "deepseek/deepseek-v4.1-flash-1017" });
    expect(body.tool_calls).toEqual([expect.objectContaining({ name: "get_funnel", ok: true })]);

    const first = requests[0];
    expect(first.headers.get("authorization")).toBe("Bearer sk-or-test");
    expect(first.body.model).toBe(OPENROUTER_DEFAULT_MODEL);
    expect(first.body.messages[0]).toMatchObject({ role: "system", content: expect.stringMatching(/reliability/) });
    const fn = first.body.tools.find((t: any) => t.function.name === "get_funnel").function;
    expect(fn.parameters.properties.filters.type).toBe("array");
    expect(JSON.stringify(first.body.tools)).not.toContain("$ref");
    // The tool result goes back with its call id, and carries reliability.
    const toolMsg = requests[1].body.messages.at(-1);
    expect(toolMsg).toMatchObject({ role: "tool", tool_call_id: "c1" });
    expect(toolMsg.content).toMatch(/indicator/);
  });

  it("uses OPENROUTER_MODEL when set", async () => {
    process.env.OPENROUTER_MODEL = "anthropic/claude-haiku-5.5";
    const requests = script([choice({ content: "Hi." })]);
    await post("hi");
    expect(requests[0].body.model).toBe("anthropic/claude-haiku-5.5");
  });

  it("returns readable errors for bad tool arguments so the model can retry", async () => {
    const requests = script([
      choice({ content: null, tool_calls: [call("c1", "get_funnel", "{not json"), call("c2", "no_such_tool", {})] }, "tool_calls"),
      choice({ content: "Done." }),
    ]);
    const { body } = await post("go");
    expect(body.reply).toBe("Done.");
    const results = requests[1].body.messages.filter((m: any) => m.role === "tool");
    expect(results.map((m: any) => JSON.parse(m.content).error)).toEqual(["invalid_json", "unknown_tool"]);
  });

  it("proposes a boost for the user to confirm and files nothing", async () => {
    script([
      choice({ content: null, tool_calls: [call("c1", "request_sample_boost", { filters: ["Region:Otago"] })] }, "tool_calls"),
      choice({ content: "Click confirm to send it." }),
    ]);
    const { body } = await post("Boost Otago");
    expect(body.pending_boost).toMatchObject({ filters: ["Region:Otago"] });
    // Other test files add leads in parallel, so check provenance rather than a count.
    const leads = (await (await app.request(`${VIEW}/boost-leads`)).json()).items;
    expect(leads.some((l: any) => l.requested_via === "chat")).toBe(false);
  });

  it("maps provider errors to the API's error envelope", async () => {
    script([{ status: 401, body: { error: { message: "No auth" } } }]);
    expect((await post("hi")).body).toMatchObject({ code: "503", error_code: "llm_not_configured", message: expect.stringMatching(/OPENROUTER_API_KEY/) });
    script([{ status: 402, body: {} }]);
    expect((await post("hi")).body).toMatchObject({ code: "502", message: expect.stringMatching(/credits/) });
    script([{ status: 429, body: { error: { message: "Rate limited" } } }]);
    expect((await post("hi")).body).toMatchObject({ code: "502", message: expect.stringMatching(/429: Rate limited/) });
  });

  it("writes the diagnosis summary with the same provider, and names the model", async () => {
    const requests = script([choice({ content: "Consideration fell 6.8 pts; it's real." })]);
    const res = await (await app.request(`${VIEW}/diagnosis?narrate=true`)).json();
    expect(res.narrative).toEqual({ text: "Consideration fell 6.8 pts; it's real.", source: "llm", model: "deepseek/deepseek-v4.1-flash-1017" });
    expect(requests[0].body.messages[1].content).toMatch(/^Evidence JSON/);
  });

  it("falls back to the template summary when the provider fails", async () => {
    script([{ status: 500, body: {} }]);
    const res = await (await app.request(`${VIEW}/diagnosis?narrate=true`)).json();
    expect(res.narrative.source).toBe("template");
  });

  it("searches the web as outside context, with sources, and caps searches per answer", async () => {
    const search = { model: "deepseek/deepseek-v4.1-flash", choices: [{ finish_reason: "stop", message: {
      content: "- Price rise reported in August 2026 [The Post](https://example.com/a)",
      annotations: [
        { type: "url_citation", url_citation: { url: "https://example.com/a", title: "The Post" } },
        { type: "url_citation", url_citation: { url: "https://example.com/a", title: "The Post" } },
      ],
    } }] };
    const requests = script([
      choice({ content: null, tool_calls: [call("c1", "diagnose_change", {}), call("c2", "search_web", { query: "Tesla New Zealand price 2026" })] }, "tool_calls"),
      search,
      choice({ content: null, tool_calls: [call("c3", "search_web", { query: "BYD New Zealand promotion 2026" }), call("c4", "search_web", { query: "one too many" })] }, "tool_calls"),
      search,
      choice({ content: "Consideration fell 7 points.\n\n**Outside context:** a price rise was reported [The Post](https://example.com/a)." }),
    ]);
    const { body } = await post("Why did our consideration drop?");
    expect(body.reply).toMatch(/Outside context/);
    // The search request uses OpenRouter's web plugin; the chat requests don't.
    expect(requests[1].body.plugins).toEqual([{ id: "web", max_results: 4 }]);
    expect(requests[0].body.plugins).toBeUndefined();
    // Sources are de-duplicated and the tool result says how to use them.
    const results = requests[4].body.messages.filter((m: any) => m.role === "tool").map((m: any) => JSON.parse(m.content));
    const searches = results.filter((r: any) => "sources" in r);
    expect(searches[0].sources).toEqual([{ title: "The Post", url: "https://example.com/a" }]);
    expect(searches[0].how_to_use).toMatch(/never use it to change a survey number/i);
    // Third search in one answer is refused.
    expect(results.at(-1)).toMatchObject({ error: "search_limit" });
    expect(body.tool_calls.map((t: any) => t.name)).toEqual(["diagnose_change", "search_web", "search_web", "search_web"]);
    // The answer comes with buttons for the views the diagnosis used: the trend, and the last 3 months against the 3 before.
    expect(body.views).toEqual([
      expect.objectContaining({ page: "funnel/timeline", metric: "CONSIDERATION", label: "Open Timeline · Consideration" }),
      expect.objectContaining({ page: "funnel/comparison", metric: "CONSIDERATION", label: "Open Comparison · Consideration · Last 3 months" }),
    ]);
  });

  it("offers search_web in the chat with the rule that it is outside context only", async () => {
    const requests = script([choice({ content: "Hi." })]);
    await post("hi");
    const names = requests[0].body.tools.map((t: any) => t.function.name);
    expect(names).toContain("search_web");
    expect(requests[0].body.messages[0].content).toMatch(/search_web gives outside context only/);
  });
});
