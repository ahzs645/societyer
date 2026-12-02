import { useEffect, useMemo, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { PaperlessLinkButton, type ChoosePaperlessLinks } from "../paperless/PaperlessPickerContext";
import { DatePicker } from "../../components/DatePicker";
import { FileDropZone, type FileRejection } from "../../components/FileDropZone";
import { Select } from "../../components/Select";
import { Banner, Drawer, Field } from "../../components/ui";
import { usePermissions } from "../../hooks/usePermissions";
import { uploadDocumentVersion } from "../../lib/documentVersionUpload";
import { useWorkspaceStoragePolicy } from "../../hooks/useWorkspaceStoragePolicy";

const MAX_BYTES = 25 * 1024 * 1024;

export type CertificateValues = {
  certificateDocumentId: string;
  incorporationNumber: string;
  certificateDate: string;
  certificateReference?: string;
};

/**
 * Record the certificate of incorporation: pick an uploaded document (or
 * upload the scan here), then the number and date printed on it.
 */
export function RecordCertificateDrawer({
  open,
  society,
  corporation,
  today,
  onClose,
  onSave,
}: {
  open: boolean;
  society: any;
  corporation: boolean;
  today: string;
  onClose: () => void;
  onSave: (values: CertificateValues) => Promise<void>;
}) {
  const { can, loaded } = usePermissions();
  const storagePolicy = useWorkspaceStoragePolicy();
  const canReadDocuments = loaded && can("documents:read");
  const canUpload = loaded && can("documents:write") && storagePolicy.documentVersions;
  const documents = useQuery(api.documents.listSummaries, open && canReadDocuments ? { societyId: society._id } : "skip") as any[] | undefined;
  const createDocument = useMutation(api.documents.create);
  const createDemoVersion = useMutation(api.documentVersions.createDemoVersion);
  const beginUpload = useAction(api.documentVersions.beginUpload);
  const completeUpload = useAction(api.documentVersions.completeUpload);
  const recordUploadedVersion = useMutation(api.documentVersions.recordUploadedVersion);
  // Pasting a scan works anywhere in the drawer, not only on the zone.
  const formRef = useRef<HTMLFormElement>(null);

  const [documentId, setDocumentId] = useState("");
  const [number, setNumber] = useState("");
  const [date, setDate] = useState("");
  const [reference, setReference] = useState("");
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [addedDocument, setAddedDocument] = useState<{ id: string; title: string; url?: string; fileName?: string } | null>(null);
  const [changingCertificate, setChangingCertificate] = useState(false);

  const initializedFor = useRef<string>();
  useEffect(() => {
    if (!open) { initializedFor.current = undefined; return; }
    if (initializedFor.current === society._id) return;
    initializedFor.current = society._id;
    setDocumentId(society?.certificateEvidenceDocumentId ?? "");
    setNumber(society?.incorporationNumber ?? "");
    setDate(society?.certificateDate ?? "");
    setReference(society?.certificateReference ?? "");
    setErrors({});
    setSaving(false);
    setAddedDocument(null);
    setChangingCertificate(false);
  }, [open, society]);

  const options = useMemo(() => {
    const rows = [...(documents ?? [])];
    // Likely certificates first, then the most recent.
    rows.sort((a, b) => Number(/certificate/i.test(b.title ?? "")) - Number(/certificate/i.test(a.title ?? "")));
    const list = rows.map((row) => ({ value: String(row._id), label: row.title || "Untitled document" }));
    if (addedDocument && !list.some((row) => row.value === addedDocument.id)) list.unshift({ value: addedDocument.id, label: addedDocument.title });
    return list;
  }, [documents, addedDocument]);

  const upload = async (file: File | undefined) => {
    if (!file || !canUpload) return;
    if (file.size > MAX_BYTES) { setErrors({ upload: "That file is over 25 MB. Upload a smaller scan." }); return; }
    setUploading(true);
    setErrors({});
    try {
      const title = `Certificate of incorporation: ${society.name}`;
      const id: string = await createDocument({
        societyId: society._id,
        title,
        category: "Certificate",
        fileName: file.name,
        mimeType: file.type || undefined,
        tags: ["certificate", "incorporation"],
      });
      await uploadDocumentVersion({ societyId: society._id, documentId: id, file, createDemoVersion, beginUpload, recordUploadedVersion, completeUpload });
      setAddedDocument({ id: String(id), title, fileName: file.name });
      setChangingCertificate(false);
      setDocumentId(String(id));
    } catch (err: any) {
      setErrors({ upload: err?.message ?? "The certificate couldn't be uploaded." });
    } finally {
      setUploading(false);
    }
  };

  const linkCertificate: ChoosePaperlessLinks = async ([item]) => {
    const id = await item.link({ category: "CertificateOfIncorporation", tags: ["certificate", "incorporation"] });
    setAddedDocument({ id, title: item.title, url: item.url });
    setChangingCertificate(false);
    setDocumentId(id);
    setErrors({});
  };

  const onReject = ([first]: FileRejection[]) => {
    if (!first) return;
    setErrors({
      upload: first.reason === "size"
        ? "That file is over 25 MB. Upload a smaller scan."
        : "That file type isn't supported. Upload a PDF or a photo of the certificate.",
    });
  };

  const selectedDocument = documents?.find(row => row._id === documentId);
  const added = addedDocument?.id === documentId ? addedDocument : null;
  const paperlessUrl = added?.url ?? (selectedDocument?.paperlessDocumentId ? selectedDocument.url : undefined);
  const attachmentLabel = paperlessUrl ? "Certificate linked from Paperless" : added?.fileName ? "Certificate uploaded" : "Certificate selected from Documents";
  const attachmentName = added?.fileName ?? added?.title ?? selectedDocument?.title;
  const showChoices = !documentId || changingCertificate;

  const numberLabel = corporation ? "Corporation number" : "Society number";
  const save = async () => {
    if (saving || uploading || changingCertificate) return;
    const next: Record<string, string> = {};
    if (!documentId) next.document = "Choose or upload the certificate.";
    if (!number.trim()) next.number = `Enter the ${numberLabel.toLowerCase()} shown on the certificate.`;
    if (!date) next.date = "Enter the date on the certificate.";
    else if (date > today) next.date = "The certificate date can't be in the future.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      await onSave({ certificateDocumentId: documentId, incorporationNumber: number.trim(), certificateDate: date, certificateReference: reference.trim() || undefined });
    } catch (err: any) {
      setErrors({ form: err?.message ?? "The certificate couldn't be recorded." });
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Record your certificate"
      className="setup-sheet"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--accent" disabled={saving || uploading || changingCertificate} onClick={save}>
            {saving ? "Saving…" : "Record certificate"}
          </button>
        </>
      }
    >
      <form ref={formRef} className="setup-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <p className="setup-form__lead">
          Your {corporation ? "corporation" : "society"} exists from the date on the certificate. Recording it marks the {corporation ? "corporation" : "society"} as incorporated and active, and starts its deadlines from that date.
        </p>
        {showChoices ? (
          <>
            <Field label="Certificate" required error={errors.document} hint={canReadDocuments ? undefined : "You need access to Documents to choose the certificate."}>
              <Select
                value={documentId}
                onChange={(value) => { setDocumentId(value); setChangingCertificate(false); setErrors((prev) => ({ ...prev, document: "", upload: "" })); }}
                options={options}
                placeholder={documents === undefined && canReadDocuments ? "Loading documents…" : "Choose a certificate document"}
                searchable={options.length > 8}
                disabled={!canReadDocuments || uploading}
              />
            </Field>
            {canUpload ? (
              <FileDropZone
                className="setup-upload"
                ariaLabel="Certificate upload"
                title="Drop the certificate here"
                touchTitle="Upload the certificate"
                chooseLabel="Choose file"
                busy={uploading}
                busyLabel="Uploading…"
                hint="Drop or paste a PDF or photo up to 25 MB, or link the original in Paperless."
                accept="application/pdf,image/*"
                maxBytes={MAX_BYTES}
                // Upload problems, rejected drops included, live in errors.upload; ""
                // keeps the zone's own rejection line from doubling them up.
                error={errors.upload ?? ""}
                pasteTargetRef={formRef}
                onPaperlessLinks={linkCertificate}
                onFiles={(files) => upload(files[0])}
                onReject={onReject}
              />
            ) : loaded && can("documents:write") && (
              <PaperlessLinkButton accept="application/pdf,image/*" onPaperlessLinks={linkCertificate} />
            )}
            {changingCertificate && (
              <button type="button" className="btn btn--sm setup-certificate-action" disabled={uploading} onClick={() => setChangingCertificate(false)}>Keep current certificate</button>
            )}
          </>
        ) : (
          <Banner tone="success" title={attachmentLabel}>
            {attachmentName && <div>{attachmentName}</div>}
            <div className="setup-certificate-actions">
              {paperlessUrl && /^https?:\/\//i.test(paperlessUrl) && <a href={paperlessUrl} target="_blank" rel="noopener noreferrer">Open in Paperless</a>}
              <button type="button" className="btn btn--sm" disabled={saving} onClick={() => { setErrors((prev) => ({ ...prev, upload: "" })); setChangingCertificate(true); }}>Change certificate</button>
            </div>
          </Banner>
        )}
        <Field label={numberLabel} required error={errors.number}>
          <input className="input" value={number} maxLength={40} autoComplete="off" onChange={(event) => { setNumber(event.target.value); setErrors((prev) => ({ ...prev, number: "" })); }} />
        </Field>
        <Field label="Date on the certificate" required error={errors.date}>
          <DatePicker value={date} max={today} onChange={(value) => { setDate(value); setErrors((prev) => ({ ...prev, date: "" })); }} />
        </Field>
        <Field label="Certificate reference" hint="Optional. If you leave it empty, the number above is used.">
          <input className="input" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} />
        </Field>
        {errors.form && <p className="field__error" role="alert">{errors.form}</p>}
      </form>
    </Drawer>
  );
}
