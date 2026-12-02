import { providers } from "./env";
import { assertConvexOutboundUrl } from "../lib/outboundUrlPolicy";
import {
  createPaperlessFetchTransport,
  downloadPaperlessDocumentWith,
  listPaperlessDocumentsWith,
  paperlessDocumentDetailsUrl,
  paperlessDocumentTextWith,
  paperlessTaskWith,
  probePaperless,
  uploadToPaperlessWith,
  type PaperlessDocumentSummary,
  type PaperlessDocumentText,
  type PaperlessTransport,
} from "../../shared/paperless/client";

export type { PaperlessDocumentSummary };

export type PaperlessUploadResult = {
  taskId: string;
  documentId?: number;
  documentUrl?: string;
  demo: boolean;
};

export type PaperlessDownloadedDocument = {
  blob: Blob;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  documentUrl?: string;
  metadata?: Record<string, unknown> | null;
  demo: boolean;
};

export type PaperlessConnectionTest = {
  ok: boolean;
  provider: "paperlessngx" | "demo";
  demo: boolean;
  baseUrl?: string;
  apiVersion?: string;
  serverVersion?: string;
  documentCount?: number;
  error?: string;
};

/**
 * The Paperless server the Societyer server calls for one workspace.
 * "workspace": the workspace's own address and vault token (a tenant-supplied
 * address, so the outbound URL policy applies to every request).
 * "deployment": the operator's PAPERLESS_NGX_URL/TOKEN, used only for a legacy
 * connection row in the operator-assigned workspace.
 */
export type PaperlessServerCredential = {
  baseUrl: string;
  token: string;
} & ({ source: "workspace"; societyId: string } | { source: "deployment" });

type PaperlessCallOptions = { demo?: boolean; credential?: PaperlessServerCredential };

function env(name: string): string | undefined {
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];
}

/** The deployment-wide Paperless (legacy). Callers must have checked the operator's workspace assignment. */
export function deploymentPaperlessCredential(): PaperlessServerCredential {
  const raw = env("PAPERLESS_NGX_URL")?.trim();
  if (!raw) throw new Error("Live Paperless-ngx requires PAPERLESS_NGX_URL.");
  const token = env("PAPERLESS_NGX_TOKEN")?.trim();
  if (!token) throw new Error("Live Paperless-ngx requires PAPERLESS_NGX_TOKEN.");
  return { baseUrl: raw.replace(/\/+$/, ""), token, source: "deployment" };
}

/** Marks a Paperless server that didn't answer, as opposed to one that refused a request. */
export const PAPERLESS_UNREACHABLE_PREFIX = "Paperless-ngx isn't reachable";

function unreachableError(baseUrl: string, detail: string) {
  let host = "the configured server";
  try {
    host = new URL(baseUrl).host;
  } catch {
    // Keep the generic name.
  }
  return new Error(`${PAPERLESS_UNREACHABLE_PREFIX} from the Societyer server (${host}: ${detail}). It may be down, or only available on its local network; try again once it's reachable.`);
}

export function isPaperlessUnreachableMessage(message: unknown) {
  return typeof message === "string" && message.startsWith(PAPERLESS_UNREACHABLE_PREFIX);
}

/** Hosting-operator configuration. Match both the authenticated workspace and its saved archive. */
export function paperlessGateway(societyId: string, baseUrl: string) {
  const raw = env("PAPERLESS_ACCESS_GATEWAYS");
  if (!raw) return null;
  const routes: Record<string, { baseUrl: string; gateway: string; clientId: string; clientSecret: string; setupToken?: string }> = JSON.parse(raw);
  const route = Object.hasOwn(routes, societyId) ? routes[societyId] : undefined;
  if (!route || route.baseUrl !== baseUrl) return null;
  const origin = new URL(route.gateway).origin;
  if (origin !== route.gateway || !origin.startsWith("https://") ||
      typeof route.clientId !== "string" || !route.clientId ||
      typeof route.clientSecret !== "string" || !route.clientSecret) {
    throw new Error("The protected Paperless connection is misconfigured.");
  }
  assertConvexOutboundUrl(origin, { source: "operator", operation: "paperless-gateway" });
  return { origin, clientId: route.clientId, clientSecret: route.clientSecret, setupToken: route.setupToken };
}

export function serverTransport(credential?: PaperlessServerCredential): PaperlessTransport {
  const resolved = credential ?? deploymentPaperlessCredential();
  const tenant = resolved.source === "workspace";
  const gateway = tenant ? paperlessGateway(resolved.societyId, resolved.baseUrl) : null;
  return createPaperlessFetchTransport({
    baseUrl: resolved.baseUrl,
    token: resolved.token,
    timeoutMs: 15_000,
    // Keep user-facing links on the archive. Send credentials only to the pinned gateway.
    fetch: gateway ? (input, init) => {
      const url = new URL(input);
      if (!url.href.startsWith(resolved.baseUrl + "/api/")) {
        throw new Error("Invalid protected Paperless request.");
      }
      const headers = new Headers(init?.headers);
      headers.set("CF-Access-Client-Id", gateway.clientId);
      headers.set("CF-Access-Client-Secret", gateway.clientSecret);
      return fetch(gateway.origin + url.pathname + url.search, { ...init, headers, redirect: "manual", cache: "no-store" });
    } : undefined,
    // A workspace-supplied address must be public HTTPS and may not redirect elsewhere.
    assertUrl: tenant ? (url) => { assertConvexOutboundUrl(url, { source: "tenant", operation: "paperless" }); } : undefined,
    redirect: tenant ? "manual" : undefined,
    unreachable: (detail) => unreachableError(resolved.baseUrl, detail),
  });
}

/** Deployment status for the operator-assigned workspace only; other workspaces never see it. */
export function paperlessRuntimeStatus() {
  const provider = providers.paperless();
  return {
    provider: provider.id,
    live: provider.live,
    configured: provider.live,
    baseUrl: env("PAPERLESS_NGX_URL")?.replace(/\/+$/, ""),
  };
}

export async function testPaperlessConnection(options?: PaperlessCallOptions): Promise<PaperlessConnectionTest> {
  if (options?.demo === true) {
    return {
      ok: true,
      provider: "demo",
      demo: true,
      baseUrl: "demo://paperless-ngx",
      apiVersion: "demo",
      serverVersion: "demo",
      documentCount: 3,
    };
  }

  let baseUrl = options?.credential?.baseUrl ?? env("PAPERLESS_NGX_URL")?.replace(/\/+$/, "");
  try {
    const transport = serverTransport(options?.credential);
    baseUrl = transport.baseUrl;
    const probe = await probePaperless(transport);
    return {
      ok: true,
      provider: "paperlessngx",
      demo: false,
      baseUrl,
      apiVersion: probe.apiVersion,
      serverVersion: probe.serverVersion,
      documentCount: probe.documentCount,
    };
  } catch (error) {
    return {
      ok: false,
      provider: "paperlessngx",
      demo: false,
      baseUrl,
      error: error instanceof Error && error.message ? error.message : "Paperless-ngx connection failed.",
    };
  }
}

const DEMO_DOCUMENTS: PaperlessDocumentSummary[] = [
  {
    id: 1001,
    title: "Demo Board Meeting Minutes",
    content: "Meeting Minutes\nDate: 2024-01-15\nPresent: Ada Lovelace, Grace Hopper\nMotion: Approve the budget. Moved by Ada Lovelace. Seconded by Grace Hopper. Carried.",
    created: "2024-01-15",
    original_file_name: "Demo Board Meeting Minutes.pdf",
    archived_file_name: "2024-01-15 Demo Board Meeting Minutes.pdf",
    documentUrl: "demo://paperless/1001",
  },
  {
    id: 1002,
    title: "Demo AGM Minutes",
    content: "Annual General Meeting Minutes\nDate: 2024-03-20\nPresent: Ada Lovelace, Grace Hopper\nQuorum met.\nMotion: Elect the board slate. Carried.",
    created: "2024-03-20",
    original_file_name: "Demo AGM Minutes.pdf",
    archived_file_name: "2024-03-20 Demo AGM Minutes.pdf",
    documentUrl: "demo://paperless/1002",
  },
];

export async function listPaperlessDocuments(args: PaperlessCallOptions & {
  maxDocuments?: number;
  pageSize?: number;
  query?: string;
} = {}): Promise<PaperlessDocumentSummary[]> {
  if (args.demo === true) return DEMO_DOCUMENTS.map((doc) => ({ ...doc }));
  return listPaperlessDocumentsWith(serverTransport(args.credential), args);
}

export function paperlessDocumentUrl(documentId: number, credential?: PaperlessServerCredential) {
  if (credential) return paperlessDocumentDetailsUrl(credential.baseUrl, documentId);
  if (providers.paperless().id === "demo") return `demo://paperless/${documentId}`;
  return paperlessDocumentDetailsUrl(deploymentPaperlessCredential().baseUrl, documentId);
}

export async function downloadPaperlessDocument(
  documentId: number,
  original = false,
  options?: PaperlessCallOptions,
): Promise<PaperlessDownloadedDocument> {
  if (options?.demo === true) {
    const fileName = `paperless-${documentId}.txt`;
    const blob = new Blob(
      [`Demo Paperless source document ${documentId}\n\nConnect a Paperless archive to pull the live file.`],
      { type: "text/plain" },
    );
    return {
      blob,
      fileName,
      mimeType: "text/plain",
      sizeBytes: blob.size,
      documentUrl: `demo://paperless/${documentId}`,
      metadata: {
        id: documentId,
        title: `Paperless source ${documentId}`,
        content: "Demo Paperless source document.",
      },
      demo: true,
    };
  }
  const downloaded = await downloadPaperlessDocumentWith(serverTransport(options?.credential), documentId, original);
  return { ...downloaded, demo: false };
}

/** A document's OCR text and title from the workspace's Paperless (server mode). */
export async function paperlessDocumentText(documentId: number, options?: PaperlessCallOptions): Promise<PaperlessDocumentText> {
  if (options?.demo === true) {
    return {
      id: documentId,
      title: `Demo receipt ${documentId}`,
      content: "Hillcrest Hardware\nDate: 2026-10-12\nSubtotal 44.98\nGST 5% 2.25\nPST 7% 3.15\nTotal 50.38",
      fileName: `paperless-${documentId}.pdf`,
      documentUrl: `demo://paperless/${documentId}`,
    };
  }
  return paperlessDocumentTextWith(serverTransport(options?.credential), documentId);
}

export async function uploadDocumentToPaperless(args: PaperlessCallOptions & {
  blob: Blob;
  fileName: string;
  title: string;
  createdISO?: string;
  tags: string[];
  autoCreateTags: boolean;
}): Promise<PaperlessUploadResult> {
  if (args.demo === true) {
    const documentId = Math.floor(Date.now() % 900000) + 1000;
    return {
      taskId: `demo-paperless-task-${documentId}`,
      documentId,
      documentUrl: `demo://paperless/${documentId}`,
      demo: true,
    };
  }
  const { taskId } = await uploadToPaperlessWith(serverTransport(args.credential), args);
  return { taskId, demo: false };
}

export async function getPaperlessTask(taskId: string, options?: PaperlessCallOptions) {
  if (options?.demo === true) {
    const documentId = Number(taskId.match(/(\d+)$/)?.[1] ?? 1001);
    return {
      status: "complete",
      documentId,
      documentUrl: `demo://paperless/${documentId}`,
      raw: null,
    };
  }
  return paperlessTaskWith(serverTransport(options?.credential), taskId);
}
