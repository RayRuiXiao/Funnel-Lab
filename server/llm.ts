// Which model provider the assistant uses, and a small OpenRouter client.
//
// Provider choice (first match wins):
//   LLM_PROVIDER=openrouter|anthropic   explicit
//   OPENROUTER_API_KEY is set           → openrouter (cheap default model, see OPENROUTER_DEFAULT_MODEL)
//   otherwise                           → anthropic (ANTHROPIC_API_KEY)
//
// OpenRouter speaks the OpenAI chat-completions format, so tools are sent as `functions` and the
// tool loop is written here (about 40 lines) instead of using the Anthropic SDK's tool runner.
// Keys only ever come from the environment (.env locally, a secret on a host); never from the repo.

import { ApiError } from "./errors.ts";

export type Provider = "openrouter" | "anthropic";
/** Cheap, tool-capable default. Override with OPENROUTER_MODEL (any id from openrouter.ai/models). */
export const OPENROUTER_DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
export const ANTHROPIC_MODEL = "claude-opus-5-5";

export function llmProvider(): Provider {
  const p = process.env.LLM_PROVIDER?.toLowerCase();
  if (p === "openrouter" || p === "anthropic") return p;
  return process.env.OPENROUTER_API_KEY ? "openrouter" : "anthropic";
}
export const openRouterModel = () => process.env.OPENROUTER_MODEL || OPENROUTER_DEFAULT_MODEL;

// ---------- OpenRouter (OpenAI-compatible) ----------
export interface OrToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export type OrMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OrToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export interface OrTool { type: "function"; function: { name: string; description: string; parameters: object } }
interface OrAnnotation { type: string; url_citation?: { url: string; title?: string } }
interface OrResponse {
  model: string;
  choices: { finish_reason: string | null; message: { content: string | null; tool_calls?: OrToolCall[]; annotations?: OrAnnotation[] } }[];
}

/** Injectable for tests (scripted responses, no network). */
let orFetch: typeof fetch = (...a) => fetch(...a);
export const setOpenRouterFetch = (f: typeof fetch) => (orFetch = f);

export async function openRouterComplete(
  body: { messages: OrMessage[]; tools?: OrTool[]; max_tokens: number; plugins?: object[]; reasoning?: { effort?: "low" | "medium" | "high"; enabled?: boolean } },
  timeoutMs = 90_000,
): Promise<OrResponse> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new ApiError(503, "llm_not_configured", "The assistant needs a model key: set OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) in .env and restart the API.");
  let res: Response;
  try {
    res = await orFetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "X-Title": "Funnel Lab" },
      body: JSON.stringify({ model: openRouterModel(), ...body }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new ApiError(502, "llm_unavailable", "The assistant couldn't reach OpenRouter (network). Try again.");
  }
  if (res.status === 401) throw new ApiError(503, "llm_not_configured", "OpenRouter rejected the key. Check OPENROUTER_API_KEY.");
  if (res.status === 402) throw new ApiError(502, "llm_unavailable", "The OpenRouter account is out of credits.");
  if (!res.ok) {
    const detail = await res.json().then((j: any) => j?.error?.message).catch(() => undefined);
    throw new ApiError(502, "llm_unavailable", `OpenRouter returned ${res.status}${detail ? `: ${detail}` : ""}. Try again.`);
  }
  return (await res.json()) as OrResponse;
}

/**
 * Tool loop: ask, run any tools the model calls, send the results back, repeat until it answers.
 * `run` must never throw for bad input: it returns a readable error the model can correct.
 */
export async function openRouterToolLoop(opts: {
  system: string;
  messages: OrMessage[];
  tools: OrTool[];
  run: (name: string, input: unknown) => Promise<string>;
  maxIterations?: number;
}): Promise<{ text: string; model: string; refused: boolean }> {
  const messages: OrMessage[] = [{ role: "system", content: opts.system }, ...opts.messages];
  let model = openRouterModel();
  for (let i = 0; i < (opts.maxIterations ?? 8); i++) {
    const res = await openRouterComplete({ messages, tools: opts.tools, max_tokens: 4000 });
    model = res.model || model;
    const choice = res.choices[0];
    if (!choice) throw new ApiError(502, "llm_unavailable", "OpenRouter returned no answer. Try again.");
    if (choice.finish_reason === "content_filter") return { text: "", model, refused: true };
    const calls = choice.message.tool_calls ?? [];
    if (!calls.length) return { text: choice.message.content?.trim() ?? "", model, refused: false };

    messages.push({ role: "assistant", content: choice.message.content, tool_calls: calls });
    for (const call of calls) {
      let input: unknown;
      try {
        input = JSON.parse(call.function.arguments || "{}");
      } catch {
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "invalid_json", message: "Arguments must be valid JSON." }) });
        continue;
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: await opts.run(call.function.name, input) });
    }
  }
  return { text: "", model, refused: false };
}

// ---------- Web search (OpenRouter's web plugin) ----------
export interface WebResult { summary: string; sources: { title: string; url: string }[] }

/**
 * One web search: a short factual summary with its sources. Uses OpenRouter's web plugin on the
 * configured model (about 1 US cent a search with DeepSeek). The caller decides how results may be
 * used; in this app they are outside context only and never change a survey number.
 */
export async function openRouterWebSearch(query: string): Promise<WebResult> {
  const res = await openRouterComplete(
    {
      messages: [
        {
          role: "system",
          content:
            "You research recent real-world news for a brand marketer. Reply with up to 4 short factual bullet points, newest first, " +
            "each with its month and year if known and a markdown link to its source. Only state what the sources say. " +
            "If nothing relevant is found, reply exactly: No relevant results.",
        },
        { role: "user", content: query },
      ],
      max_tokens: 2000,
      plugins: [{ id: "web", max_results: 4 }],
    },
    60_000,
  );
  const msg = res.choices[0]?.message;
  const seen = new Set<string>();
  const sources = (msg?.annotations ?? [])
    .flatMap((a) => (a.type === "url_citation" && a.url_citation?.url ? [{ title: a.url_citation.title || a.url_citation.url, url: a.url_citation.url }] : []))
    .filter((x) => !seen.has(x.url) && seen.add(x.url));
  return { summary: msg?.content?.trim() || "No relevant results.", sources };
}
