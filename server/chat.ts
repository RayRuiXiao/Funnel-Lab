// In-app "Ask AI" chat: a model answers marketers' questions using the same tools as the MCP
// server (server/tools.ts). The provider is OpenRouter (default model: DeepSeek, cheap) or
// Anthropic, chosen in server/llm.ts. Either way we record each tool call so the UI can show its
// working, and collect any boost the model proposes for the user to confirm.
//
// Automatic prompts (a "Why?" button, a suggested question) arrive with the exact tool call they need,
// made with the settings on screen. The server runs that call itself and hands the model its result,
// so the answer is about exactly what was clicked, and the model is offered only the one further tool
// that can add to it (web search, for a "why"). Typed questions leave the model to choose its tools.

import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { z } from "zod";
import type { AskCall } from "../lib/domain.ts";
import { ApiError } from "./errors.ts";
import { ANTHROPIC_MODEL, llmProvider, openRouterToolLoop, type OrTool } from "./llm.ts";
import { INSTRUCTIONS, TOOLS, runTool, type PendingBoost, type ToolContext, type ToolDef } from "./tools.ts";
import { viewsFor, type DashboardView } from "./views.ts";

/** Tools offered in the chat (search_web is chat-only). */
const CHAT_TOOLS = TOOLS.filter((t) => !t.surfaces || t.surfaces.includes("chat"));

/** After an automatic prompt's own call, the only further tools offered. */
const FOLLOW_UPS: Record<AskCall["name"], string[]> = {
  diagnose_change: ["search_web"], // outside context for a "why"; the diagnosis already covers the rest
  check_reliability: [],
  get_statements: [],
  get_ai_perception: [],
  summarize_trend: [], // the Timeline's Summarize: the facts and a ready-made summary are all it needs
};
const PREFILL_ID = "app_prefill_0";
const ALREADY_RUN = JSON.stringify({
  error: "already_run",
  message: "The app already ran this with the exact settings on screen. Its result is above: answer from it.",
});

export const MODEL = ANTHROPIC_MODEL;
export interface ChatTurn { role: "user" | "assistant"; content: string }
export interface ToolCallLog { name: string; title: string; input: unknown; ok: boolean }
export interface ChatReply { reply: string; tool_calls: ToolCallLog[]; pending_boost: PendingBoost | null; model: string; views: DashboardView[] }

const REFUSAL = "I can't help with that one. Try asking about the funnel, a change, or whether a group is big enough to act on.";
const EMPTY = "I couldn't put together an answer. Try rephrasing the question.";

/** Injectable for tests; defaults to a real client (reads ANTHROPIC_API_KEY). */
export type ClientFactory = () => Anthropic;
let makeClient: ClientFactory = () => new Anthropic({ timeout: 90_000, maxRetries: 1 });
export const setClientFactory = (f: ClientFactory) => (makeClient = f);

/** JSON Schema of what the model may send: defaulted fields are optional, everything inlined (no $refs). */
export function inputSchema(shape: z.ZodRawShape) {
  const { $schema: _drop, ...schema } = z.toJSONSchema(z.object(shape), { io: "input" }) as Record<string, unknown>;
  return { ...schema, type: "object" as const };
}

/** Runs one tool for either provider and records it for the UI. Never throws for bad input. */
async function execute(def: ToolDef, input: unknown, ctx: ToolContext, log: ToolCallLog[]) {
  // runTool validates with the same zod shape and returns readable errors the model can fix.
  const result = await runTool(def, input, ctx);
  log.push({ name: def.name, title: def.title, input, ok: !(typeof result === "object" && result !== null && "error" in result) });
  return JSON.stringify(result);
}

/** One chat turn's setup: the tools on offer, the system prompt, and an automatic prompt's call already made. */
interface Turn {
  tools: ToolDef[];
  system: string;
  prefilled: { name: string; input: unknown; result: string } | null;
  /** Runs a tool the model called; an automatic prompt's own tool isn't run twice. */
  run: (def: ToolDef, input: unknown) => Promise<string>;
}

export function buildTools(ctx: ToolContext, log: ToolCallLog[], defs: ToolDef[] = CHAT_TOOLS, run?: Turn["run"]) {
  return defs.map((def) =>
    betaTool({ name: def.name, description: def.description, inputSchema: inputSchema(def.input), run: (input: unknown) => (run ? run(def, input) : execute(def, input, ctx, log)) }),
  );
}

export async function chat(history: ChatTurn[], call?: AskCall): Promise<ChatReply> {
  if (process.env.FUNNEL_LAB_DISABLE_LLM === "1") throw new ApiError(503, "llm_disabled", "The assistant is turned off (FUNNEL_LAB_DISABLE_LLM=1).");
  const ctx: ToolContext = { surface: "chat", pending: [] };
  const log: ToolCallLog[] = [];
  const turn = await setUp(call, ctx, log);
  const { reply, model } = llmProvider() === "openrouter" ? await viaOpenRouter(history, turn) : await viaAnthropic(history, ctx, log, turn);
  return { reply, tool_calls: log, pending_boost: ctx.pending.at(-1) ?? null, model, views: viewsFor(log) };
}

async function setUp(call: AskCall | undefined, ctx: ToolContext, log: ToolCallLog[]): Promise<Turn> {
  const run = (def: ToolDef, input: unknown) => execute(def, input, ctx, log);
  const def = call && CHAT_TOOLS.find((d) => d.name === call.name);
  if (!call || !def) return { tools: CHAT_TOOLS, system: INSTRUCTIONS, prefilled: null, run };
  const result = await execute(def, call.input, ctx, log);
  // The model may only add the follow-ups. The tool itself stays listed (APIs need a tool that appears in
  // the conversation to be defined), but calling it again just returns "already run".
  const tools = CHAT_TOOLS.filter((d) => d === def || FOLLOW_UPS[call.name].includes(d.name));
  return {
    tools,
    system:
      `${INSTRUCTIONS}\n\nThis question came from a button on the dashboard. The app already ran ${def.name} with the exact settings ` +
      "on screen, and its result is in the conversation. Answer from that result; don't ask the user for those settings.",
    prefilled: { name: def.name, input: call.input, result },
    run: (d, input) => (d === def ? Promise.resolve(ALREADY_RUN) : run(d, input)),
  };
}

async function viaOpenRouter(history: ChatTurn[], turn: Turn) {
  const tools: OrTool[] = turn.tools.map((def) => ({ type: "function", function: { name: def.name, description: def.description, parameters: inputSchema(def.input) } }));
  const p = turn.prefilled;
  const out = await openRouterToolLoop({
    system: turn.system,
    messages: [
      ...history.map((t) => ({ role: t.role, content: t.content })),
      ...(p
        ? [
            { role: "assistant" as const, content: null, tool_calls: [{ id: PREFILL_ID, type: "function" as const, function: { name: p.name, arguments: JSON.stringify(p.input) } }] },
            { role: "tool" as const, tool_call_id: PREFILL_ID, content: p.result },
          ]
        : []),
    ],
    tools,
    run: async (name, input) => {
      const def = turn.tools.find((d) => d.name === name);
      return def ? turn.run(def, input) : JSON.stringify({ error: "unknown_tool", message: `No tool named ${name} for this question.` });
    },
  });
  return { reply: out.refused ? REFUSAL : out.text || EMPTY, model: out.model };
}

async function viaAnthropic(history: ChatTurn[], ctx: ToolContext, log: ToolCallLog[], turn: Turn) {
  let client: Anthropic;
  try {
    client = makeClient();
  } catch {
    throw new ApiError(503, "llm_not_configured", "Set OPENROUTER_API_KEY or ANTHROPIC_API_KEY to use the assistant.");
  }
  let final;
  try {
    final = await client.beta.messages.toolRunner({
      model: ANTHROPIC_MODEL,
      max_tokens: 8000,
      max_iterations: 8,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      system: turn.system,
      tools: buildTools(ctx, log, turn.tools, turn.run),
      messages: [
        ...history.map((t) => ({ role: t.role, content: t.content })),
        ...(turn.prefilled
          ? [
              { role: "assistant" as const, content: [{ type: "tool_use" as const, id: PREFILL_ID, name: turn.prefilled.name, input: turn.prefilled.input as Record<string, unknown> }] },
              { role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: PREFILL_ID, content: turn.prefilled.result }] },
            ]
          : []),
      ],
    });
  } catch (e) {
    // No credentials surfaces as a plain Error when the first request is built.
    if (e instanceof Error && /authentication method/i.test(e.message)) {
      throw new ApiError(503, "llm_not_configured", "The assistant needs a model key: set OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) in .env and restart the API.");
    }
    if (e instanceof Anthropic.AuthenticationError) throw new ApiError(503, "llm_not_configured", "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.");
    if (e instanceof Anthropic.APIError) throw new ApiError(502, "llm_unavailable", `The assistant couldn't reach Claude (${e.status ?? "network"}). Try again.`);
    throw e;
  }
  const text = final.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
  return { reply: final.stop_reason === "refusal" ? REFUSAL : text || EMPTY, model: final.model };
}
