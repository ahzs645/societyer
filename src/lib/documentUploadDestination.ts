export type DocumentUploadDestination = "versions" | "paperless" | "workspace";

export function documentUploadDestination({
  versionStore, sharePoint, paperlessConfigured, nativeUploads, preferPaperless = false,
}: {
  versionStore: boolean | undefined;
  sharePoint: boolean;
  paperlessConfigured: boolean;
  nativeUploads: boolean;
  preferPaperless?: boolean;
}): DocumentUploadDestination | null {
  if (preferPaperless) return "paperless";
  if (versionStore === undefined) return null;
  if (versionStore) return "versions";
  if (sharePoint) return null;
  if (paperlessConfigured) return "paperless";
  return nativeUploads ? "workspace" : null;
}
