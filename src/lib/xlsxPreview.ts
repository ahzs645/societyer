import JSZip from "jszip";

/**
 * Minimal, read-only XLSX → table conversion for the document preview
 * (finding D-02). Only cell text is read (shared strings, inline strings,
 * numbers, booleans); formulas show their cached value. Output is plain
 * strings rendered as text by React, never HTML.
 */
export type SheetPreview = { name: string; rows: string[][]; truncated: boolean };

const MAX_SHEETS = 4;
const MAX_ROWS = 200;
const MAX_COLS = 30;

function columnIndex(ref: string) {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

function textOf(node: Element | null | undefined) {
  if (!node) return "";
  // Rich text runs (<r><t>) and plain <t>.
  const runs = node.getElementsByTagName("t");
  if (runs.length) return Array.from(runs).map((t) => t.textContent ?? "").join("");
  return node.textContent ?? "";
}

export function xlsxPartPath(part: string, target: string) {
  const segments = target.startsWith("/") ? [] : part.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment && segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

export async function openXlsxWorkbook(bytes: ArrayBuffer) {
  const zip = await JSZip.loadAsync(bytes);
  const parser = new DOMParser();
  const read = async (path: string) => {
    const file = zip.file(path);
    return file ? parser.parseFromString(await file.async("string"), "application/xml") : null;
  };
  const shared = await read("xl/sharedStrings.xml");
  const sharedStrings = shared ? Array.from(shared.getElementsByTagName("si")).map((si) => textOf(si)) : [];
  const workbook = await read("xl/workbook.xml");
  const relationships = async (part: string) => {
    const slash = part.lastIndexOf("/");
    const doc = await read(`${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`);
    return new Map(Array.from(doc?.getElementsByTagName("Relationship") ?? []).flatMap((rel) => {
      const id = rel.getAttribute("Id");
      const target = rel.getAttribute("Target");
      return id && target && rel.getAttribute("TargetMode") !== "External" ? [[id, xlsxPartPath(part, target)] as const] : [];
    }));
  };
  const targets = await relationships("xl/workbook.xml");
  const sheetEntries = Array.from(workbook?.getElementsByTagName("sheet") ?? []).map((sheet, index) => ({
    name: sheet.getAttribute("name") ?? `Sheet ${index + 1}`,
    path: targets.get(sheet.getAttribute("r:id") ?? sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? "") ?? `xl/worksheets/sheet${index + 1}.xml`,
  }));
  const sheetRows = (doc: Document, rowLimit: number, columnLimit: number) => {
    const rows: { number: number; cells: string[] }[] = [];
    let truncated = false;
    for (const [index, row] of Array.from(doc.getElementsByTagName("row")).entries()) {
      if (rows.length >= rowLimit) { truncated = true; break; }
      const cells: string[] = [];
      for (const cell of Array.from(row.getElementsByTagName("c"))) {
        const col = columnIndex(cell.getAttribute("r") ?? "");
        if (col >= columnLimit) { truncated = true; continue; }
        const type = cell.getAttribute("t");
        let value = "";
        if (type === "s") value = sharedStrings[Number(textOf(cell.getElementsByTagName("v")[0]))] ?? "";
        else if (type === "inlineStr") value = textOf(cell.getElementsByTagName("is")[0]);
        else if (type === "b") value = textOf(cell.getElementsByTagName("v")[0]) === "1" ? "TRUE" : "FALSE";
        else value = textOf(cell.getElementsByTagName("v")[0]);
        while (cells.length < col) cells.push("");
        cells[col] = value;
      }
      if (cells.some((cell) => cell.trim())) rows.push({ number: Number(row.getAttribute("r")) || index + 1, cells });
    }
    return { rows, truncated };
  };
  return { zip, read, relationships, sheetEntries, sheetRows };
}

export async function xlsxToSheets(bytes: ArrayBuffer): Promise<SheetPreview[]> {
  const { read, sheetEntries, sheetRows } = await openXlsxWorkbook(bytes);
  const sheets: SheetPreview[] = [];
  for (const entry of sheetEntries.slice(0, MAX_SHEETS)) {
    const doc = await read(entry.path);
    if (!doc) continue;
    const { rows, truncated } = sheetRows(doc, MAX_ROWS, MAX_COLS);
    sheets.push({ name: entry.name, rows: rows.map((row) => row.cells), truncated });
  }
  if (sheetEntries.length > MAX_SHEETS) sheets.push({ name: `${sheetEntries.length - MAX_SHEETS} more sheet(s) not shown`, rows: [], truncated: true });
  return sheets;
}
