export type DocumentUploadDestination = "versions" | "paperless" | "workspace";

export function documentUploadDestination({
  versionStore, sharePoint, paperlessConfigured, nativeUploads, preferPaperless = false, preferNativeOriginal = false,
}: {
  versionStore: boolean | undefined;
  sharePoint: boolean;
  paperlessConfigured: boolean;
  nativeUploads: boolean;
  preferPaperless?: boolean;
  preferNativeOriginal?: boolean;
}): DocumentUploadDestination | null {
  if (preferPaperless) return "paperless";
  if (versionStore === undefined) return null;
  if (versionStore) return "versions";
  if (sharePoint) return null;
  if (preferNativeOriginal && nativeUploads) return "workspace";
  if (paperlessConfigured) return "paperless";
  return nativeUploads ? "workspace" : null;
}
