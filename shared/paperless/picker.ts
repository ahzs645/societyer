import { isRecord, paperlessDocumentDetailsUrl, PaperlessHttpError, readPaperlessJson, type PaperlessTransport } from "./client";

export type PaperlessItem = { id: number; title: string; fileName: string; mimeType?: string; date: string; url: string };
export type PaperlessPage = { items: PaperlessItem[]; more: boolean };

export function documentNumber(value: string, baseUrl: string): number | null {
  const text = value.trim();
  let digits = text;
  if (!/^\d+$/.test(text)) {
    if (!/^(?:[a-z][a-z\d+.-]*:)?\/\/|^https?:/i.test(text)) return null;
    let link: URL;
    try { link = new URL(text); } catch { throw new Error("Paste a Paperless document details link."); }
    const match = /\/documents\/(\d+)\/details\/?$/.exec(link.pathname);
    if (!match || link.username || link.password || !/^https?:$/.test(link.protocol) ||
        link.origin + link.pathname.replace(/\/$/, "") !== paperlessDocumentDetailsUrl(baseUrl, Number(match[1]))) {
      throw new Error("Choose a document link from this workspace’s Paperless archive.");
    }
    digits = match[1];
  }
  const id = Number(digits);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Enter a positive Paperless document number.");
  return id;
}

const FILE_MIME_TYPES: Record<string, string> = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic",
    heif: "image/heif", tif: "image/tiff", tiff: "image/tiff", webp: "image/webp", gif: "image/gif", eml: "message/rfc822" };

function item(row: unknown, baseUrl: string): PaperlessItem {
  if (!isRecord(row) || typeof row.id !== "number" || !Number.isSafeInteger(row.id) || row.id < 1) throw new Error("Paperless returned an invalid document.");
  const field = (key: string) => typeof row[key] === "string" ? row[key] as string : "";
  const fileName = field("original_file_name") || field("original_filename") || `paperless-${row.id}`;
  const extension = fileName.split(".").pop()?.toLowerCase() || "";
  return {
    id: row.id, title: field("title") || `Document ${row.id}`,
    fileName,
    mimeType: field("mime_type") || FILE_MIME_TYPES[extension],
    date: field("created_date") || field("created").slice(0, 10),
    url: paperlessDocumentDetailsUrl(baseUrl, row.id),
  };
}

export async function searchPaperlessPage(transport: PaperlessTransport, search: string, page: number, signal?: AbortSignal): Promise<PaperlessPage> {
  if (search.length > 2000 || !Number.isSafeInteger(page) || page < 1) throw new Error("Invalid Paperless search.");
  const id = documentNumber(search, transport.baseUrl);
  if (id !== null) {
    const response = await transport.request(`/api/documents/${id}/`, { signal }).catch(error => {
      if (error instanceof PaperlessHttpError && error.status === 404) {
        throw new Error(`Paperless document #${id} was not found or is not visible to the connected Paperless account. Check the document’s View permissions in Paperless.`);
      }
      throw error;
    });
    const data = await readPaperlessJson(response);
    return { items: [item(data, transport.baseUrl)], more: false };
  }
  const params = new URLSearchParams({ page_size: "20", page: String(page), ordering: "-created", truncate_content: "true" });
  if (search.trim()) params.set("query", search.trim());
  const data = await readPaperlessJson(await transport.request(`/api/documents/?${params}`, { signal }));
  if (!isRecord(data) || !Array.isArray(data.results)) throw new Error("Paperless returned an invalid search response.");
  return { items: data.results.map(row => item(row, transport.baseUrl)), more: Boolean(data.next) };
}

export function readPaperlessFile(transport: PaperlessTransport, id: number, kind: "preview" | "original", signal?: AbortSignal) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Choose a Paperless document.");
  const suffix = kind === "original" ? "download/?original=true" : "preview/";
  return transport.request(`/api/documents/${id}/${suffix}`, { headers: { Accept: "*/*" }, signal });
}
