import { useAction, useConvex } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { readDocumentPreview, type PreviewDocument } from "../../../lib/documentPreview";
import { useCreateReceiptDocument } from "../receipts/useCreateReceiptDocument";
import { isPdfFile } from "./statementPdfText";

/** A document in the library that looks like a bank or card statement PDF. */
export type StatementDocumentOption = { _id: string; title?: string; fileName?: string; mimeType?: string; category?: string; tags?: string[]; createdAtISO?: string };

export function isStatementDocument(doc: StatementDocumentOption): boolean {
  const name = doc.fileName ?? doc.title ?? "";
  if (!isPdfFile(name, doc.mimeType) && doc.mimeType) return false;
  const tags = (doc.tags ?? []).map((tag) => tag.toLowerCase().replace(/[^a-z]/g, ""));
  if (tags.some((tag) => tag === "bankstatement" || tag === "cardstatement" || tag === "statement")) return true;
  // Annual financial statements are not bank statements; "Operating chequing statement" or "Visa statement" is.
  return /\b(?:bank|card|chequing|checking|savings|visa|mastercard|amex|account|credit union)\b[^.]*\bstatement\b|\bstatement\b[^.]*\b(?:bank|card|chequing|visa)\b/i.test(`${doc.title ?? ""} ${doc.fileName ?? ""}`);
}

/**
 * Where a statement PDF comes from: a document already in Documents (its
 * bytes read the way the preview reads them, through the same access checks)
 * or a new upload, filed as a financial statement in the finance section so
 * finance seats can open it once the reconciliation cites it.
 */
export function useStatementPdfSource(societyId: string) {
  const convex = useConvex();
  const getDownloadTarget = useAction(api.documentVersions.getDownloadTarget);
  const { createReceipt: createDocument } = useCreateReceiptDocument(societyId);

  const readStored = async (documentId: string): Promise<{ bytes: ArrayBuffer; name: string }> => {
    const row = (await convex.query(api.documents.get, { id: documentId as Id<"documents"> })) as (PreviewDocument & { inCameraWithheld?: boolean; title?: string }) | null;
    if (!row || row.inCameraWithheld) throw new Error("This document is unavailable or you don't have access to it.");
    let document: PreviewDocument = row;
    if (!row.latestVersionId) {
      const latest = (await convex.query(api.documentVersions.latest, { documentId: documentId as Id<"documents"> })) as { _id: string; fileName?: string; mimeType?: string; sha256?: string; fileSizeBytes?: number } | null;
      if (latest) document = { ...row, latestVersionId: latest._id, fileName: latest.fileName, mimeType: latest.mimeType, sha256: latest.sha256, fileSizeBytes: latest.fileSizeBytes };
    }
    const name = document.fileName ?? row.title ?? "statement.pdf";
    if (!isPdfFile(name, document.mimeType)) throw new Error("This document isn't a PDF. Choose the statement's PDF.");
    const bytes = await readDocumentPreview(document, {
      getDownloadTarget: (args) => getDownloadTarget({ versionId: args.versionId as Id<"documentVersions"> }),
      getLegacyUrl: (storageId) => convex.query(api.files.getUrl, { storageId }),
    }, AbortSignal.timeout(60_000));
    return { bytes, name };
  };

  const upload = (file: File, title: string, kind: "bank" | "card") =>
    createDocument(file, title, kind === "card" ? ["finance", "statement", "card statement"] : ["finance", "bank statement"], 7, { category: "FinancialStatement", librarySection: "finance" });

  return { readStored, upload };
}
