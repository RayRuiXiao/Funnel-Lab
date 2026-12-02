// In-app "Ask" chat: Claude answers marketers' questions using the same tools as the MCP
// server (server/tools.ts). The SDK's tool runner drives the loop; we record each tool call so
// the UI can show its working, and collect any boost the model proposes for the user to confirm.

import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { z } from "zod";
import { ApiError } from "./errors.ts";
import { INSTRUCTIONS, TOOLS, runTool, type PendingBoost, type ToolContext } from "./tools.ts";

export const MODEL = "claude-opus-5-5";
export interface ChatTurn { role: "user" | "assistant"; content: string }
export interface ToolCallLog { name: string; title: string; input: unknown; ok: boolean }
export interface ChatReply { reply: string; tool_calls: ToolCallLog[]; pending_boost: PendingBoost | null; model: string }

/** Injectable for tests; defaults to a real client (reads ANTHROPIC_API_KEY). */
export type ClientFactory = () => Anthropic;
let makeClient: ClientFactory = () => new Anthropic({ timeout: 90_000, maxRetries: 1 });
export const setClientFactory = (f: ClientFactory) => (makeClient = f);

/** JSON Schema of what the model may send: defaulted fields are optional, everything inlined (no $refs). */
export function inputSchema(shape: z.ZodRawShape) {
  const { $schema: _drop, ...schema } = z.toJSONSchema(z.object(shape), { io: "input" }) as Record<string, unknown>;
  return { ...schema, type: "object" as const };
}

export function buildTools(ctx: ToolContext, log: ToolCallLog[]) {
  return TOOLS.map((def) =>
    betaTool({
      name: def.name,
      description: def.description,
      inputSchema: inputSchema(def.input),
      // runTool validates with the same zod shape and returns readable errors the model can fix.
      run: async (input: unknown) => {
        const result = await runTool(def, input, ctx);
        log.push({ name: def.name, title: def.title, input, ok: !(typeof result === "object" && result !== null && "error" in result) });
        return JSON.stringify(result);
      },
    }),
  );
}

export async function chat(history: ChatTurn[]): Promise<ChatReply> {
  if (process.env.FUNNEL_LAB_DISABLE_LLM === "1") throw new ApiError(503, "llm_disabled", "The assistant is turned off (FUNNEL_LAB_DISABLE_LLM=1).");
  let client: Anthropic;
  try {
    client = makeClient();
  } catch {
    throw new ApiError(503, "llm_not_configured", "Set ANTHROPIC_API_KEY (or run `ant auth login`) to use the assistant.");
  }

  const ctx: ToolContext = { surface: "chat", pending: [] };
  const log: ToolCallLog[] = [];
  let final;
  try {
    final = await client.beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 8000,
      max_iterations: 8,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      system: INSTRUCTIONS,
      tools: buildTools(ctx, log),
      messages: history.map((t) => ({ role: t.role, content: t.content })),
    });
  } catch (e) {
    // No credentials surfaces as a plain Error when the first request is built.
    if (e instanceof Error && /authentication method/i.test(e.message)) {
      throw new ApiError(503, "llm_not_configured", "The assistant needs Claude credentials: set ANTHROPIC_API_KEY and restart the API.");
    }
    if (e instanceof Anthropic.AuthenticationError) throw new ApiError(503, "llm_not_configured", "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.");
    if (e instanceof Anthropic.APIError) throw new ApiError(502, "llm_unavailable", `The assistant couldn't reach Claude (${e.status ?? "network"}). Try again.`);
    throw e;
  }

  const text = final.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
  const reply =
    final.stop_reason === "refusal"
      ? "I can't help with that one. Try asking about the funnel, a change, or whether a group is big enough to act on."
      : text || "I couldn't put together an answer. Try rephrasing the question.";
  return { reply, tool_calls: log, pending_boost: ctx.pending.at(-1) ?? null, model: final.model };
}
