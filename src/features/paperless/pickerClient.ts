import { filenameFromDisposition, paperlessTaskWith, uploadToPaperlessWith } from "../../../shared/paperless/client";
import { readPaperlessFile, searchPaperlessPage, type PaperlessItem, type PaperlessPage } from "../../../shared/paperless/picker";
import { PAPERLESS_UPLOAD_BYTES, validatePaperlessOriginal } from "../../../shared/paperless/originalUpload";
import { MAX_DOCUMENT_UPLOAD_BYTES } from "../../../shared/storage/uploadVerification";
import { readPreviewResponse, readSizedResponse } from "../../lib/filePreviewBytes";
import { authenticatedFetch } from "../../lib/authToken";
import { convexAuthSiteUrl } from "../../lib/convexSite";
import { browserPaperlessTransport, type BrowserPaperless } from "../../lib/paperlessBrowser";
import { hashBytes } from "../../lib/workspaceArchive";

export type PaperlessLinkFields = { category: string; tags: string[]; title?: string; retentionYears?: number; committeeId?: string; librarySection?: string; meetingId?: string; agendaItemId?: string };
export type PaperlessSelection = PaperlessItem & { link: (fields: PaperlessLinkFields) => Promise<string> };

export function pickerClient(workspace: { societyId: string; actingUserId: string; connectionDate: string }, browser: BrowserPaperless | null, createDocument: (args: any) => Promise<string>) {
  const uploadTasks = new Map<string, Promise<string>>();
  const maxUploadBytes = browser ? MAX_DOCUMENT_UPLOAD_BYTES : PAPERLESS_UPLOAD_BYTES;
  async function server(body: Record<string, unknown>, signal?: AbortSignal) {
    const response = await authenticatedFetch(`${convexAuthSiteUrl()}/paperless/picker`, {
      method: "POST", signal, redirect: "error", cache: "no-store", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...workspace, ...body }),
    });
    if (!response.ok) throw new Error((await response.text()).slice(0, 350) || "Paperless couldn't be reached.");
    return response;
  }
  function bytes(id: number, kind: "original" | "preview", signal: AbortSignal) {
    return browser ? readPaperlessFile(browserPaperlessTransport(browser), id, kind, signal) : server({ id, kind }, signal);
  }
  async function search(search: string, page: number, signal?: AbortSignal): Promise<PaperlessPage> {
    if (browser) return searchPaperlessPage(browserPaperlessTransport(browser), search, page, signal);
    return (await server({ kind: "search", search, page }, signal)).json();
  }
  function selection(item: PaperlessItem): PaperlessSelection {
    return { ...item, async link(fields) {
      if (!browser) return (await (await server({ kind: "link", id: item.id, fields })).json()).documentId;
      const { items: [current] } = await search(String(item.id), 1);
      if (current?.id !== item.id || current.url !== item.url) throw new Error("Choose the Paperless document again.");
      return createDocument({ ...fields, societyId: workspace.societyId, title: fields.title || current.title,
        fileName: current.fileName, mimeType: current.mimeType, url: current.url, paperlessSelection: { id: item.id, connectionDate: workspace.connectionDate } });
    } };
  }
  async function queue(file: File, title: string): Promise<string> {
    if (browser) return (await uploadToPaperlessWith(browserPaperlessTransport(browser), {
      blob: file, fileName: file.name, title, tags: [], autoCreateTags: false,
    })).taskId;
    const form = new FormData();
    form.append("document", file);
    form.append("title", title);
    for (const [name, value] of Object.entries(workspace)) form.append(name, value);
    const response = await authenticatedFetch(`${convexAuthSiteUrl()}/paperless/picker/upload`, {
      method: "POST", redirect: "error", cache: "no-store", body: form,
    });
    if (!response.ok) throw new Error((await response.text()).slice(0, 350) || "Paperless couldn't accept the file.");
    return (await response.json()).taskId;
  }
  return {
    search,
    selection,
    maxUploadBytes,
    async preview(id: number, signal: AbortSignal) {
      const response = await bytes(id, "preview", signal);
      const buffer = await readPreviewResponse(response, signal);
      return new Blob([buffer], { type: response.headers.get("Content-Type") || "" });
    },
    async uploadOriginal(file: File, fields: PaperlessLinkFields): Promise<string> {
      const title = fields.title?.trim() || file.name;
      validatePaperlessOriginal(file, title, maxUploadBytes);
      const key = JSON.stringify([file.name, title, await hashBytes(new Uint8Array(await file.arrayBuffer()))]);
      let queued = uploadTasks.get(key);
      if (!queued) {
        queued = queue(file, title).catch(error => { uploadTasks.delete(key); throw error; });
        uploadTasks.set(key, queued);
      }
      const taskId = await queued;
      const end = Date.now() + 45_000;
      while (Date.now() < end) {
        const task: { status: string; documentId?: number } = await (browser
          ? paperlessTaskWith(browserPaperlessTransport(browser), taskId)
          : server({ kind: "uploadStatus", taskId }).then(response => response.json())
        ).catch(error => {
          if (error instanceof Error && error.message.includes("task is not available yet")) return { status: "queued" };
          throw error;
        });
        if (task.status === "failed") {
          uploadTasks.delete(key);
          throw new Error("Paperless couldn't process the file. Check its upload tasks for details or choose the existing original from Paperless.");
        }
        if (task.status === "complete" && task.documentId) {
          try {
            const { items: [item] } = await search(String(task.documentId), 1);
            if (item?.id !== task.documentId) throw new Error("Paperless returned a different document.");
            return await selection(item).link(fields);
          } catch (error) {
            throw new Error(`Paperless saved document #${task.documentId}, but Societyer could not link it: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
      throw new Error("Paperless is still processing the original. Retry the same file to check its progress, or use Choose from Paperless once it appears.");
    },
    async original(item: PaperlessItem, signal: AbortSignal, checkSize?: (bytes: number) => void) {
      const response = await bytes(item.id, "original", signal);
      const data = checkSize ? await readSizedResponse(response, signal, checkSize) : await response.blob();
      const name = filenameFromDisposition(response.headers.get("content-disposition")) || item.fileName;
      return new File([data], name.split(/[\\/]/).pop() || item.fileName, { type: response.headers.get("Content-Type")?.split(";")[0] });
    },
  };
}
export type PickerClient = ReturnType<typeof pickerClient>;
