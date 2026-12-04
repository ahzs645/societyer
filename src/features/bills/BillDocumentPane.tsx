import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { useAction, useConvex, useQuery } from "convex/react";
import { FileText } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { readDocumentPreview, type PreviewDocument } from "../../lib/documentPreview";
import { useMediaQuery } from "../../lib/useSheetDrag";

const PreviewPane = lazy(() => import("../../components/DocumentPreviewPane").then((module) => ({ default: module.DocumentPreviewPane })));

type LatestVersion = { _id: string; fileName?: string; mimeType?: string; sha256?: string; fileSizeBytes?: number } | null;

/** The current file's SHA-256 for a document, once known (undefined while loading or without a stored file). */
export function useDocumentSha256(documentId: string | undefined): string | undefined {
  const latest = useQuery(api.documentVersions.latest, documentId ? { documentId: documentId as Id<"documents"> } : "skip") as LatestVersion | undefined;
  return latest?.sha256 ?? undefined;
}

/** The file just uploaded, shown from memory (the stored copy may not be readable back yet, or at all in the demo). */
function LocalPreview({ documentId, file }: { documentId: string; file: File }) {
  const loadBytes = useCallback(() => file.arrayBuffer(), [file]);
  return (
    <Suspense fallback={<p className="muted bill-editor__doc-status" role="status">Loading the viewer…</p>}>
      <PreviewPane document={{ _id: documentId, fileName: file.name, mimeType: file.type || undefined }} fallbackUrl={null} hasAnyFile loadBytes={loadBytes} />
    </Suspense>
  );
}

function Preview({ documentId, file }: { documentId: string; file?: File }) {
  if (file) return <LocalPreview documentId={documentId} file={file} />;
  return <StoredPreview documentId={documentId} />;
}

function StoredPreview({ documentId }: { documentId: string }) {
  const convex = useConvex();
  const getDownloadTarget = useAction(api.documentVersions.getDownloadTarget);
  const row = useQuery(api.documents.get, { id: documentId as Id<"documents"> }) as (PreviewDocument & { inCameraWithheld?: boolean }) | null | undefined;
  const latest = useQuery(api.documentVersions.latest, row && !row.latestVersionId ? { documentId: documentId as Id<"documents"> } : "skip") as LatestVersion | undefined;
  const document = useMemo<PreviewDocument | null>(() => {
    if (!row || row.inCameraWithheld) return null;
    return latest ? { ...row, latestVersionId: latest._id, fileName: latest.fileName, mimeType: latest.mimeType, sha256: latest.sha256, fileSizeBytes: latest.fileSizeBytes } : row;
  }, [row, latest]);
  const loadBytes = useCallback((signal: AbortSignal) => readDocumentPreview(document!, {
    getDownloadTarget: (args) => getDownloadTarget({ versionId: args.versionId as Id<"documentVersions"> }),
    getLegacyUrl: (storageId) => convex.query(api.files.getUrl, { storageId }),
  }, signal), [document, getDownloadTarget, convex]);
  if (row === undefined || (row && !row.latestVersionId && latest === undefined)) return <p className="muted bill-editor__doc-status" role="status">Loading the bill…</p>;
  if (!document) return <p className="muted bill-editor__doc-status">This file is unavailable or you don't have access to it.</p>;
  return (
    <Suspense fallback={<p className="muted bill-editor__doc-status" role="status">Loading the viewer…</p>}>
      <PreviewPane document={{ _id: document._id, fileName: document.fileName, mimeType: document.mimeType, sha256: document.sha256, latestVersionId: document.latestVersionId }} fallbackUrl={null} hasAnyFile loadBytes={loadBytes} />
    </Suspense>
  );
}

/**
 * The bill's file beside the form on a wide screen, so each value can be
 * checked against the page; above the form on narrower screens, folded
 * away until opened so the form stays in reach.
 */
export function BillDocumentPane({ documentId, title, file }: { documentId: string; title?: string; file?: File }) {
  const wide = useMediaQuery("(min-width: 1100px)");
  const [open, setOpen] = useState(false);
  if (wide) {
    return (
      <aside className="bill-editor__doc" aria-label="Bill document">
        <Preview documentId={documentId} file={file} />
      </aside>
    );
  }
  return (
    <details className="bill-editor__doc bill-editor__doc--folded" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="bill-editor__doc-summary">
        <FileText size={14} aria-hidden="true" /> <span>Show the bill{title ? `: ${title}` : ""}</span>
      </summary>
      {/* Only fetched once opened, so a phone doesn't download the file to show a form. */}
      {open && <div className="bill-editor__doc-body"><Preview documentId={documentId} file={file} /></div>}
    </details>
  );
}
