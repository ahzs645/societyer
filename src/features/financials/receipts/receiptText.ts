import type { ReceiptTextSource } from "../../../../shared/receiptExtraction";

/**
 * Text a browser can read from a receipt file without sending it anywhere:
 * a PDF's own text layer (pdf.js), an .eml email's body, or a text file.
 * Photos and scanned PDFs have no text here; Paperless's OCR reads those.
 */
export type ReceiptFileText = { text: string; source: ReceiptTextSource };

const MAX_READ_BYTES = 25 * 1024 * 1024;

function isPdf(name: string, mimeType: string | undefined, bytes: Uint8Array) {
  return mimeType === "application/pdf" || /\.pdf$/i.test(name) || String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-";
}

export async function receiptTextFromBytes(name: string, mimeType: string | undefined, input: ArrayBuffer): Promise<ReceiptFileText | null> {
  if (input.byteLength > MAX_READ_BYTES) return null;
  const bytes = new Uint8Array(input);
  if (isPdf(name, mimeType, bytes)) {
    const [{ extractPdf }, pdfjs, worker] = await Promise.all([
      import("../../../../shared/intake/extract/pdf"),
      import("pdfjs-dist/legacy/build/pdf.mjs"),
      import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const extracted = await extractPdf(bytes, { pdfjs, maxPages: 6 });
    const text = extracted.blocks.map((block) => block.text).filter((value) => value.trim()).join("\n");
    return text.trim() ? { text, source: "pdf-text" } : null;
  }
  if (/\.eml$/i.test(name) || mimeType === "message/rfc822") {
    const { previewReceiptEmail } = await import("../../../lib/emailReceipt");
    const text = await previewReceiptEmail(input);
    return text.trim() ? { text, source: "email" } : null;
  }
  if (/\.txt$/i.test(name) || mimeType?.startsWith("text/plain")) {
    const text = new TextDecoder().decode(bytes.subarray(0, 400_000));
    return text.trim() ? { text, source: "text" } : null;
  }
  return null;
}

/** Whether a browser can read anything from this kind of file. */
export function browserCanRead(name: string, mimeType?: string) {
  return /\.(?:pdf|eml|txt)$/i.test(name) || mimeType === "application/pdf" || mimeType === "message/rfc822" || Boolean(mimeType?.startsWith("text/plain"));
}
