import { findAgentTool } from "../agentTools";
import { FULL_SCOPES, FULL_TOOLS } from "./connectorPolicy";
import { BOARD_PROFILE_TOOL, isFullResource } from "./board";
import { describeTool, profileDescriptor } from "./server";

/** OpenAPI 3.1 can carry the same JSON Schemas that MCP uses. No action can
 * select a workspace or call a Convex function by name. This metadata contains
 * no customer-specific data. Clients discover actual availability via MCP. */
export function fullOpenApi(resource: string) {
  if (!isFullResource(resource)) throw new Error("A Societyer Full resource is required.");
  const issuer = new URL(resource).origin;
  const paths = Object.fromEntries(FULL_TOOLS.map(name => {
    const tool = findAgentTool(name);
    if (!tool && name !== BOARD_PROFILE_TOOL) throw new Error("Unknown Full action " + name);
    const descriptor = tool ? describeTool(tool, true, true) : profileDescriptor;
    const draft = tool && tool.kind !== "read";
    const operation = {
      operationId: name,
      summary: descriptor.title,
      description: descriptor.description,
      tags: [draft ? "Approval requests" : "Read"],
      "x-openai-isConsequential": !!draft,
      security: [{ societyer: tool?.requires ?? [] }],
      requestBody: { required: true, content: { "application/json": { schema: descriptor.inputSchema } } },
      responses: {
        [draft ? "202" : "200"]: {
          description: draft ? "Pending human approval in Societyer" : "Authorized result",
          content: { "application/json": { schema: descriptor.outputSchema } },
        },
        "400": { description: "Invalid arguments or unavailable result" },
        "401": { description: "Sign in for this exact Full resource" },
        "403": { description: "Tool, role, module or connection unavailable" },
        "413": { description: "Request too large" },
        "429": { description: "Request limit reached. Respect Retry-After." },
      },
    };
    return ["/actions/" + name, { post: operation }];
  }));
  return {
    openapi: "3.1.0",
    info: {
      title: "Societyer Full", version: "1.0.0",
      description: "OAuth authorization code with PKCE S256. Use the exact resource URL. Writes create proposals. Only an authorized person in Societyer can approve them. Never retry proposals automatically.",
    },
    servers: [{ url: resource }],
    components: { securitySchemes: { societyer: {
      type: "oauth2",
      flows: { authorizationCode: {
        authorizationUrl: issuer + "/oauth/authorize?resource=" + encodeURIComponent(resource),
        tokenUrl: issuer + "/oauth/token",
        scopes: Object.fromEntries(FULL_SCOPES.map(scope => [scope.permission, scope.label])),
      } },
    } } },
    paths,
  };
}
