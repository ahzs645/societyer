import { filenameFromDisposition } from "../../../shared/paperless/client";
import { readPaperlessFile, searchPaperlessPage, type PaperlessItem, type PaperlessPage } from "../../../shared/paperless/picker";
import { readPreviewResponse, readSizedResponse } from "../../lib/filePreviewBytes";
import { authenticatedFetch } from "../../lib/authToken";
import { convexAuthSiteUrl } from "../../lib/convexSite";
import { browserPaperlessTransport, type BrowserPaperless } from "../../lib/paperlessBrowser";

export function pickerClient(workspace: { societyId: string; actingUserId: string; connectionDate: string }, browser: BrowserPaperless | null) {
  async function server(body: Record<string, unknown>, signal: AbortSignal) {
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
  return {
    async search(search: string, page: number, signal: AbortSignal): Promise<PaperlessPage> {
      if (browser) return searchPaperlessPage(browserPaperlessTransport(browser), search, page, signal);
      return (await server({ kind: "search", search, page }, signal)).json();
    },
    async preview(id: number, signal: AbortSignal) {
      const response = await bytes(id, "preview", signal);
      const buffer = await readPreviewResponse(response, signal);
      return new Blob([buffer], { type: response.headers.get("Content-Type") || "" });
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
