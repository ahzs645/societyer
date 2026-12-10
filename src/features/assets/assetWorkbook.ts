import JSZip from "jszip";
import { openXlsxWorkbook } from "@/lib/xlsxPreview";

export type WorkbookAsset = {
  key: string;
  sheet: string;
  row: number;
  name: string;
  tag: string;
  serial: string;
  section: string;
  location: string;
  condition: string;
  description: string;
  quantity: number | null;
  photos: File[];
  originals: readonly string[];
};

export type WorkbookEvidence = {
  workbook: File;
  digest: string;
  rows: WorkbookAsset[];
  files: string[];
  file: (path: string) => Promise<File>;
};

const MIME = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  heic: "image/heic",
  heif: "image/heif",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
} as Record<string, string>;
const extension = (path: string) => path.split(".").at(-1)?.toLowerCase() ?? "";
const baseName = (path: string) => path.split("/").at(-1) ?? path;
const clean = (s: string | undefined) => s?.trim() ?? "";
const header = (s: string) => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const local = (n: Element | Document | undefined | null, name: string) =>
  Array.from(n?.getElementsByTagNameNS("*", name) ?? []);

export async function fileDigest(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

function photoIndex(value: unknown, paths: Set<string>) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The inventory photo index must be an object keyed by worksheet and row.");
  return new Map(Object.entries(value).map(([key, files]) => {
    if (!Array.isArray(files) || !files.length || files.length > 12 || files.some((file) =>
      typeof file !== "string" || !paths.has(file) || !MIME[extension(file)]?.startsWith("image/"))) {
      throw new Error(`Check the photo paths for ${key} in inventory-photos.json.`);
    }
    return [key, [...new Set<string>(files)]] as const;
  }));
}

async function embeddedPictures(
  book: Awaited<ReturnType<typeof openXlsxWorkbook>>,
  sheet: Document,
  part: string,
  lastRow: number,
) {
  const photos = new Map<number, File[]>();
  const drawingId = local(sheet, "drawing")[0]?.getAttributeNS(REL_NS, "id");
  if (!drawingId) return photos;
  const drawingPath = (await book.relationships(part)).get(drawingId);
  if (!drawingPath) return photos;
  const drawing = await book.read(drawingPath);
  const targets = await book.relationships(drawingPath);
  const height = new Map(local(sheet, "row").map((row) => [
    Number(row.getAttribute("r")),
    Number(row.getAttribute("ht")) || 0,
  ]));
  const defaultHeight = Number(local(sheet, "sheetFormatPr")[0]?.getAttribute("defaultRowHeight")) || 15;
  const offsets = [0];
  for (let row = 1; row <= lastRow + 1; row++) offsets.push(offsets[row - 1] + (height.get(row) || defaultHeight) * 12700);
  const position = (point: Element | undefined) => {
    if (!point) return NaN;
    const index = Number(local(point, "row")[0]?.textContent);
    return offsets[index] + Number(local(point, "rowOff")[0]?.textContent ?? 0);
  };
  for (const anchor of Array.from(drawing?.documentElement.children ?? [])) {
    const start = position(local(anchor, "from")[0]);
    const end = anchor.localName === "oneCellAnchor"
      ? start + Number(Array.from(anchor.children).find((node) => node.localName === "ext")?.getAttribute("cy"))
      : position(local(anchor, "to")[0]);
    const middle = (start + end) / 2;
    const row = offsets.findIndex((offset) => offset > middle);
    const imageId = local(anchor, "blip")[0]?.getAttributeNS(REL_NS, "embed");
    const path = imageId && targets.get(imageId);
    const pic = path && book.zip.file(path);
    if (!pic || row < 1 || !path) continue;
    const type = MIME[extension(path)];
    if (!type?.startsWith("image/")) continue;
    const image = new File([await pic.async("arraybuffer")], baseName(path), { type });
    photos.set(row, [...(photos.get(row) ?? []), image]);
  }
  return photos;
}

export async function readWorkbookEvidence(input: File): Promise<WorkbookEvidence> {
  if (input.size > 320 * 1024 * 1024) throw new Error("Choose an XLSX or a source ZIP smaller than 320 MiB.");
  const isZip = extension(input.name) === "zip";
  const pack = isZip ? await JSZip.loadAsync(await input.arrayBuffer()) : undefined;
  const filenames = Object.keys(pack?.files ?? {}).filter((path) =>
    !pack?.files[path].dir && !path.split("/").some((part) => part.startsWith(".") || part === "__MACOSX"));
  if (filenames.length > 450) throw new Error("The source ZIP has more than 450 files.");
  const bookPaths = filenames.filter((path) => extension(path) === "xlsx");
  if (isZip && bookPaths.length !== 1) throw new Error("Put exactly one XLSX workbook in the source ZIP.");
  const unpack = async (path: string) => {
    const entry = pack?.file(path);
    if (!entry || !MIME[extension(path)]) throw new Error("The requested evidence file is missing or unsupported.");
    return new File([await entry.async("arraybuffer")], baseName(path), { type: MIME[extension(path)] });
  };
  const workbook = isZip ? await unpack(bookPaths[0]) : input;
  if (extension(workbook.name) !== "xlsx") throw new Error("Choose an XLSX workbook or an inventory source ZIP.");
  if (workbook.size > 32 * 1024 * 1024) throw new Error("The workbook exceeds 32 MiB.");
  const bytes = await workbook.arrayBuffer();
  const digest = await fileDigest(bytes);
  const book = await openXlsxWorkbook(bytes);
  const indexFiles = filenames.filter((path) => baseName(path) === "inventory-photos.json");
  if (indexFiles.length > 1) throw new Error("Keep one inventory-photos.json in the source ZIP.");
  const indexFile = indexFiles.length ? pack?.file(indexFiles[0]) : undefined;
  const index = indexFile ? photoIndex(JSON.parse(await indexFile.async("string")), new Set(filenames)) : new Map<string, string[]>();
  const rows: WorkbookAsset[] = [];
  for (const sheet of book.sheetEntries) {
    const xml = await book.read(sheet.path);
    if (!xml) continue;
    const { rows: sheetRows } = book.sheetRows(xml, 1501, 80);
    const headingsIndex = sheetRows.findIndex(({ cells }) =>
      cells.some((value) => /^(quantity|qty|quantity on hand|stock)$/.test(header(value))) &&
      cells.some((value) => /^(name|item|item name|asset name)$/.test(header(value))));
    if (headingsIndex < 0) continue;
    if (sheetRows.length > 1500) throw new Error("A worksheet exceeds 1,500 populated rows.");
    const headings = sheetRows[headingsIndex].cells.map(header);
    const col = (pattern: RegExp) => headings.findIndex((label) => pattern.test(label));
    const description = col(/^(description|notes)\b/);
    const item = col(/^(name|item|item name|asset name)$/);
    const qty = col(/^(quantity|qty|quantity on hand|stock)$/);
    const group = col(/^(room category|category|section)$/);
    const location = col(/^(location|spot|shelf)$/);
    const condition = col(/^(condition|status)\b/);
    const tag = col(/^(asset tag|tag|asset id)$/);
    const serial = col(/^serial(?: number)?$/);
    const last = sheetRows.at(-1)?.number ?? 1;
    if (last > 10000) throw new Error("An inventory worksheet has an out-of-range row number.");
    const thumbnails = await embeddedPictures(book, xml, sheet.path, last);
    let section = "";
    for (const source of sheetRows.slice(headingsIndex + 1)) {
      const cells = source.cells;
      const name = clean(cells[item]);
      section = clean(cells[group]) || section;
      if (!name) continue;
      const rawQty = clean(cells[qty]);
      const quantity = rawQty && Number.isFinite(Number(rawQty)) && Number(rawQty) >= 0 ? Number(rawQty) : null;
      const key = `${sheet.name}!${source.number}`;
      rows.push({
        key, sheet: sheet.name, row: source.number, name, quantity, section,
        description: clean(cells[description]), location: clean(cells[location]),
        condition: clean(cells[condition]), tag: clean(cells[tag]), serial: clean(cells[serial]),
        photos: thumbnails.get(source.number) ?? [], originals: index.get(key) ?? [],
      });
    }
  }
  if (!rows.length) throw new Error("No items found. Include Item Name and Quantity columns in the workbook.");
  if (rows.length > 500) throw new Error("Import up to 500 item rows at once.");
  if ([...index.keys()].some((key) => !rows.some((row) => row.key === key))) {
    throw new Error("The source ZIP maps a photo to a row that is missing from this workbook.");
  }
  return { workbook, digest, rows, files: filenames.filter((path) => path !== bookPaths[0] && Boolean(MIME[extension(path)])), file: unpack };
}
