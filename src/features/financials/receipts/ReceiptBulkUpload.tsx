import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { Camera, Inbox } from "lucide-react";
import { api } from "@/lib/convexApi";
import { FileDropZone, type FileRejection } from "../../../components/FileDropZone";
import { useToast } from "../../../components/Toast";
import { usePermissions } from "../../../hooks/usePermissions";
import { useCreateReceiptDocument } from "./useCreateReceiptDocument";
import { useReceiptReading } from "./useReceiptReading";
import { pluralize } from "../../../lib/format";
import { parseReceiptFilename, type ReceiptPrefill } from "../../../../shared/receiptMatching";
import { errorMessage } from "../banking/types";

const ACCEPT = "image/*,application/pdf,.heic,.heif,.eml,message/rfc822";
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 50;

/**
 * Drop several receipt files at once (or, on a phone, take a photo). Each
 * becomes a Receipt document (the same upload path as Documents) and an inbox
 * item, with the merchant, amount and date prefilled from its file name, then
 * from the file itself: a PDF's text or an email's body is read here in the
 * browser and the details filled in (nothing is sent anywhere else).
 */
export function ReceiptBulkUpload({ societyId, canWrite }: { societyId: string; canWrite: boolean }) {
  const permissions = usePermissions();
  const receiptUpload = useCreateReceiptDocument(societyId);
  const addToInbox = useMutation(api.receiptInbox.add);
  const reader = useReceiptReading(societyId);
  const cameraInput = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canLink = canWrite && permissions.loaded && permissions.can("documents:write");
  const canUpload = canLink && receiptUpload.canUpload;
  const maxBytes = Math.min(MAX_BYTES, receiptUpload.maxBytes);

  const upload = async (files: File[]) => {
    if (!canUpload || busy || !files.length) return;
    const batch = files.slice(0, MAX_FILES);
    setError(null);
    const items: Array<{ documentId: string; fileName: string } & ReceiptPrefill> = [];
    const uploaded: Array<{ documentId: string; file: File }> = [];
    const failed: string[] = [];
    for (const [index, original] of batch.entries()) {
      setBusy(`Uploading ${index + 1} of ${batch.length}…`);
      try {
        const prefill = /\.eml$/i.test(original.name) || original.type === "message/rfc822" ? {} : parseReceiptFilename(original.name);
        const title = prefill.merchant ? `Receipt: ${prefill.merchant}${prefill.date ? ` (${prefill.date})` : ""}` : `Receipt: ${original.name}`;
        const documentId = await receiptUpload.createReceipt(original, title, ["receipt", "inbox"], 7);
        items.push({ documentId, fileName: original.name, ...prefill });
        uploaded.push({ documentId, file: original });
      } catch (err: unknown) {
        failed.push(`${original.name}: ${errorMessage(err) ?? "upload failed"}`);
      }
    }
    try {
      if (items.length) {
        const result = await addToInbox({ societyId, items });
        // Read each file's text (PDF text layer, email body) to fill in its details. A file
        // without text (a photo, a scan) keeps what its name said; Paperless can read those.
        let read = 0;
        for (const [index, entry] of uploaded.entries()) {
          setBusy(`Reading ${index + 1} of ${uploaded.length}…`);
          try {
            if (await reader.readFile(entry.documentId, entry.file)) read += 1;
          } catch {
            // Reading is a convenience; the receipt is already in the inbox.
          }
        }
        toast.success(
          `${pluralize(result.added, "receipt")} added to the inbox`,
          [read ? `Details read from ${pluralize(read, "file")}. Check them before matching.` : "", files.length > MAX_FILES ? `Only the first ${MAX_FILES} files were uploaded.` : ""].filter(Boolean).join(" ") || undefined,
        );
      }
      if (failed.length) setError(failed.join(" "));
    } catch (err: unknown) {
      setError(errorMessage(err) ?? "The receipts could not be added to the inbox.");
    } finally {
      setBusy(null);
    }
  };

  const onReject = (rejections: FileRejection[]) => {
    setError(rejections.map((rejection) => `${rejection.file.name}: ${rejection.reason === "size" ? "over the upload limit" : "choose a PDF, image or .eml email"}`).join(" "));
  };

  const hint = !canLink
    ? "Adding receipts needs finance and document edit access."
    : !canUpload
      ? "Choose an existing receipt from Paperless."
      : receiptUpload.destination === "paperless"
        ? "Paperless stores each original. Check the extracted details before matching."
        : "Add up to 50 PDFs, photos or .eml emails. Check the extracted details before matching.";

  return (
    <div className="receipt-upload">
      <FileDropZone
        className="receipt-inbox__drop"
        ariaLabel="Upload receipts"
        icon={<Inbox size={16} />}
        title="Drop receipts here"
        touchTitle="Add receipts"
        chooseLabel={receiptUpload.destination === "paperless" ? receiptUpload.chooseLabel : "Choose files"}
        busyLabel={busy ?? "Uploading…"}
        hint={hint}
        touchHint={canUpload ? "Photos, PDFs or .eml emails, up to 50 at a time." : undefined}
        accept={ACCEPT}
        maxBytes={maxBytes}
        multiple
        disabled={!canLink}
        deviceDisabled={!canUpload}
        busy={Boolean(busy)}
        error={error}
        onPaperlessLinks={async selections => {
          if (selections.length > MAX_FILES) throw new Error(`Choose up to ${MAX_FILES} receipts at a time.`);
          const items: Array<{ documentId: string; fileName: string } & ReceiptPrefill> = [];
          for (const item of selections) {
            const documentId = await item.link({ category: "Receipt", tags: ["receipt", "inbox", "paperless-import", `paperless:${item.id}`], retentionYears: 7 });
            items.push({ documentId, fileName: item.fileName, ...parseReceiptFilename(item.fileName) });
          }
          const result = await addToInbox({ societyId, items });
          for (const { documentId } of items) await reader.readLinked(documentId).catch(() => null);
          toast.success(`${pluralize(result.added, "receipt")} added to the inbox`);
        }}
        onFiles={(files) => upload(files)}
        onReject={onReject}
      />
      {/* Phones: open the camera straight away. */}
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        const oversized = files.filter((file) => file.size > maxBytes);
        if (oversized.length) {
          onReject(oversized.map((file) => ({ file, reason: "size", message: "over the upload limit" })));
        } else if (files.length) {
          void upload(files);
        }
      }} />
      <button type="button" className="btn btn--sm receipt-upload__camera" disabled={!canUpload || Boolean(busy)} onClick={() => cameraInput.current?.click()}>
        <Camera size={14} aria-hidden="true" /> Take a photo
      </button>
    </div>
  );
}
