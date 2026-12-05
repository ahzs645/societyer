import { useState } from "react";
import { FileDropZone, type FileRejection } from "../../components/FileDropZone";
import { usePermissions } from "../../hooks/usePermissions";
import { useDocumentUpload } from "../../hooks/useDocumentUpload";
import { useSociety } from "../../hooks/useSociety";

const ACCEPT = "image/*,application/pdf,.heic,.heif";
const MAX_BYTES = 25 * 1024 * 1024;

/** Whether this person can upload a bill file in this workspace. */
export function useCanUploadBill() {
  const societyId = useSociety()?._id;
  return useDocumentUpload(societyId).canUpload;
}

/**
 * Creates a Bill document from a file (the same upload path as Documents) and
 * returns its id. Shared by the drop zone and the "Upload bill" quick action.
 */
export function useUploadBillDocument(societyId: string) {
  const documentUpload = useDocumentUpload(societyId);
  return async (file: File, label?: string) => {
    const title = label?.trim() ? `Bill: ${label.trim()}` : file.name;
    const documentId = await documentUpload.upload(file, {
      title, category: "Bill", tags: ["bill", "accounts-payable"], retentionYears: 7,
    });
    return { documentId, title };
  };
}

export function rejectionMessage([first]: FileRejection[]) {
  if (!first) return null;
  return first.reason === "size"
    ? "That file exceeds the upload limit. Choose a smaller scan or PDF."
    : "That file type isn't supported. Upload a PDF or a photo of the bill.";
}

/** Drop, paste or choose the bill file; hands the new document id to the caller to link. */
export function BillDocumentDropZone({
  societyId,
  label,
  onUploaded,
  disabled,
}: {
  societyId: string;
  /** Names the document ("Bill: {vendor} {number}"). */
  label?: string;
  onUploaded: (documentId: string, title: string) => void | Promise<void>;
  disabled?: boolean;
}) {
  const permissions = usePermissions();
  const documentUpload = useDocumentUpload(societyId);
  const canUpload = documentUpload.canUpload;
  const upload = useUploadBillDocument(societyId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onFile = async (file: File | undefined) => {
    if (!file || disabled || busy || !canUpload) return;
    setError(null);
    setBusy(true);
    try {
      const { documentId, title } = await upload(file, label);
      await onUploaded(documentId, title);
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : "The bill could not be uploaded.");
    } finally {
      setBusy(false);
    }
  };

  const hint = !permissions.loaded
    ? ""
    : !canUpload
      ? "Choose an existing Paperless document when device upload is unavailable."
      : !permissions.can("documents:write")
        ? "Uploading bills needs document edit access."
        : "PDF or photo, up to 25 MB. It's saved to Documents as a bill.";

  return (
    <FileDropZone
      className="receipt-drop"
      ariaLabel="Bill upload"
      title="Drop the bill here"
      touchTitle="Add a bill photo or PDF"
      chooseLabel={documentUpload.chooseLabel}
      busyLabel="Uploading bill…"
      hint={hint}
      accept={ACCEPT}
      maxBytes={Math.min(MAX_BYTES, documentUpload.maxBytes)}
      disabled={disabled || !permissions.loaded || !permissions.can("documents:write")}
      deviceDisabled={!canUpload}
      busy={busy}
      error={error}
      onPaperlessLinks={async ([item]) => {
        const title = label?.trim() ? `Bill: ${label.trim()}` : item.title;
        const id = await item.link({ title, category: "Bill", tags: ["bill", "accounts-payable"], retentionYears: 7 });
        await onUploaded(id, title);
        setError(null);
      }}
      onFiles={(files) => onFile(files[0])}
      onReject={(rejections) => setError(rejectionMessage(rejections))}
    />
  );
}
