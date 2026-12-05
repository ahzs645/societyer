import { validateUploadMetadata } from "../storage/uploadVerification";

// Convex accepts up to 20 MiB for a multipart HTTP body. Leave room for the form fields.
export const PAPERLESS_UPLOAD_BYTES = 19 * 1024 * 1024;

export function validatePaperlessOriginal(file: Pick<File, "name" | "size" | "type">, title: string, maxBytes: number) {
  validateUploadMetadata({ fileName: file.name, fileSizeBytes: file.size, mimeType: file.type });
  if (!title.trim() || title.trim().length > 255) throw new Error("Enter a document title of at most 255 characters.");
  if (file.size === 0 || file.size > maxBytes) throw new Error("Choose a non-empty file within the Paperless upload limit.");
}
