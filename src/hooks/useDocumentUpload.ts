import { useContext } from "react";
import { useAction, useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../convex/_generated/dataModel";
import { MAX_DOCUMENT_UPLOAD_BYTES, validateUploadMetadata } from "../../shared/storage/uploadVerification";
import { PaperlessOriginalUploadContext } from "../features/paperless/PaperlessPickerContext";
import type { PaperlessLinkFields } from "../features/paperless/pickerClient";
import { isDemoMode } from "../lib/demoMode";
import { documentUploadDestination } from "../lib/documentUploadDestination";
import { uploadDocumentVersion } from "../lib/documentVersionUpload";
import { isLocalDataRuntime } from "../lib/staticRuntime";
import { useOptionalQuery } from "./useOptionalQuery";
import { usePermissions } from "./usePermissions";
import { useWorkspaceStoragePolicy } from "./useWorkspaceStoragePolicy";

export type OriginalDocumentFields = PaperlessLinkFields & { title: string };

/** Versions belong in the workspace's native or SharePoint version store. */
export function useDocumentVersionAvailability(societyId: string | undefined) {
  const policy = useWorkspaceStoragePolicy();
  const checkHosted = !isDemoMode() && !isLocalDataRuntime();
  const capabilities = useOptionalQuery(api.documentVersions.storageCapabilities,
    societyId && policy.documentVersions && checkHosted ? { societyId: societyId as Id<"societies"> } : "skip",
  ) as { deploymentConfigured: boolean } | undefined;
  const available = !policy.loaded ? undefined : !policy.documentVersions ? false
    : checkHosted ? capabilities?.deploymentConfigured : true;
  return { available, policy };
}

export function useUploadDocumentVersion() {
  const createDemoVersion = useMutation(api.documentVersions.createDemoVersion);
  const beginUpload = useAction(api.documentVersions.beginUpload);
  const completeUpload = useAction(api.documentVersions.completeUpload);
  const recordUploadedVersion = useMutation(api.documentVersions.recordUploadedVersion);
  return (fields: { societyId: string; documentId: string; file: File; changeNote?: string }) =>
    uploadDocumentVersion({ ...fields, createDemoVersion, beginUpload, recordUploadedVersion, completeUpload });
}

/** Common upload path for a new document's original file. */
export function useDocumentUpload(societyId: string | undefined, { preferNativeOriginal = false } = {}) {
  const { available, policy } = useDocumentVersionAvailability(societyId);
  const archive = useContext(PaperlessOriginalUploadContext);
  const permissions = usePermissions();
  const createDocument = useMutation(api.documents.create);
  const removeDocument = useMutation(api.documents.remove);
  const saveVersion = useUploadDocumentVersion();
  const generateUploadUrl = useMutation(api.files.generateUploadUrl);
  const attachUploadedFile = useMutation(api.files.attachUploadedFileToDocument);
  const sameWorkspace = Boolean(societyId && archive.societyId === societyId);
  const pendingArchive = sameWorkspace && archive.configured === undefined;
  const destination = available === false && pendingArchive && !(preferNativeOriginal && policy.nativeUploads && !policy.originalProvider)
    ? null : documentUploadDestination({
    versionStore: available,
    sharePoint: policy.versionProvider === "sharepoint",
    paperlessConfigured: sameWorkspace && archive.configured === true,
    nativeUploads: policy.nativeUploads && !isLocalDataRuntime() && !isDemoMode(),
    preferPaperless: policy.originalProvider === "paperless",
    preferNativeOriginal,
  });
  const toPaperless = destination === "paperless";
  const canUpload = Boolean(societyId && destination && permissions.loaded && permissions.can("documents:write") && (!toPaperless || (sameWorkspace && archive.client)));
  const maxBytes = toPaperless ? archive.client?.maxUploadBytes ?? MAX_DOCUMENT_UPLOAD_BYTES : MAX_DOCUMENT_UPLOAD_BYTES;
  const chooseLabel = toPaperless ? "Upload to Paperless" : "Choose file";

  async function upload(file: File, fields: OriginalDocumentFields): Promise<Id<"documents">> {
    if (!societyId || !canUpload) throw new Error(toPaperless
      ? "Connect to this workspace's Paperless archive or choose a document already in the archive."
      : "File upload is unavailable in this workspace.");
    if (toPaperless) return await archive.client!.uploadOriginal(file, fields) as Id<"documents">;
    validateUploadMetadata({ fileName: file.name, fileSizeBytes: file.size, mimeType: file.type });
    const workspace = societyId as Id<"societies">;
    const documentId = await createDocument({
      ...fields, societyId: workspace, fileName: file.name, mimeType: file.type || undefined,
    }) as Id<"documents">;
    try {
      if (destination === "workspace") {
        const url = await generateUploadUrl({ societyId: workspace, purpose: "document" });
        const response = await fetch(url, {
          method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file,
        });
        if (!response.ok) throw new Error(`The file upload failed (${response.status}).`);
        const { storageId } = await response.json() as { storageId: Id<"_storage"> };
        await attachUploadedFile({ documentId, storageId, fileName: file.name });
      } else await saveVersion({ societyId: workspace, documentId, file });
      return documentId;
    } catch (error) {
      try {
        await removeDocument({ id: documentId });
      } catch {
        throw new Error(`${error instanceof Error ? error.message : "Upload failed."} A document record remains without its file.`);
      }
      throw error;
    }
  }

  return { canUpload, maxBytes, chooseLabel, destination, upload };
}
