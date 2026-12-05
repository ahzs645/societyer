/**
 * Paperless-ngx REST client shared by the Societyer server (server mode) and
 * staff browsers on the office network (browser mode). It shapes requests and
 * reads responses; the caller supplies a transport that adds the API token,
 * applies its own network policy and names an unreachable server.
 */

export type PaperlessDocumentSummary = {
  id: number;
  title?: string;
  content?: string;
  created?: string;
  created_date?: string;
  added?: string;
  modified?: string;
  original_file_name?: string;
  original_filename?: string;
  archived_file_name?: string;
  archive_filename?: string;
  document_type?: number | null;
  tags?: number[];
  /** The document's page in this workspace's Paperless, added by the client. */
  documentUrl?: string;
};

export type PaperlessProbe = {
  apiVersion?: string;
  serverVersion?: string;
  documentCount: number;
};

export type PaperlessDownload = {
  blob: Blob;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  documentUrl: string;
  metadata: Record<string, unknown> | null;
};

export type PaperlessTaskStatus = {
  status: string;
  documentId?: number;
  documentUrl?: string;
  raw: Record<string, unknown>;
};

export type PaperlessUploadInput = {
  blob: Blob;
  fileName: string;
  title: string;
  createdISO?: string;
  tags: string[];
  autoCreateTags: boolean;
};

/** One Paperless server, reached with one token. `request` throws on a failed or refused request. */
export type PaperlessTransport = {
  baseUrl: string;
  request(path: string, init?: RequestInit): Promise<Response>;
};

export class PaperlessHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "PaperlessHttpError";
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type PaperlessFetchTransportOptions = {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetch?: FetchLike;
  /** Policy check before each request (the server's outbound URL rules). */
  assertUrl?: (url: string) => void;
  /** "manual" refuses redirects instead of following them to another host. */
  redirect?: RequestRedirect;
  /** Names a server that didn't answer (DNS, TLS, connection failure, timeout, proxy 502–504). */
  unreachable: (detail: string, cause: unknown) => Error | Promise<Error>;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Trims a Paperless address to its root: no trailing slash, `/api` or path to a page. */
export function normalizePaperlessBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Enter the Paperless address, starting with https://.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Enter the Paperless address, starting with https://.");
  if (url.username || url.password) throw new Error("Leave the user name and password out of the Paperless address.");
  const path = url.pathname.replace(/\/+$/, "").replace(/\/api$/i, "").replace(/\/(?:dashboard|documents)(?:\/.*)?$/i, "");
  return `${url.origin}${path}`;
}

export function paperlessDocumentDetailsUrl(baseUrl: string, documentId: number): string {
  return `${baseUrl.replace(/\/+$/, "")}/documents/${documentId}/details`;
}

export function createPaperlessFetchTransport(options: PaperlessFetchTransportOptions): PaperlessTransport {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  return {
    baseUrl,
    async request(path, init) {
      const url = `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
      // Policy failures surface as they are, before any request.
      options.assertUrl?.(url);
      const headers = new Headers(init?.headers);
      headers.set("Authorization", `Token ${options.token}`);
      if (!headers.has("Accept")) headers.set("Accept", "application/json");
      let response: Response;
      try {
        response = await doFetch(url, {
          ...init,
          headers,
          redirect: options.redirect ?? init?.redirect,
          signal: init?.signal ?? AbortSignal.timeout(options.timeoutMs ?? 15_000),
        });
      } catch (error) {
        if (init?.signal?.aborted) throw init.signal.reason ?? error;
        const name = error instanceof Error ? error.name : "";
        const timeout = name === "TimeoutError" || name === "AbortError";
        throw await options.unreachable(timeout ? `no answer within ${Math.round((options.timeoutMs ?? 15_000) / 1000)} seconds` : "no connection", error);
      }
      // A reverse proxy answering for a stopped Paperless.
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        throw await options.unreachable(`proxy returned ${response.status}`, null);
      }
      if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
        throw new Error("Paperless-ngx redirected the request. Enter the address Paperless is served from.");
      }
      if (!response.ok) {
        const hint = response.status === 401 || response.status === 403 ? " Check the API token." : "";
        // Paperless explains a refused upload (for example a field it can't accept); keep a short, single-line copy.
        let detail = "";
        if (response.status === 400) {
          try { detail = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300); } catch { detail = ""; }
        }
        throw new PaperlessHttpError(response.status, `Paperless-ngx request failed with status ${response.status}.${hint}${detail ? ` Paperless said: ${detail}` : ""}`);
      }
      return response;
    },
  };
}

export async function readPaperlessJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Paperless-ngx returned invalid JSON.");
  }
}

function resultRows(data: unknown): unknown[] | null {
  if (Array.isArray(data)) return data;
  if (isRecord(data) && Array.isArray(data.results)) return data.results;
  return null;
}

function asDocumentSummary(row: unknown, baseUrl: string): PaperlessDocumentSummary | null {
  if (!isRecord(row)) return null;
  const id = Number(row.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  return { ...(row as Omit<PaperlessDocumentSummary, "id">), id, documentUrl: paperlessDocumentDetailsUrl(baseUrl, id) };
}

/** Reads one page of documents: the cheapest request that proves the address and token work. */
export async function probePaperless(transport: PaperlessTransport): Promise<PaperlessProbe> {
  const response = await transport.request("/api/documents/?page_size=1");
  const data = await readPaperlessJson(response);
  if (!isRecord(data) || !Array.isArray(data.results) || typeof data.count !== "number") {
    throw new Error("Paperless-ngx returned an invalid documents response.");
  }
  return {
    apiVersion: response.headers.get("x-api-version") ?? undefined,
    serverVersion: response.headers.get("x-version") ?? undefined,
    documentCount: data.count,
  };
}

export function pathFromPaperlessUrl(value: string, baseUrl: string): string {
  if (!value.startsWith("http://") && !value.startsWith("https://")) return value;
  const url = new URL(value);
  const base = new URL(baseUrl);
  // Paperless behind a TLS proxy sometimes reports its own links as http://.
  if (url.host !== base.host) throw new Error("Paperless-ngx returned a pagination link for another server.");
  return `${url.pathname}${url.search}`;
}

export async function listPaperlessDocumentsWith(
  transport: PaperlessTransport,
  args: { maxDocuments?: number; pageSize?: number; query?: string } = {},
): Promise<PaperlessDocumentSummary[]> {
  const pageSize = Math.max(1, Math.min(args.pageSize ?? 100, 100));
  const maxDocuments = Math.max(1, args.maxDocuments ?? 500);
  const params = new URLSearchParams({ page_size: String(pageSize), ordering: "created" });
  if (args.query?.trim()) params.set("query", args.query.trim());

  let path: string | null = `/api/documents/?${params.toString()}`;
  const docs: PaperlessDocumentSummary[] = [];
  const visited = new Set<string>();
  while (path && docs.length < maxDocuments) {
    if (visited.has(path)) throw new Error("Paperless-ngx returned a repeating pagination link.");
    visited.add(path);
    const data = await readPaperlessJson(await transport.request(path));
    const rows = resultRows(data);
    if (!rows) throw new Error("Paperless-ngx returned an invalid documents response.");
    for (const row of rows) {
      if (docs.length >= maxDocuments) break;
      const summary = asDocumentSummary(row, transport.baseUrl);
      if (summary) docs.push(summary);
    }
    const next = isRecord(data) && typeof data.next === "string" && data.next ? data.next : null;
    path = next ? pathFromPaperlessUrl(next, transport.baseUrl) : null;
  }
  return docs;
}

function stringField(record: Record<string, unknown> | null, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

export type PaperlessDocumentText = {
  id: number;
  title?: string;
  /** Paperless's OCR (or embedded) text for the document. */
  content: string;
  created?: string;
  fileName?: string;
  documentUrl: string;
};

/** One document's details with its OCR text; the file itself is not downloaded. */
export async function paperlessDocumentTextWith(transport: PaperlessTransport, documentId: number): Promise<PaperlessDocumentText> {
  if (!Number.isSafeInteger(documentId) || documentId <= 0) throw new Error("Enter the Paperless document number.");
  const detail = await readPaperlessJson(await transport.request(`/api/documents/${documentId}/`));
  if (!isRecord(detail)) throw new Error("Paperless-ngx returned an invalid document response.");
  return {
    id: documentId,
    title: stringField(detail, "title"),
    content: typeof detail.content === "string" ? detail.content : "",
    created: stringField(detail, "created_date") ?? stringField(detail, "created"),
    fileName: stringField(detail, "original_file_name") ?? stringField(detail, "original_filename") ?? stringField(detail, "archived_file_name"),
    documentUrl: paperlessDocumentDetailsUrl(transport.baseUrl, documentId),
  };
}

export async function downloadPaperlessDocumentWith(
  transport: PaperlessTransport,
  documentId: number,
  original = false,
): Promise<PaperlessDownload> {
  const detail = await readPaperlessJson(await transport.request(`/api/documents/${documentId}/`));
  const metadata = isRecord(detail) ? detail : null;
  const response = await transport.request(
    `/api/documents/${documentId}/download/${original ? "?original=true" : ""}`,
    { headers: { Accept: "*/*" } },
  );
  const blob = await response.blob();
  const mimeType = response.headers.get("content-type") ?? stringField(metadata, "mime_type");
  const sizeBytes = Number(response.headers.get("content-length")) || blob.size || undefined;
  return {
    blob,
    fileName:
      filenameFromDisposition(response.headers.get("content-disposition")) ??
      stringField(metadata, "archived_file_name") ??
      stringField(metadata, "archive_filename") ??
      stringField(metadata, "original_file_name") ??
      stringField(metadata, "original_filename") ??
      `paperless-${documentId}`,
    mimeType,
    sizeBytes,
    documentUrl: paperlessDocumentDetailsUrl(transport.baseUrl, documentId),
    metadata,
  };
}

/** Sends a file to Paperless's consumer. Paperless answers with a task id; the document id comes later. */
export async function uploadToPaperlessWith(transport: PaperlessTransport, input: PaperlessUploadInput): Promise<{ taskId: string }> {
  const form = new FormData();
  form.append("document", input.blob, input.fileName);
  form.append("title", input.title);
  if (input.createdISO) form.append("created", input.createdISO.slice(0, 10));
  // Tags are names. With auto-create off, use the ones Paperless already has and skip the rest;
  // a name made only of digits is still a name, never a tag id.
  const tagIds = await ensurePaperlessTags(transport, input.tags, input.autoCreateTags);
  for (const tagId of tagIds) form.append("tags", String(tagId));
  const data = await readPaperlessJson(await transport.request("/api/documents/post_document/", { method: "POST", body: form }));
  return { taskId: normalizeTaskId(data) };
}

export async function paperlessTaskWith(transport: PaperlessTransport, taskId: string): Promise<PaperlessTaskStatus> {
  const data = await readPaperlessJson(await transport.request(`/api/tasks/?task_id=${encodeURIComponent(taskId)}`));
  const rows = resultRows(data);
  const task = rows ? rows[0] : data;
  if (!isRecord(task) || !String(task.status ?? task.state ?? "").trim()) {
    throw new Error("Paperless-ngx task is not available yet; retry the status check.");
  }
  const documentId = extractDocumentId(task);
  return {
    status: normalizeTaskStatus(task),
    documentId,
    documentUrl: documentId ? paperlessDocumentDetailsUrl(transport.baseUrl, documentId) : undefined,
    raw: task,
  };
}

async function ensurePaperlessTags(transport: PaperlessTransport, names: string[], create = true): Promise<number[]> {
  const normalized = uniquePaperlessTags(names);
  if (normalized.length === 0) return [];
  const existing = resultRows(await readPaperlessJson(await transport.request("/api/tags/?page_size=200"))) ?? [];
  const byName = new Map<string, number>();
  for (const tag of existing) {
    if (isRecord(tag) && tag.id != null) byName.set(String(tag.name ?? "").toLowerCase(), Number(tag.id));
  }
  const ids: number[] = [];
  for (const name of normalized) {
    const key = name.toLowerCase();
    const existingId = byName.get(key);
    if (existingId != null && Number.isFinite(existingId)) {
      ids.push(existingId);
      continue;
    }
    if (!create) continue;
    const created = await readPaperlessJson(await transport.request("/api/tags/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, color: "#537188" }),
    }));
    if (!isRecord(created) || created.id == null) throw new Error(`Paperless-ngx did not return an id for tag "${name}".`);
    ids.push(Number(created.id));
    byName.set(key, Number(created.id));
  }
  return ids;
}

export function normalizeTaskId(data: unknown): string {
  if (typeof data === "string" && data.trim()) return data;
  const value = isRecord(data) ? data.task_id ?? data.taskId ?? data.uuid ?? data.id : undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error("Paperless-ngx did not return a task identifier; upload acceptance is unconfirmed.");
  return value;
}

export function filenameFromDisposition(value: string | null): string | null {
  if (!value) return null;
  const encoded = value.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  }
  const plain = value.match(/filename="?([^";]+)"?/i)?.[1];
  return plain ? plain.trim() : null;
}

function extractDocumentId(task: Record<string, unknown>): number | undefined {
  const result = isRecord(task.result) ? task.result : null;
  // Newer Paperless-ngx reports the new document in result_data / related_document_ids.
  const resultData = isRecord(task.result_data) ? task.result_data : null;
  const related = Array.isArray(task.related_document_ids) ? task.related_document_ids[0] : undefined;
  const candidates = [task.related_document, task.document_id, task.documentId, result?.document_id, result?.document, resultData?.document_id, related];
  for (const candidate of candidates) {
    const value = isRecord(candidate) ? candidate.id : candidate;
    const number = Number(value);
    if (Number.isFinite(number) && number > 0) return number;
  }
  return undefined;
}

export function normalizeTaskStatus(task: Record<string, unknown>): string {
  const raw = String(task.status ?? task.state ?? "").toLowerCase();
  if (["success", "succeeded", "complete", "completed"].includes(raw)) return "complete";
  if (["failure", "failed", "error"].includes(raw)) return "failed";
  if (["started", "running", "processing", "progress"].includes(raw)) return "processing";
  return raw || "queued";
}

export function uniquePaperlessTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const normalized = tag
      .trim()
      .replace(/\s+/g, " ")
      .replace(/[^\w .:/-]/g, "")
      .slice(0, 80);
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}
