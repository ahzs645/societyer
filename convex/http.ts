import { composeAiMessage } from "../shared/aiAttachments";
import { aiProviderErrorMessage } from "../shared/ai/providerErrors";
import { HOSTED_AI_ADDRESS_REJECTED, hostedAiFetch, isHostedAiUrlAllowed } from "./lib/aiEndpointPolicy";
import { authorizedQuery } from "./lib/authorizedServer";
import { httpRouter } from "convex/server";
import { httpAction, query } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { v } from "convex/values";
import { createOpenAI } from "@ai-sdk/openai";
import { generateText, streamText } from "ai";
import { buildICalendar } from "../shared/icalendar";
import { assertApiPlatformServiceToken, serviceTokenValidator } from "./lib/serviceAuth";
import { hasPermission } from "../shared/functions/permissions";
import { requireDocumentAccess } from "../shared/functions/documents";
import { isDeletionPending } from "../shared/workspaceDeletionLock";
import { hasVerifiedSecondFactor, requireSocietyMembership, WorkspaceDeletionPendingError, WorkspaceMfaRequiredError, WorkspaceSignInRequiredError, workspaceSignInPolicy } from "../shared/functions/access";
import { toPortableQueryCtx } from "./lib/portable";
import type { Doc, Id } from "./_generated/dataModel";
import { assertExternalIdentityActive, linkedIdentityKeys, matchesVerifiedIdentity, membershipsForIdentities } from "../shared/functions/identity";
import type { SignInRequirement } from "../shared/workspaceSignInPolicy";
import { primaryWorkspaceOrigin } from "../shared/workspaceDomains";
import { workspaceCreationAccessPortable } from "../shared/functions/society";
import { authenticatorEnrollmentEnabled, resolveSessionBroker } from "../shared/authConfiguration";
import { allowedAuthEmailDomains } from "../shared/authEmailPolicy";
import { authInstanceDetails } from "../shared/authInstance";
import { deploymentCapabilities as resolveDeploymentCapabilities } from "../shared/deploymentCapabilities";
import { authComponent, createAuth, hostedAuthEmailConfigured, hostedAuthSignUpEnabled } from "./hostedAuth";
import { registerSharePointRoutes } from "./sharePointHttp";
import { registerProcurementReviewRoutes } from "./procurementReviewHttp";
import { registerOnlinePaymentRoutes } from "./onlinePaymentsHttp";
import { registerMeetingSourceRoutes } from "./meetingSourceHttp";
import { registerMcpRoutes } from "./mcpHttp";
import { registerMcpOAuthRoutes } from "./mcpOAuthHttp";
import { developmentMailConfigured } from "../shared/developmentMailConfiguration";

import { registerMeetingTranscriptionRoutes } from "./meetingTranscriptionHttp";
import { registerProcurementPublisherRoutes } from "./procurementPublisherHttp";
import { registerGrantPublisherRoutes } from "./grantPublisherHttp";
import { registerWorkspaceMfaRoutes } from "./workspaceMfaHttp";
import { registerReceiptEmailRoutes } from "./receiptEmailHttp";

import { registerPaperlessPicker } from "./paperlessPickerHttp";

const http = httpRouter();
registerPaperlessPicker(http);
registerMeetingTranscriptionRoutes(http);
registerSharePointRoutes(http);
registerProcurementReviewRoutes(http);
// Invoice card payments: each workspace's own Stripe account signs with its own secret.
registerOnlinePaymentRoutes(http, verifyStripeSignature);
registerProcurementPublisherRoutes(http);
registerGrantPublisherRoutes(http);
registerMeetingSourceRoutes(http);
registerMcpRoutes(http);
registerMcpOAuthRoutes(http);
registerWorkspaceMfaRoutes(http);
registerReceiptEmailRoutes(http);
// Convex-hosted login (AUTH_MODE=convex) serves Better Auth from this
// deployment's /api/auth/*. Other brokers keep these routes absent; like
// auth.config.ts, changing AUTH_MODE takes effect on the next deploy.
if (resolveSessionBroker(process.env) === "convex") {
  authComponent.registerRoutes(http, createAuth, { cors: true });
}

/** Optional services this deployment runs, so the app hides features that need a missing one. */
export const deploymentCapabilities = authorizedQuery("http:deploymentCapabilities", query)({
  args: {},
  returns: v.object({ gatewayApi: v.boolean(), browserConnectors: v.boolean(), n8nWorkflows: v.boolean(), procurementReview: v.boolean() }),
  handler: async () => resolveDeploymentCapabilities(process.env),
});

/** Sign-in page options for the Convex-hosted broker. Deployment settings only, no records. */
export const authCapabilities = authorizedQuery("http:authCapabilities", query)({
  args: {},
  returns: v.object({
    mode: v.string(),
    emailDelivery: v.boolean(),
    allowedEmailDomains: v.array(v.string()),
    signUpEnabled: v.boolean(),
    authenticatorEnrollment: v.optional(v.boolean()),
    developmentMail: v.optional(v.boolean()),
    // SOCIETYER_AUTH_INSTANCE_NAME / SOCIETYER_AUTH_SUPPORT_EMAIL; omitted when unset.
    instanceName: v.optional(v.string()),
    supportEmail: v.optional(v.string()),
    microsoft: v.optional(v.object({ enabled: v.boolean(), required: v.boolean() })),
  }),
  handler: async () => ({
    mode: resolveSessionBroker(process.env),
    emailDelivery: hostedAuthEmailConfigured(),
    allowedEmailDomains: allowedAuthEmailDomains(process.env),
    signUpEnabled: hostedAuthSignUpEnabled(),
    ...(resolveSessionBroker(process.env) === "convex" && authenticatorEnrollmentEnabled(process.env) ? { authenticatorEnrollment: true } : {}),
    ...(developmentMailConfigured(process.env) ? { developmentMail: true } : {}),
    ...authInstanceDetails(process.env),
    ...(process.env.SOCIETYER_ENTRA_LOGIN === "1" ? { microsoft: { enabled: true, required: process.env.SOCIETYER_ENTRA_SSO_REQUIRED === "1" } } : {}),
  }),
});
const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export const workspaceCreationAccess = authorizedQuery("http:workspaceCreationAccess", query)({
  args: {}, returns: v.object({ allowed: v.boolean(), reason: v.string() }),
  handler: async ctx => workspaceCreationAccessPortable(await toPortableQueryCtx(ctx)),
});

/**
 * Bootstrap the authenticated workspace picker without trusting a society id
 * from browser storage. Memberships match the verified issuer and subject.
 */
export const currentPrincipalMemberships = authorizedQuery("http:currentPrincipalMemberships", query)({
  args: {},
  returns: v.any(),
  handler: async (ctx) => {
    const portableCtx = await toPortableQueryCtx(ctx);
    const principal = portableCtx.principal;
    const sessionMethods = { microsoft: principal.kind === "user" && Boolean(principal.sessionEvidence?.microsoft) };
    if (principal.kind !== "user" || !principal.subject) {
      return { status: "unauthenticated", memberships: [], lockedWorkspaces: [], workspaceMfaAvailable: true,
        secondFactorVerified: false, sessionMethods, linkedIdentityCount: 0 };
    }

    // Rows bound to this exact identity or to an identity proven to belong to
    // the same person. Any status counts toward a workspace's ambiguity.
    const keys = await linkedIdentityKeys(portableCtx);
    const rows = await membershipsForIdentities<Doc<"users">>(portableCtx.db, keys);
    const perSociety = new Map<string, number>();
    for (const row of rows) perSociety.set(String(row.societyId), (perSociety.get(String(row.societyId)) ?? 0) + 1);
    const ambiguous = [...perSociety.values()].some((count) => count > 1);
    const activeRows = rows.filter((row) => (!row.status || row.status === "Active") && perSociety.get(String(row.societyId)) === 1);

    const memberships: Array<{
      userId: Id<"users">;
      role: string;
      user: Doc<"users">;
      society: Doc<"societies"> & {
        logoUrl?: string;
        logoDarkUrl?: string;
        letterheadUrl?: string;
      };
      canonicalOrigin?: string;
      viaLinkedIdentity: boolean;
    }> = [];
    const lockedWorkspaces: Array<{ id: Id<"societies">; name: string; reason: "mfa" | SignInRequirement;
      canonicalOrigin?: string; logoUrl?: string; supportEmail?: string; allowedEmailDomains?: readonly string[] }> = [];
    let deletedWorkspaceCount = 0;
    for (const user of activeRows) {
      const viaLinkedIdentity = !matchesVerifiedIdentity(user, principal);
      // Membership/lifecycle checks also apply to the picker and direct HTTP endpoints.
      let reason: "mfa" | SignInRequirement | undefined;
      try {
        const resolved = await requireSocietyMembership(portableCtx, String(user.societyId));
        if (resolved._id !== user._id) continue;
      } catch (error) {
        if (error instanceof WorkspaceMfaRequiredError) reason = "mfa";
        else if (error instanceof WorkspaceSignInRequiredError) reason = error.requirement;
        // Scheduled for deletion: in no list; its Owners and Admins see it under "Deleted workspaces".
        else if (error instanceof WorkspaceDeletionPendingError) { deletedWorkspaceCount += 1; continue; }
        // A broken binding on a linked identity hides that workspace; it must
        // not lock this session out of its own memberships.
        else if (viaLinkedIdentity) continue;
        else throw error;
      }
      const society = await ctx.db.get(user.societyId);
      if (!society) continue;
      const canonicalOrigin = await primaryWorkspaceOrigin(portableCtx.db, society._id);
      if (reason) {
        const logoUrl = society.logoStorageId ? await ctx.storage.getUrl(society.logoStorageId) : null;
        const policy = await workspaceSignInPolicy(portableCtx, society._id);
        const supportEmail = policy?.supportEmail;
        // A member who is locked out by email may see which domains the workspace accepts.
        const allowedEmailDomains = reason === "email-domain" ? policy?.allowedEmailDomains : undefined;
        lockedWorkspaces.push({ id: society._id, name: society.name, reason,
          ...(canonicalOrigin ? { canonicalOrigin } : {}), ...(logoUrl ? { logoUrl } : {}), ...(supportEmail ? { supportEmail } : {}),
          ...(allowedEmailDomains?.length ? { allowedEmailDomains } : {}) });
        continue;
      }
      const [logoUrl, logoDarkUrl, letterheadUrl] = await Promise.all([
        society.logoStorageId ? ctx.storage.getUrl(society.logoStorageId) : null,
        society.logoDarkStorageId ? ctx.storage.getUrl(society.logoDarkStorageId) : null,
        society.letterheadStorageId ? ctx.storage.getUrl(society.letterheadStorageId) : null,
      ]);
      memberships.push({
        userId: user._id,
        role: user.role,
        user,
        society: {
          ...society,
          logoUrl: logoUrl ?? undefined,
          logoDarkUrl: logoDarkUrl ?? undefined,
          letterheadUrl: letterheadUrl ?? undefined,
        },
        ...(canonicalOrigin ? { canonicalOrigin } : {}),
        viaLinkedIdentity,
      });
    }
    const status = memberships.length > 0 ? "bound"
      : lockedWorkspaces.length > 0 ? (lockedWorkspaces.every((lock) => lock.reason === "mfa") ? "mfa-required" : "sign-in-required")
      : ambiguous ? "ambiguous-binding"
      : rows.some((row) => row.status === "Disabled") ? "membership-disabled"
      : "needs-invitation";
    return {
      status,
      authSubject: principal.subject,
      authIssuer: principal.issuer,
      authProvider: principal.authProvider,
      memberships,
      workspaceMfaAvailable: true,
      lockedWorkspaces,
      secondFactorVerified: await hasVerifiedSecondFactor(portableCtx),
      sessionMethods,
      // Other identities this session can currently reach memberships through.
      linkedIdentityCount: Math.max(0, keys.length - 1),
      // Memberships in workspaces scheduled for deletion (not "revoked": an Owner may restore them).
      deletedWorkspaceCount,
    };
  },
});

/** Resolve an API token's server-derived creator to a JWT subject for Convex. */
export const gatewayApiPrincipal = authorizedQuery("http:gatewayApiPrincipal", query)({
  args: {
    societyId: v.id("societies"),
    userId: v.id("users"),
    serviceToken: serviceTokenValidator,
  },
  returns: v.union(
    v.null(),
    v.object({ authSubject: v.string(), authIssuer: v.optional(v.string()), authProvider: v.optional(v.string()) }),
  ),
  handler: async (ctx, { societyId, userId, serviceToken }) => {
    await assertApiPlatformServiceToken(serviceToken);
    const user = await ctx.db.get(userId);
    if (
      !user ||
      user.societyId !== societyId ||
      user.status !== "Active" ||
      !user.authSubject
    ) {
      return null;
    }
    if (!user.authIssuer) return null;
    if (isDeletionPending(await ctx.db.get(societyId))) return null;
    try { await assertExternalIdentityActive((await toPortableQueryCtx(ctx)).db, user); } catch { return null; }
    return { authSubject: user.authSubject, authIssuer: user.authIssuer, authProvider: user.authProvider };
  },
});

export const gatewayWorkflowBinding = authorizedQuery("http:gatewayWorkflowBinding", query)({
  args: {
    workflowId: v.id("workflows"),
    runId: v.id("workflowRuns"),
    serviceToken: serviceTokenValidator,
  },
  returns: v.union(
    v.null(),
    v.object({ societyId: v.id("societies"), authSubject: v.string(), authIssuer: v.optional(v.string()), authProvider: v.optional(v.string()) }),
  ),
  handler: async (ctx, { workflowId, runId, serviceToken }) => {
    await assertApiPlatformServiceToken(serviceToken);
    const [workflow, run] = await Promise.all([
      ctx.db.get(workflowId),
      ctx.db.get(runId),
    ]);
    if (
      !workflow ||
      !run ||
      run.workflowId !== workflowId ||
      run.societyId !== workflow.societyId
    ) {
      return null;
    }
    const principalUserId = run.triggeredByUserId ?? workflow.createdByUserId;
    if (!principalUserId) return null;
    const user = await ctx.db.get(principalUserId);
    if (
      !user ||
      user.societyId !== run.societyId ||
      !hasPermission(user.role, "tasks:write") ||
      user.status !== "Active" ||
      !user.authSubject
    ) {
      return null;
    }
    if (!user.authIssuer) return null;
    if (isDeletionPending(await ctx.db.get(run.societyId))) return null;
    try { await assertExternalIdentityActive((await toPortableQueryCtx(ctx)).db, user); } catch { return null; }
    return { societyId: run.societyId, authSubject: user.authSubject, authIssuer: user.authIssuer, authProvider: user.authProvider };
  },
});

export const gatewayGeneratedDocumentAccess = authorizedQuery("http:gatewayGeneratedDocumentAccess", query)({
  args: {
    societyId: v.id("societies"),
    storageKey: v.string(),
    serviceToken: serviceTokenValidator,
  },
  returns: v.boolean(),
  handler: async (ctx, { societyId, storageKey, serviceToken }) => {
    await assertApiPlatformServiceToken(serviceToken);
    const versions = await ctx.db
      .query("documentVersions")
      .withIndex("by_storage_key", (q) => q.eq("storageKey", storageKey))
      .collect();
    // Local generated files share one server directory. Historical duplicate
    // claims across tenants cannot establish authority over those bytes.
    const localVersions = versions.filter(version => version.storageProvider === "local");
    if (localVersions.some(version => version.societyId !== societyId)) return false;
    const portable = await toPortableQueryCtx(ctx);
    for (const version of localVersions) {
      try {
        const document = await requireDocumentAccess(portable, String(version.documentId));
        if (document.societyId === String(societyId)) return true;
      } catch { /* Deny without disclosing a hidden document's existence. */ }
    }
    return false;
  },
});

http.route({
  path: "/ai-chat/stream",
  method: "OPTIONS",
  handler: httpAction(async () =>
    new Response(null, {
      status: 204,
      headers: corsHeaders(),
    }),
  ),
});

http.route({
  path: "/ai-chat/stream",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.json().catch(() => ({}));
    const societyId = body.societyId;
    let content: string;
    try { content = composeAiMessage(body.content, body.attachments); }
    catch (error) { return new Response(error instanceof Error ? error.message : "Invalid message", { status: 400, headers: corsHeaders() }); }
    if (!societyId) return new Response("Missing societyId", { status: 400, headers: corsHeaders() });
    const membershipLookup = await ctx.runQuery(api.http.currentPrincipalMemberships, {});
    const membership = membershipLookup?.memberships?.find(
      (candidate: { society?: { _id?: string } }) => candidate.society?._id === societyId,
    );
    if (!membership?.userId || !hasPermission(membership.user?.role, "tasks:write")) {
      return new Response("AI chat write permission required", { status: 403, headers: corsHeaders() });
    }
    const principalUserId = membership.userId;
    let lockedModelId: string | undefined;
    if (body.threadId) {
      const existingThread = await ctx.runQuery((api as any).aiChat.getThread, { threadId: body.threadId });
      if (!existingThread || existingThread.societyId !== societyId) return new Response("Chat thread does not belong to this workspace", { status: 403, headers: corsHeaders() });
      lockedModelId = existingThread?.modelId ?? undefined;
    }
    const runtimeConfig = await resolveAiRuntimeConfig(
      ctx,
      societyId,
      lockedModelId ?? body.modelId,
    );
    const modelId = runtimeConfig.modelId;
    const threadId =
      body.threadId ??
      (await ctx.runMutation((api as any).aiChat.createThread, {
        societyId,
        title: content,
        modelId,
        browsingContext: body.browsingContext,
      }));

    await ctx.runMutation((internal as any).aiChat._appendMessage, {
      societyId,
      threadId,
      role: "user",
      content,
      createdByUserId: principalUserId,
    });
    const [context, history] = await Promise.all([
      ctx.runQuery((api as any).aiAgents.getChatContext, {
        societyId,
        browsingContext: body.browsingContext,
      }),
      ctx.runQuery((api as any).aiChat.messagesForThread, { threadId }),
    ]);

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let text = "";
        try {
          if (!runtimeConfig.model) throw new Error(runtimeConfig.addressBlocked ? HOSTED_AI_ADDRESS_REJECTED : "No AI provider key is configured.");
          controller.enqueue(encoder.encode(sse({ threadId, modelId }, "ready")));
          const result = streamText({
            model: runtimeConfig.model,
            system: context.systemPrompt,
            messages: history
              .filter((message: any) => message.role === "user" || message.role === "assistant")
              .slice(-16)
              .map((message: any) => ({ role: message.role, content: message.content })),
          } as any);
          for await (const chunk of result.textStream) {
            // A membership/role change must stop protected output while a provider
            // is still generating, not only when the final message is persisted.
            await ctx.runQuery((api as any).aiChat.getThread, { threadId });
            text += chunk;
            controller.enqueue(encoder.encode(sse({ text: chunk }, "token")));
          }
          if (!text.trim()) {
            const retry = await generateText({
              model: runtimeConfig.model,
              system: context.systemPrompt,
              messages: history
                .filter((message: any) => message.role === "user" || message.role === "assistant")
                .slice(-16)
                .map((message: any) => ({ role: message.role, content: message.content })),
            } as any);
            text = retry.text ?? "";
            if (text) {
              await ctx.runQuery((api as any).aiChat.getThread, { threadId });
              controller.enqueue(encoder.encode(sse({ text }, "token")));
            }
          }
          if (!text.trim()) throw new Error("The model returned an empty response.");
          const messageId = await ctx.runMutation((internal as any).aiChat._appendMessage, {
            societyId,
            threadId,
            role: "assistant",
            content: text,
            status: "complete",
            modelId,
            parts: { provider: "vercel_ai_sdk_sse" },
            createdByUserId: principalUserId,
          });
          controller.enqueue(encoder.encode(sse({ threadId, messageId }, "done")));
        } catch (error: any) {
          // Provider messages can echo request details; only a generic reason is kept.
          const reason = !runtimeConfig.model ? String(error?.message ?? "No AI provider key is configured.") : aiProviderErrorMessage(error);
          const fallback = `Live streaming is not available: ${reason}`;
          try {
            await ctx.runMutation((internal as any).aiChat._appendMessage, {
              societyId,
              threadId,
              role: "assistant",
              content: fallback,
              status: "error",
              modelId,
              parts: { provider: "sse_fallback" },
              createdByUserId: principalUserId,
            });
          } catch { /* Revoked authority cannot write an error record either. */ }
          controller.enqueue(encoder.encode(sse({ error: fallback, threadId }, "error")));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        ...corsHeaders(),
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  }),
});

function env(name: string) {
  return (globalThis as any)?.process?.env?.[name] as string | undefined;
}

async function resolveAiRuntimeConfig(ctx: any, societyId: any, requestedModelId?: string) {
  const settings = await ctx.runQuery((api as any).aiSettings.getEffective, {
    societyId,
  }).catch(() => null);
  const effective = settings?.effective;
  const secret = effective?.secretVaultItemId
    ? await ctx.runQuery((internal as any).secrets._revealForServer, { id: effective.secretVaultItemId, societyId }).catch(() => null)
    : null;
  const provider = effective?.provider ?? (env("OPENROUTER_API_KEY") ? "openrouter" : "openai");
  // The deployment's own key is never sent to a workspace-chosen address.
  const environmentKey = effective?.baseUrl ? undefined : (provider === "openrouter" ? env("OPENROUTER_API_KEY") : env("OPENAI_API_KEY")) ?? env("OPENAI_API_KEY");
  const apiKey = secret?.value ?? environmentKey;
  const modelId = requestedModelId ?? effective?.modelId ?? env("SOCIETYER_AI_MODEL") ?? (provider === "openrouter" ? "openai/gpt-4.1-mini" : "gpt-4.1-mini");
  const baseURL = effective?.baseUrl || (provider === "openrouter" ? OPENROUTER_BASE_URL : undefined);
  // A workspace-saved address is fetched by this server: public HTTPS only,
  // checked again on every request, no redirects (see lib/aiEndpointPolicy).
  const savedAddress = Boolean(effective?.baseUrl);
  const addressBlocked = savedAddress && !isHostedAiUrlAllowed(String(baseURL), "ai_chat_stream");
  const openai = apiKey && !addressBlocked
    ? createOpenAI({ apiKey, ...(baseURL ? { baseURL } : {}), ...(savedAddress ? { fetch: hostedAiFetch("ai_chat_stream") } : {}) })
    : null;
  const model = openai
    ? provider === "openrouter" || provider === "openai-compatible"
      ? openai.chat(modelId)
      : openai(modelId)
    : null;
  return {
    modelId,
    model,
    addressBlocked,
  };
}

function sse(data: unknown, event?: string) {
  return `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`;
}

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
  };
}

function normalizePhone(value?: string | null) {
  return String(value ?? "").replace(/[^\d+]/g, "");
}

function toHex(buffer: ArrayBuffer) {
  return [...new Uint8Array(buffer)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(value: string) {
  return toHex(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
}

async function constantTimeStringEqual(left: string, right: string) {
  if (!left || !right) return false;
  const [leftHash, rightHash] = await Promise.all([
    sha256Hex(left),
    sha256Hex(right),
  ]);
  let diff = 0;
  for (let i = 0; i < leftHash.length; i += 1) {
    diff |= leftHash.charCodeAt(i) ^ rightHash.charCodeAt(i);
  }
  return left.length === right.length && diff === 0;
}

function timestampWithinTolerance(timestampSeconds: string) {
  const timestampMs = Number(timestampSeconds) * 1000;
  if (!Number.isFinite(timestampMs)) return false;
  return Math.abs(Date.now() - timestampMs) <= WEBHOOK_TOLERANCE_MS;
}

async function signStripePayload(secret: string, payload: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return toHex(signature);
}

async function verifyStripeSignature(body: string, signatureHeader: string | null, secret = env("STRIPE_WEBHOOK_SECRET")) {
  if (!secret || !signatureHeader) return false;

  const parts = signatureHeader
    .split(",")
    .map((part) => part.split("="))
    .reduce<Record<string, string[]>>((acc, [key, value]) => {
      if (!key || !value) return acc;
      acc[key] ??= [];
      acc[key].push(value);
      return acc;
    }, {});

  const timestamp = parts.t?.[0];
  const signatures = parts.v1 ?? [];
  if (!timestamp || signatures.length === 0) return false;
  if (!timestampWithinTolerance(timestamp)) return false;

  const expected = await signStripePayload(secret, `${timestamp}.${body}`);

  for (const signature of signatures) {
    if (await constantTimeStringEqual(signature, expected)) return true;
  }
  return false;
}

async function signTwilioPayload(secret: string, payload: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return typeof globalThis.btoa === "function"
    ? globalThis.btoa(String.fromCharCode(...new Uint8Array(signature)))
    : Buffer.from(new Uint8Array(signature)).toString("base64");
}

function base64ToBytes(value: string) {
  const normalized = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(value.length + ((4 - (value.length % 4)) % 4), "=");
  const binary =
    typeof globalThis.atob === "function"
      ? globalThis.atob(normalized)
      : Buffer.from(normalized, "base64").toString("binary");
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function signSvixPayload(secret: string, payload: string) {
  const secretBody = secret.startsWith("whsec_")
    ? secret.slice("whsec_".length)
    : secret;
  const key = await crypto.subtle.importKey(
    "raw",
    base64ToBytes(secretBody),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return typeof globalThis.btoa === "function"
    ? globalThis.btoa(String.fromCharCode(...new Uint8Array(signature)))
    : Buffer.from(new Uint8Array(signature)).toString("base64");
}

function versionedSignatures(header: string | null, version: string) {
  return String(header ?? "")
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => {
      const [receivedVersion, signature] = part.split(",");
      return receivedVersion === version && signature ? [signature] : [];
    });
}

async function verifyResendSignature(body: string, request: Request) {
  const secret = env("RESEND_WEBHOOK_SECRET");
  const id = request.headers.get("svix-id");
  const timestamp = request.headers.get("svix-timestamp");
  const signatureHeader = request.headers.get("svix-signature");
  if (!secret || !id || !timestamp || !signatureHeader) return false;
  if (!timestampWithinTolerance(timestamp)) return false;

  const expected = await signSvixPayload(secret, `${id}.${timestamp}.${body}`);
  for (const signature of versionedSignatures(signatureHeader, "v1")) {
    if (await constantTimeStringEqual(signature, expected)) return true;
  }
  return false;
}

async function verifyTwilioSignature(request: Request, body: string) {
  const secret = env("TWILIO_AUTH_TOKEN");
  const signatureHeader =
    request.headers.get("x-twilio-signature") ??
    request.headers.get("X-Twilio-Signature");
  if (!secret || !signatureHeader) return false;

  const params = new URLSearchParams(body);
  const payload = [...params.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}${value}`)
    .join("");
  const expected = await signTwilioPayload(secret, `${request.url}${payload}`);
  return await constantTimeStringEqual(expected, signatureHeader);
}

async function findDeliveriesByProviderMessageId(ctx: any, providerMessageId: string) {
  const societies = await ctx.runQuery(api.society.list, {});
  const matches: any[] = [];
  for (const society of societies ?? []) {
    const rows = await ctx.runQuery(api.communications.listDeliveries, {
      societyId: society._id,
      limit: 2000,
    });
    for (const row of rows ?? []) {
      if (row.providerMessageId === providerMessageId) {
        matches.push({ societyId: society._id, row });
      }
    }
  }
  return matches;
}

async function findDeliveriesByRecipientEmail(ctx: any, recipientEmail: string) {
  const societies = await ctx.runQuery(api.society.list, {});
  const normalized = recipientEmail.trim().toLowerCase();
  const matches: any[] = [];
  for (const society of societies ?? []) {
    const rows = await ctx.runQuery(api.communications.listDeliveries, {
      societyId: society._id,
      limit: 2000,
    });
    for (const row of rows ?? []) {
      if (String(row.recipientEmail ?? "").trim().toLowerCase() === normalized) {
        matches.push({ societyId: society._id, row });
      }
    }
  }
  return matches;
}

async function findMemberByEmail(ctx: any, email: string) {
  const societies = await ctx.runQuery(api.society.list, {});
  const normalized = email.trim().toLowerCase();
  for (const society of societies ?? []) {
    const members = await ctx.runQuery(api.members.list, { societyId: society._id });
    const member = (members ?? []).find((row: any) => String(row.email ?? "").trim().toLowerCase() === normalized);
    if (member) return { societyId: society._id, member };
  }
  return null;
}

http.route({
  path: "/stripe/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();
    if (!(await verifyStripeSignature(body, request.headers.get("stripe-signature")))) {
      return new Response("Invalid Stripe signature", { status: 400 });
    }

    let event: any;
    try { event = JSON.parse(body); } catch { return new Response("Invalid Stripe payload", { status: 400 }); }
    if (typeof event?.id !== "string" || !event.id.trim()) return new Response("Missing Stripe event identifier", { status: 400 });
    await ctx.runMutation(internal.subscriptions.handleStripeEvent, {
      type: String(event?.type ?? "unknown"),
      eventId: event.id,
      payload: JSON.stringify(event?.data?.object ?? {}),
    });

    return new Response("ok", { status: 200 });
  }),
});

http.route({
  path: "/communications/webhooks/resend",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();
    if (!(await verifyResendSignature(body, request))) {
      return new Response("Invalid Resend signature", { status: 400 });
    }
    const event = JSON.parse(body);
    const eventType = String(event?.type ?? "");
    const data = (event?.data ?? {}) as Record<string, any>;
    const providerMessageId = String(data.email_id ?? data.id ?? data.message_id ?? "");
    const recipientEmail = String(
      Array.isArray(data.to)
        ? data.to[0]
        : data.email ?? data.recipient_email ?? data.to ?? "",
    );

    const matches = providerMessageId
      ? await findDeliveriesByProviderMessageId(ctx, providerMessageId)
      : recipientEmail
        ? await findDeliveriesByRecipientEmail(ctx, recipientEmail)
        : [];

    for (const match of matches) {
      if (eventType === "email.opened") {
        await ctx.runMutation(api.communications.markDeliveryOpened, { id: match.row._id });
      } else if (
        eventType === "email.bounced" ||
        eventType === "email.failed" ||
        eventType === "email.suppressed" ||
        eventType === "email.delivery_delayed"
      ) {
        await ctx.runMutation(api.communications.markDeliveryBounced, {
          id: match.row._id,
          errorMessage: eventType,
        });
      }
    }

    if (eventType === "email.complained" || (eventType === "contact.updated" && data.unsubscribed)) {
      const lookup = recipientEmail ? await findMemberByEmail(ctx, recipientEmail) : null;
      if (lookup) {
        const pref = await ctx.runQuery(api.communications.listMemberPrefs, {
          societyId: lookup.societyId,
        });
        const existing = (pref ?? []).find((row: any) => row.memberId === lookup.member._id);
        await ctx.runMutation(api.communications.upsertMemberPref, {
          societyId: lookup.societyId,
          memberId: lookup.member._id,
          email: lookup.member.email ?? undefined,
          phone: lookup.member.phone ?? undefined,
          postalAddress: existing?.postalAddress ?? lookup.member.address ?? undefined,
          transactionalEmailEnabled: existing?.transactionalEmailEnabled ?? true,
          noticeEmailEnabled: existing?.noticeEmailEnabled ?? true,
          newsletterEmailEnabled: false,
          smsEnabled: existing?.smsEnabled ?? false,
          mailEnabled:
            existing?.mailEnabled ??
            !!(existing?.postalAddress ?? lookup.member.address),
          preferredChannel: existing?.preferredChannel ?? "email",
          unsubscribedAtISO: new Date().toISOString(),
          unsubscribeReason: eventType,
        });
        await ctx.runMutation(internal.communications._recordDelivery, {
          societyId: lookup.societyId,
          memberId: lookup.member._id,
          recipientName: `${lookup.member.firstName} ${lookup.member.lastName}`,
          recipientEmail: lookup.member.email ?? recipientEmail,
          recipientPhone: lookup.member.phone,
          recipientAddress: lookup.member.address,
          channel: "email",
          provider: "resend",
          subject: data.subject ? String(data.subject) : "Unsubscribed",
          status: "unsubscribed",
          proofOfNotice: `${eventType}:${String(event?.created_at ?? new Date().toISOString())}`,
          providerEventType: eventType,
          providerPayload: body,
          unsubscribedAtISO: new Date().toISOString(),
        });
      }
    }

    return new Response("ok", { status: 200 });
  }),
});

http.route({
  path: "/communications/webhooks/twilio",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();
    if (!(await verifyTwilioSignature(request, body))) {
      return new Response("Invalid Twilio signature", { status: 400 });
    }

    const form = new URLSearchParams(body);
    const messageSid = String(form.get("MessageSid") ?? form.get("SmsSid") ?? "");
    const messageStatus = String(form.get("MessageStatus") ?? form.get("SmsStatus") ?? "").toLowerCase();
    const from = String(form.get("From") ?? "");
    const messageBody = String(form.get("Body") ?? "").trim().toUpperCase();

    if (["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"].includes(messageBody)) {
      const societies = await ctx.runQuery(api.society.list, {});
      for (const society of societies ?? []) {
        const members = await ctx.runQuery(api.members.list, { societyId: society._id });
        const member = (members ?? []).find((row: any) => normalizePhone(row.phone) === normalizePhone(from));
        if (!member) continue;
        const prefs = await ctx.runQuery(api.communications.listMemberPrefs, {
          societyId: society._id,
        });
        const existing = (prefs ?? []).find((row: any) => row.memberId === member._id);
        await ctx.runMutation(api.communications.upsertMemberPref, {
          societyId: society._id,
          memberId: member._id,
          email: member.email ?? undefined,
          phone: member.phone ?? from,
          postalAddress: existing?.postalAddress ?? member.address ?? undefined,
          transactionalEmailEnabled: existing?.transactionalEmailEnabled ?? true,
          noticeEmailEnabled: existing?.noticeEmailEnabled ?? true,
          newsletterEmailEnabled: existing?.newsletterEmailEnabled ?? false,
          smsEnabled: false,
          mailEnabled:
            existing?.mailEnabled ?? !!(existing?.postalAddress ?? member.address),
          preferredChannel: existing?.preferredChannel ?? "email",
          unsubscribedAtISO: new Date().toISOString(),
          unsubscribeReason: "sms-stop",
        });
        await ctx.runMutation(internal.communications._recordDelivery, {
          societyId: society._id,
          memberId: member._id,
          recipientName: `${member.firstName} ${member.lastName}`,
          recipientEmail: member.email,
          recipientPhone: member.phone ?? from,
          recipientAddress: member.address,
          channel: "sms",
          provider: "twilio",
          providerMessageId: messageSid || undefined,
          subject: "SMS opt-out",
          status: "unsubscribed",
          proofOfNotice: `${messageBody}:${new Date().toISOString()}`,
          providerEventType: messageStatus || "inbound-stop",
          providerPayload: body,
          unsubscribedAtISO: new Date().toISOString(),
        });
      }
      return new Response("ok", { status: 200 });
    }

    if (messageSid && ["failed", "undelivered", "canceled", "expired"].includes(messageStatus)) {
      const matches = await findDeliveriesByProviderMessageId(ctx, messageSid);
      for (const match of matches) {
        await ctx.runMutation(api.communications.markDeliveryBounced, {
          id: match.row._id,
          errorMessage: messageStatus,
        });
      }
    }

    return new Response("ok", { status: 200 });
  }),
});

// Read-only iCalendar feed: subscribe URL is /calendar/feed?token=<bearer>.
// The token alone identifies the society (it's the credential), so external
// calendar clients can poll without an Authorization header.
http.route({
  path: "/calendar/feed",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const token = new URL(request.url).searchParams.get("token") ?? "";
    if (!token) {
      return new Response("Missing token", { status: 400 });
    }
    const feed = await ctx.runQuery(internal.calendarFeed.feedByToken, { token });
    if (!feed) {
      return new Response("Unknown feed token", { status: 404 });
    }
    const body = buildICalendar(feed.events, {
      calendarName: feed.calendarName,
      dtstamp: new Date().toISOString(),
    });
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'inline; filename="societyer.ics"',
        "Cache-Control": "no-cache",
      },
    });
  }),
});

export default http;
