import { useState } from "react";
import { FileDropZone, type FileRejection } from "../../../components/FileDropZone";
import { usePermissions } from "../../../hooks/usePermissions";
import { useCreateReceiptDocument } from "../receipts/useCreateReceiptDocument";

const ACCEPT = "image/*,application/pdf,.heic,.heif,.eml,message/rfc822";
const MAX_BYTES = 25 * 1024 * 1024;

/**
 * Drop, paste or choose a receipt file: creates a Receipt document (the same
 * upload path as Documents), then hands its id to the caller to link to the claim.
 */
export function ReceiptDropZone({
  societyId,
  claimTitle,
  onUploaded,
  disabled,
}: {
  societyId: string;
  /** Names the receipt document ("Receipt: {claim}"). */
  claimTitle?: string;
  onUploaded: (documentId: string, title: string) => void | Promise<void>;
  disabled?: boolean;
}) {
  const permissions = usePermissions();
  const receiptUpload = useCreateReceiptDocument(societyId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canUpload = permissions.loaded && permissions.can("documents:write") && receiptUpload.canUpload;
  const off = disabled || busy || !permissions.loaded || !permissions.can("documents:write");

  const upload = async (original: File | undefined) => {
    if (!original || off || !canUpload) return;
    setError(null);
    setBusy(true);
    try {
      const title = claimTitle?.trim() ? `Receipt: ${claimTitle.trim()}` : original.name;
      const documentId = await receiptUpload.createReceipt(original, title, ["receipt", "expense-claim"], 7);
      await onUploaded(documentId, title);
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : "The receipt could not be uploaded.");
    } finally {
      setBusy(false);
    }
  };

  const onReject = ([first]: FileRejection[]) => {
    if (!first) return;
    setError(
      first.reason === "size"
        ? "That file exceeds the upload limit. Choose a smaller scan or photo."
        : "Upload a PDF, photo or .eml email receipt.",
    );
  };

  const hint = !permissions.loaded
    ? ""
    : !receiptUpload.canUpload
      ? "Device uploads are unavailable. Choose an existing receipt from Documents or Paperless."
      : !permissions.can("documents:write")
        ? "Uploading receipts needs document edit access."

      : receiptUpload.destination === "paperless"
        ? "Paperless stores the original and Societyer attaches its document link."
        : "PDF, photo or .eml email. You can also paste a screenshot.";

  return (
    <FileDropZone
      className="receipt-drop"
      ariaLabel="Receipt upload"
      title="Drop a receipt here"
      touchTitle="Add a receipt file or email"
      chooseLabel={receiptUpload.chooseLabel}
      busyLabel="Uploading receipt…"
      hint={hint}
      accept={ACCEPT}
      maxBytes={Math.min(MAX_BYTES, receiptUpload.maxBytes)}
      disabled={off}
      deviceDisabled={!canUpload}
      busy={busy}
      error={error}
      onPaperlessLinks={async ([item]) => {
        const title = claimTitle?.trim() ? `Receipt: ${claimTitle.trim()}` : item.title;
        const id = await item.link({ title, category: "Receipt", tags: ["receipt", "expense-claim", `paperless:${item.id}`], retentionYears: 7 });
        await onUploaded(id, title);
        setError(null);
      }}
      onFiles={(files) => upload(files[0])}
      onReject={onReject}
    />
  );
}
