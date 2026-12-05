import type { StatementPageInput } from "../../../../shared/statementPdf";

/**
 * A statement PDF's text layer, read in this browser with pdf.js (as bill
 * and receipt reading does). Nothing is sent anywhere. Scanned pages have no
 * text layer here: bill reading leaves those to Paperless's OCR, and so does
 * this, so a scan reads as empty and the person types the figures.
 */
export const STATEMENT_PDF_MAX_BYTES = 25 * 1024 * 1024;
const MAX_PAGES = 40;

export function isPdfFile(name: string, mimeType: string | undefined, bytes?: Uint8Array) {
  return mimeType === "application/pdf" || /\.pdf$/i.test(name) || (bytes ? String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-" : false);
}

export async function statementPdfPages(input: ArrayBuffer): Promise<{ pages: StatementPageInput[]; pageCount: number }> {
  if (input.byteLength > STATEMENT_PDF_MAX_BYTES) throw new Error("Choose a statement PDF under 25 MB.");
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const document = await pdfjs.getDocument({ data: new Uint8Array(input.slice(0)) }).promise;
  try {
    const pages: StatementPageInput[] = [];
    const count = Math.min(document.numPages, MAX_PAGES);
    for (let number = 1; number <= count; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const items = content.items.flatMap((item) =>
        "str" in item && item.str
          ? [{ str: item.str, x: Number(item.transform[4]), y: Number(item.transform[5]), w: Number(item.width), h: Math.abs(Number(item.height || item.transform[3] || 10)) }]
          : []);
      pages.push({ page: number, items });
      page.cleanup();
    }
    return { pages, pageCount: document.numPages };
  } finally {
    await document.destroy();
  }
}
