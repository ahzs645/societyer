import { useAction, useConvex, useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { readDocumentPreview, type PreviewDocument } from "../../../lib/documentPreview";
import { browserPaperlessTransport, readBrowserPaperlessToken } from "../../../lib/paperlessBrowser";
import { paperlessDocumentTextWith } from "../../../../shared/paperless/client";
import { receiptTextFromBytes, browserCanRead } from "./receiptText";
import type { ReceiptReading } from "./types";

export type PaperlessConnectionInfo = { mode: "server" | "browser"; baseUrl?: string } | null;

/**
 * Reading receipts: the file's own text in this browser (a PDF's text layer,
 * an email's body), or Paperless's OCR text through the server (server mode)
 * or from this browser (browser mode). The server reads the text and records
 * what it found; files are never sent anywhere by this.
 */
export function useReceiptReading(societyId: string) {
  const convex = useConvex();
  const recordReading = useMutation(api.receiptCapture.recordReading);
  const addFromPaperlessMutation = useMutation(api.receiptCapture.addFromPaperless);
  const readFromPaperlessAction = useAction(api.receiptCaptureActions.readFromPaperless);
  const addFromPaperlessAction = useAction(api.receiptCaptureActions.addFromPaperless);
  const readWithAiAction = useAction(api.receiptCaptureActions.readWithAi);
  const getDownloadTarget = useAction(api.documentVersions.getDownloadTarget);

  /** A file just uploaded (still in memory). Null when the browser can't read text from it. */
  const readFile = async (documentId: string, file: File): Promise<ReceiptReading | null> => {
    if (!browserCanRead(file.name, file.type)) return null;
    const found = await receiptTextFromBytes(file.name, file.type, await file.arrayBuffer());
    if (!found) return null;
    return (await recordReading({ societyId, documentId, source: found.source, text: found.text, fileName: file.name })) as ReceiptReading;
  };

  /** A receipt already stored: fetch its bytes the way the preview does, then read them here. */
  const readStored = async (documentId: string): Promise<ReceiptReading | null> => {
    const row = (await convex.query(api.documents.get, { id: documentId })) as (PreviewDocument & { inCameraWithheld?: boolean }) | null;
    if (!row || row.inCameraWithheld) throw new Error("This file is unavailable or you don't have access to it.");
    let document: PreviewDocument = row;
    if (!row.latestVersionId) {
      const latest = (await convex.query(api.documentVersions.latest, { documentId })) as { _id: string; fileName?: string; mimeType?: string; sha256?: string; fileSizeBytes?: number } | null;
      if (latest) document = { ...row, latestVersionId: latest._id, fileName: latest.fileName, mimeType: latest.mimeType, sha256: latest.sha256, fileSizeBytes: latest.fileSizeBytes };
    }
    const name = document.fileName ?? document.title ?? "receipt";
    if (!browserCanRead(name, document.mimeType)) return null;
    const bytes = await readDocumentPreview(document, {
      getDownloadTarget: (args) => getDownloadTarget({ versionId: args.versionId as Id<"documentVersions"> }),
      getLegacyUrl: (storageId) => convex.query(api.files.getUrl, { storageId }),
    }, AbortSignal.timeout(60_000));
    const found = await receiptTextFromBytes(name, document.mimeType, bytes);
    if (!found) return null;
    return (await recordReading({ societyId, documentId, source: found.source, text: found.text, fileName: name })) as ReceiptReading;
  };

  /** Paperless OCR text for a receipt that is in the workspace's Paperless. */
  const readFromPaperless = async (documentId: string, target: { paperlessDocumentId: number; mode: "server" | "browser"; baseUrl?: string }): Promise<ReceiptReading> => {
    if (target.mode === "server") return (await readFromPaperlessAction({ societyId, documentId })) as ReceiptReading;
    if (!target.baseUrl) throw new Error("This workspace's Paperless has no address. Connect Paperless again.");
    const transport = browserPaperlessTransport({ societyId, baseUrl: target.baseUrl, token: readBrowserPaperlessToken(societyId, target.baseUrl) });
    const document = await paperlessDocumentTextWith(transport, target.paperlessDocumentId);
    if (!document.content.trim()) throw new Error("Paperless hasn't read any text from this document yet. Try again once it has finished processing.");
    return (await recordReading({ societyId, documentId, source: "paperless", text: document.content, fileName: document.fileName })) as ReceiptReading;
  };

  /** Add a Paperless document to the inbox by its number. */
  const addFromPaperless = async (paperlessDocumentId: number, connection: NonNullable<PaperlessConnectionInfo>) => {
    if (connection.mode === "server") return addFromPaperlessAction({ societyId, paperlessDocumentId });
    if (!connection.baseUrl) throw new Error("This workspace's Paperless has no address. Connect Paperless again.");
    const transport = browserPaperlessTransport({ societyId, baseUrl: connection.baseUrl, token: readBrowserPaperlessToken(societyId, connection.baseUrl) });
    const document = await paperlessDocumentTextWith(transport, paperlessDocumentId);
    return addFromPaperlessMutation({ societyId, paperlessDocumentId, title: document.title, fileName: document.fileName, text: document.content });
  };

  const readWithAi = async (documentId: string) => (await readWithAiAction({ societyId, documentId })) as ReceiptReading;

  const readLinked = async (documentId: string) => {
    const target = await convex.query(api.receiptCapture.paperlessTarget, { societyId, documentId });
    return target ? readFromPaperless(documentId, target) : null;
  };
  return { readFile, readStored, readFromPaperless, readLinked, addFromPaperless, readWithAi };
}
