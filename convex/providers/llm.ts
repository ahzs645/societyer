// LLM adapter: produces structured meeting minutes from a transcript.
//
// The prompt, the rule-based fallback and reply parsing live in
// shared/ai/minutesDraft.ts so the on-device client drafts the same way. This
// file only chooses an endpoint and speaks HTTP.
//
// Endpoint order: the workspace's saved AI provider (AI setup), then the
// deployment environment (ANTHROPIC_API_KEY / OPENAI_API_KEY), then the
// rule-based draft. A workspace-supplied base URL goes through the outbound
// URL policy (public HTTPS only) and provider error bodies are never surfaced.
import { api, internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import {
  buildMinutesDraftMessages,
  heuristicMinutesDraft,
  MINUTES_DRAFT_JSON_SCHEMA,
  parseJsonObject,
  normalizeDraft,
  type ChatMessage,
  type MinuteDraft,
  type MinutesDraftInput,
} from "../../shared/ai/minutesDraft";
import {
  chatCompletionBody,
  chatCompletionContent,
  chatCompletionToolCalls,
  isResponseFormatRejection,
  isToolsRejection,
  type ChatWireMessage,
  type JsonMode,
  type JsonSchemaFormat,
} from "../../shared/ai/openAiCompatible";
import { aiProviderErrorMessage, aiProviderStatusMessage } from "../../shared/ai/providerErrors";
import { normalizeAiBaseUrl } from "../../shared/ai/endpointPolicy";
import { isHostedAiUrlAllowed } from "../lib/aiEndpointPolicy";
import { fetchConvexOutbound } from "../lib/outboundUrlPolicy";
import { providers } from "./env";
import type { SkillStep } from "../../shared/ai/meetingNotesSkill";

export type { MinuteDraft } from "../../shared/ai/minutesDraft";

const OPENAI_BASE_URL = "https://api.openai.com/v1";
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const MODEL_TIMEOUT_MS = 120_000;

/** A chat-completions endpoint the server may call for a minutes draft. */
export type MinutesModelEndpoint =
  | {
      kind: "openai-compatible";
      /** Full `/chat/completions` URL. */
      url: string;
      apiKey: string;
      model: string;
      source: "workspace" | "environment";
      jsonModes: readonly JsonMode[];
    }
  | { kind: "anthropic"; url: string; apiKey: string; model: string; source: "environment" };

function env(name: string): string | undefined {
  try {
    return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];
  } catch {
    return undefined;
  }
}

function environmentEndpoint(): MinutesModelEndpoint | null {
  const provider = providers.llm();
  if (provider.id === "anthropic") {
    return {
      kind: "anthropic",
      url: env("ANTHROPIC_API_BASE_URL") ?? "https://api.anthropic.com/v1/messages",
      apiKey: env("ANTHROPIC_API_KEY") ?? "",
      model: env("ANTHROPIC_MINUTES_MODEL") ?? env("ANTHROPIC_MODEL") ?? "claude-3-5-sonnet-latest",
      source: "environment",
    };
  }
  if (provider.id === "openai") {
    return {
      kind: "openai-compatible",
      url: env("OPENAI_API_BASE_URL") ?? `${OPENAI_BASE_URL}/chat/completions`,
      apiKey: env("OPENAI_API_KEY") ?? "",
      model: env("OPENAI_MINUTES_MODEL") ?? env("OPENAI_MODEL") ?? "gpt-4o-mini",
      source: "environment",
      jsonModes: ["json_object", "none"],
    };
  }
  return null;
}

type SavedProvider = { provider?: unknown; baseUrl?: unknown; modelId?: unknown; status?: unknown; scope?: unknown; secretVaultItemId?: unknown };

/**
 * The workspace's saved provider, if it is active and has a key. Personal
 * settings are not used: minutes are workspace records.
 */
export async function resolveWorkspaceAiEndpoint(ctx: Pick<ActionCtx, "runQuery">, societyId: string): Promise<MinutesModelEndpoint | null> {
  let effective: SavedProvider | null = null;
  try {
    const settings: { effective?: SavedProvider | null } | null = await ctx.runQuery(api.aiSettings.getEffective, { societyId });
    effective = settings?.effective ?? null;
  } catch {
    return null;
  }
  if (!effective || effective.status !== "active" || effective.scope !== "workspace" || typeof effective.secretVaultItemId !== "string") return null;
  let apiKey = "";
  try {
    const secret: { value?: unknown } | null = await ctx.runQuery(internal.secrets._revealForServer, { id: effective.secretVaultItemId, societyId });
    apiKey = typeof secret?.value === "string" ? secret.value : "";
  } catch {
    return null;
  }
  if (!apiKey) return null;
  const provider = effective.provider === "openrouter" || effective.provider === "openai-compatible" ? effective.provider : "openai";
  const savedBase = typeof effective.baseUrl === "string" && effective.baseUrl.trim() ? effective.baseUrl : "";
  const baseUrl = normalizeAiBaseUrl(savedBase || (provider === "openrouter" ? OPENROUTER_BASE_URL : OPENAI_BASE_URL));
  const url = `${baseUrl}/chat/completions`;
  if (!isHostedAiUrlAllowed(url, "minutes_draft")) {
    console.warn("[minutes-llm] workspace AI provider address rejected by the outbound URL policy");
    return null;
  }
  const model = typeof effective.modelId === "string" && effective.modelId.trim()
    ? effective.modelId.trim()
    : provider === "openrouter" ? "openai/gpt-4.1-mini" : "gpt-4.1-mini";
  return {
    kind: "openai-compatible",
    url,
    apiKey,
    model,
    source: "workspace",
    jsonModes: provider === "openai-compatible" ? ["json_schema", "json_object", "none"] : ["json_object", "none"],
  };
}

/** Saved workspace provider first, then the deployment environment. */
export async function resolveMinutesEndpoint(ctx: Pick<ActionCtx, "runQuery">, societyId: string): Promise<MinutesModelEndpoint | null> {
  return (await resolveWorkspaceAiEndpoint(ctx, societyId)) ?? environmentEndpoint();
}

class ProviderStatusError extends Error {
  constructor(readonly status: number) {
    super(aiProviderStatusMessage(status));
  }
}

async function postJson(endpoint: MinutesModelEndpoint, headers: Record<string, string>, body: unknown) {
  const init = { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) };
  if (endpoint.source === "workspace") {
    // Workspace-supplied address: policy-checked on every redirect hop.
    const response = await fetchConvexOutbound(endpoint.url, init, {
      source: "tenant",
      operation: "minutes_draft",
      timeoutMs: MODEL_TIMEOUT_MS,
      maxResponseBytes: 4_000_000,
      maxRedirects: 0,
    });
    return { ok: response.ok, status: response.status, text: response.text };
  }
  const response = await fetch(endpoint.url, init);
  return { ok: response.ok, status: response.status, text: await response.text().catch(() => "") };
}

/** One structured-JSON request: the minutes draft, the notes draft, … */
export type StructuredJsonRequest = {
  messages: ChatMessage[];
  jsonSchema: JsonSchemaFormat;
  maxTokens: number;
  /** What the reply is, for errors ("minutes draft"). */
  label: string;
};

async function openAiCompatibleJson(endpoint: Extract<MinutesModelEndpoint, { kind: "openai-compatible" }>, request: StructuredJsonRequest): Promise<string> {
  let lastStatus = 0;
  for (const jsonMode of endpoint.jsonModes) {
    const response = await postJson(endpoint, { authorization: `Bearer ${endpoint.apiKey}` }, chatCompletionBody({
      model: endpoint.model,
      messages: request.messages,
      jsonMode,
      jsonSchema: request.jsonSchema,
    }));
    if (response.ok) {
      let payload: unknown;
      try {
        payload = JSON.parse(response.text);
      } catch {
        throw new Error("The AI provider returned an unreadable reply.");
      }
      const content = chatCompletionContent(payload);
      if (!content?.trim()) throw new Error(`The AI provider returned an empty ${request.label}.`);
      return content;
    }
    lastStatus = response.status;
    if (!isResponseFormatRejection(response.status, response.text)) break;
  }
  throw new ProviderStatusError(lastStatus);
}

async function anthropicJson(endpoint: Extract<MinutesModelEndpoint, { kind: "anthropic" }>, request: StructuredJsonRequest): Promise<string> {
  const system = request.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const response = await postJson(endpoint, { "x-api-key": endpoint.apiKey, "anthropic-version": "2023-06-01" }, {
    model: endpoint.model,
    max_tokens: request.maxTokens,
    temperature: 0.2,
    system,
    messages: request.messages.filter((message) => message.role !== "system"),
  });
  if (!response.ok) throw new ProviderStatusError(response.status);
  let payload: unknown;
  try {
    payload = JSON.parse(response.text);
  } catch {
    throw new Error("The AI provider returned an unreadable reply.");
  }
  const blocks = payload && typeof payload === "object" ? (payload as { content?: unknown }).content : undefined;
  const content = Array.isArray(blocks)
    ? blocks
        .map((block) => (block && typeof block === "object" && (block as { type?: unknown }).type === "text" ? String((block as { text?: unknown }).text ?? "") : ""))
        .join("\n")
        .trim()
    : "";
  if (!content) throw new Error(`The AI provider returned an empty ${request.label}.`);
  return content;
}

/** Sends one structured request to the endpoint and returns the reply text. Throws on any provider failure. */
export async function completeStructuredJson(endpoint: MinutesModelEndpoint, request: StructuredJsonRequest): Promise<string> {
  return endpoint.kind === "anthropic" ? anthropicJson(endpoint, request) : openAiCompatibleJson(endpoint, request);
}

/** Thrown when an endpoint refuses `tools`; the caller falls back to JSON-mode calls. */
export class ToolsUnsupportedError extends Error {}

/**
 * One tool-calling turn against the endpoint (OpenAI-compatible or Anthropic),
 * as a SkillStep for shared/ai/meetingNotesSkill.ts runMeetingNotesSkillLoop.
 */
export function toolStep(endpoint: MinutesModelEndpoint, maxTokens = 2500): SkillStep {
  return async (messages, tools) => {
    if (endpoint.kind === "anthropic") {
      const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
      const response = await postJson(endpoint, { "x-api-key": endpoint.apiKey, "anthropic-version": "2023-06-01" }, {
        model: endpoint.model,
        max_tokens: maxTokens,
        temperature: 0.2,
        system,
        tools: tools.map((tool) => ({ name: tool.function.name, description: tool.function.description, input_schema: tool.function.parameters })),
        messages: anthropicMessages(messages),
      });
      if (!response.ok) {
        if (isToolsRejection(response.status, response.text)) throw new ToolsUnsupportedError("tools refused");
        throw new ProviderStatusError(response.status);
      }
      const blocks = (JSON.parse(response.text) as { content?: unknown }).content;
      const list = Array.isArray(blocks) ? (blocks as Array<Record<string, unknown>>) : [];
      return {
        text: list.filter((block) => block.type === "text").map((block) => String(block.text ?? "")).join("\n"),
        toolCalls: list.filter((block) => block.type === "tool_use").map((block) => ({ id: String(block.id ?? ""), name: String(block.name ?? ""), arguments: block.input ?? {} })),
      };
    }
    const response = await postJson(endpoint, { authorization: `Bearer ${endpoint.apiKey}` }, chatCompletionBody({ model: endpoint.model, messages, tools, maxTokens }));
    if (!response.ok) {
      if (isToolsRejection(response.status, response.text)) throw new ToolsUnsupportedError("tools refused");
      throw new ProviderStatusError(response.status);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(response.text);
    } catch {
      throw new Error("The AI provider returned an unreadable reply.");
    }
    return { text: chatCompletionContent(payload) ?? "", toolCalls: chatCompletionToolCalls(payload) };
  };
}

/** OpenAI-shaped turns as Anthropic messages: tool calls become tool_use blocks, results tool_result blocks. */
function anthropicMessages(messages: readonly ChatWireMessage[]) {
  const out: Array<{ role: "user" | "assistant"; content: unknown }> = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "tool") {
      const block = { type: "tool_result", tool_use_id: message.tool_call_id, content: message.content };
      const last = out[out.length - 1];
      if (last?.role === "user" && Array.isArray(last.content)) (last.content as unknown[]).push(block);
      else out.push({ role: "user", content: [block] });
      continue;
    }
    if (message.role === "assistant" && "tool_calls" in message) {
      const content: unknown[] = [];
      if (message.content) content.push({ type: "text", text: message.content });
      for (const call of message.tool_calls) {
        let input: unknown = {};
        try { input = JSON.parse(call.function.arguments || "{}"); } catch { input = {}; }
        content.push({ type: "tool_use", id: call.id, name: call.function.name, input });
      }
      out.push({ role: "assistant", content });
      continue;
    }
    out.push({ role: message.role === "assistant" ? "assistant" : "user", content: message.content });
  }
  return out;
}

function minutesDraftRequest(input: MinutesDraftInput): StructuredJsonRequest {
  return { messages: buildMinutesDraftMessages(input), jsonSchema: MINUTES_DRAFT_JSON_SCHEMA as unknown as JsonSchemaFormat, maxTokens: 1800, label: "minutes draft" };
}

/** A short name for the endpoint, stored with a draft ("Workspace AI (gpt-4.1-mini)"). */
export function endpointLabel(endpoint: MinutesModelEndpoint): string {
  return `${endpoint.source === "workspace" ? "Workspace AI" : "Server AI"} (${endpoint.model})`;
}

/**
 * Drafts minutes for a transcript. Pass the endpoint from
 * `resolveMinutesEndpoint`; without one (or on any provider failure) the
 * rule-based draft is returned so drafting never hard-fails.
 */
export async function summarizeMinutes(
  args: MinutesDraftInput,
  endpoint: MinutesModelEndpoint | null = environmentEndpoint(),
): Promise<MinuteDraft> {
  const fallback = heuristicMinutesDraft(args);
  if (!endpoint) return fallback;
  try {
    const text = await completeStructuredJson(endpoint, minutesDraftRequest(args));
    const raw = parseJsonObject(text);
    if (raw === undefined) throw new Error("The AI provider's minutes draft was not JSON.");
    return normalizeDraft(raw, fallback);
  } catch (error) {
    console.error("[minutes-llm] falling back to the rule-based draft:", aiProviderErrorMessage(error), endpoint.source);
    return fallback;
  }
}
