/**
 * Agent-tool adapter #1: the browser. Calls go through the app's Convex client,
 * which is the hosted Convex client or the local portable runtime's client, so
 * the server-side (or local) function policy applies to every tool call.
 */
import type { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  AgentToolError,
  agentToolInputSchema,
  agentToolOutputSchemaFor,
  webMcpAnnotations,
  type AgentTool,
  type AgentToolAdapter,
  type AgentToolContext,
  type ToolArgs,
} from "../../../shared/agentTools";

type FunctionClient = Pick<ConvexReactClient, "query" | "mutation">;

export function createBrowserAgentAdapter(client: FunctionClient, context: AgentToolContext, signal?: AbortSignal): AgentToolAdapter {
  const assertActive = () => {
    if (signal?.aborted) throw new AgentToolError("not_ready", "The tool call was cancelled.");
  };
  return {
    context,
    query: async <T>(name: string, args: ToolArgs) => {
      assertActive();
      const result = await client.query(makeFunctionReference<"query", ToolArgs, T>(name), args);
      assertActive();
      return result;
    },
    mutation: <T>(name: string, args: ToolArgs) => {
      assertActive();
      return client.mutation(makeFunctionReference<"mutation", ToolArgs, T>(name), args);
    },
  };
}

/** The registry tool as a WebMCP tool. The adapter is read at call time so it sees the current page. */
export function toWebMcpTool(tool: AgentTool, adapter: (signal?: AbortSignal) => AgentToolAdapter, lifecycle: AbortSignal): WebMcpTool {
  const outputSchema = agentToolOutputSchemaFor(tool, "browser");
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: agentToolInputSchema(tool),
    ...(outputSchema ? { outputSchema } : {}),
    // Writes run directly in this session, so they are marked consequential (decision A4).
    annotations: webMcpAnnotations(tool),
    execute: async (input, invocation) => {
      const signal = invocation?.signal ? AbortSignal.any([lifecycle, invocation.signal]) : lifecycle;
      const check = () => {
        if (signal.aborted) throw new AgentToolError("not_ready", "The tool call was cancelled.");
      };
      check();
      const current = adapter(signal);
      const result = await tool.run(input, current, { signal });
      check();
      return result;
    },
  };
}

/** Chrome uses the document; the navigator fallback supports older browsers and polyfills. */
export function webMcpContext(): WebMcpModelContext | undefined {
  return [document.modelContext, navigator.modelContext].find((candidate) => typeof candidate?.registerTool === "function");
}
