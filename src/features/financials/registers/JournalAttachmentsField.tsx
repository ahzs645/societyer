import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAction, useMutation, useQuery } from "convex/react";
import { FileText, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Field } from "../../../components/ui";
import { FileDropZone } from "../../../components/FileDropZone";
import { Select } from "../../../components/Select";
import { usePermissions } from "../../../hooks/usePermissions";
import { useWorkspaceStoragePolicy } from "../../../hooks/useWorkspaceStoragePolicy";
import { uploadDocumentVersion } from "../../../lib/documentVersionUpload";

const ACCEPT = "image/*,application/pdf,.heic,.heif,.csv,.xlsx,.xls,.doc,.docx";
const MAX_BYTES = 25 * 1024 * 1024;
const NONE = "";

type DocumentSummary = { _id: string; title?: string | null; fileName?: string | null };

/** Titles of documents by id, for the entry view and the editor. */
export function useDocumentTitles(societyId: Id<"societies"> | undefined) {
  const documents = useQuery(api.documents.listSummaries, societyId ? { societyId } : "skip") as DocumentSummary[] | undefined;
  return useMemo(() => ({
    documents: documents ?? [],
    loaded: documents !== undefined,
    titleOf: (id: string) => {
      const document = documents?.find((row) => String(row._id) === id);
      return document ? document.title || document.fileName || "Untitled document" : undefined;
    },
  }), [documents]);
}

/** The attached documents as links to Documents. */
export function JournalAttachmentList({ ids, titleOf, onRemove }: { ids: string[]; titleOf: (id: string) => string | undefined; onRemove?: (id: string) => void }) {
  if (!ids.length) return null;
  return (
    <ul className="books-register__attachments">
      {ids.map((id) => (
        <li key={id}>
          <FileText size={14} aria-hidden="true" />
          <Link to={`/app/documents/${encodeURIComponent(id)}`}>{titleOf(id) ?? "Document you can't open"}</Link>
          {onRemove && (
            <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label={`Remove ${titleOf(id) ?? "this document"}`} onClick={() => onRemove(id)}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Support for a journal entry: link documents already in Documents, or upload
 * a file (saved to Documents and linked). Removing one only unlinks it.
 */
export function JournalAttachmentsField({ societyId, value, onChange, disabled, memo }: {
  societyId: Id<"societies">;
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** Names an uploaded file ("Journal entry: {memo}"). */
  memo?: string;
}) {
  const { documents, titleOf } = useDocumentTitles(societyId);
  const permissions = usePermissions();
  const storagePolicy = useWorkspaceStoragePolicy();
  const createDocument = useMutation(api.documents.create);
  const createDemoVersion = useMutation(api.documentVersions.createDemoVersion);
  const beginUpload = useAction(api.documentVersions.beginUpload);
  const completeUpload = useAction(api.documentVersions.completeUpload);
  const recordUploadedVersion = useMutation(api.documentVersions.recordUploadedVersion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canUpload = permissions.loaded && permissions.can("documents:write") && storagePolicy.documentVersions;
  const options = useMemo(
    () => documents.filter((document) => !value.includes(String(document._id))).map((document) => ({ value: String(document._id), label: document.title || document.fileName || "Untitled document" })),
    [documents, value],
  );

  const upload = async (file: File | undefined) => {
    if (!file || busy || !canUpload) return;
    setBusy(true);
    setError(null);
    try {
      const title = memo?.trim() ? `Journal entry: ${memo.trim()}` : file.name;
      const documentId: string = await createDocument({ societyId, title, category: "Other", fileName: file.name, mimeType: file.type || undefined, tags: ["journal-entry"], retentionYears: 7 });
      await uploadDocumentVersion({ societyId, documentId, file, createDemoVersion, beginUpload, recordUploadedVersion, completeUpload });
      onChange([...value, documentId]);
    } catch (cause: unknown) {
      setError(cause instanceof Error && cause.message ? cause.message : "The file could not be uploaded.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Field label="Attachments" hint="Support for the entry, such as an invoice, a calculation or the auditor's note. Saved in Documents.">
      <JournalAttachmentList ids={value} titleOf={titleOf} onRemove={disabled ? undefined : (id) => onChange(value.filter((other) => other !== id))} />
      {!disabled && options.length > 0 && (
        <Select value={NONE} searchable placeholder="Link a document" aria-label="Link a document" onChange={(next) => next && onChange([...value, next])} options={options} />
      )}
      {!disabled && (
        <FileDropZone
          className="receipt-drop"
          ariaLabel="Attachment upload"
          title="Drop a file to attach"
          touchTitle="Attach a photo or file"
          chooseLabel="Choose file"
          busyLabel="Uploading…"
          hint={canUpload ? "PDF, photo or spreadsheet, up to 25 MB." : "Uploading needs document edit access."}
          accept={ACCEPT}
          maxBytes={MAX_BYTES}
          disabled={!canUpload}
          busy={busy}
          error={error}
          onFiles={(files) => void upload(files[0])}
          onReject={() => setError("That file is too large or of a type that can't be attached.")}
        />
      )}
    </Field>
  );
}
