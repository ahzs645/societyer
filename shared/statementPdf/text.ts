/**
 * A statement's text layer as lines: positioned items are grouped into lines
 * (the intake reader's `linesFromItems`), each line keeps the x position of
 * every character so an amount can be placed in its column, and wide gaps
 * become tabs (cell boundaries). Page furniture repeated on every page (the
 * bank's address block, "Page 2 of 3", the account and period banner) is
 * kept only where it first appears. Pure TypeScript.
 */
import { linesFromItems, type PdfItem } from "../intake/extract/pdf";
import { foldText } from "./dates";
import type { StatementCell, StatementPageInput } from "./types";

/** A line with the x position of each character of its text. */
export type PositionedLine = {
  page: number;
  y: number;
  h: number;
  text: string;
  /** Left and right x of each character in `text` (a tab spans its gap). */
  x0s: number[];
  x1s: number[];
  cells: StatementCell[];
  /** Position of the line on its page, counted from the top. */
  index: number;
  /** Lines on its page. */
  pageLines: number;
};

/** A gap this wide (in characters' widths, at least 9 points) starts a new cell. */
const CELL_GAP_CHARS = 2.2;
const CELL_GAP_MIN = 9;

function cellsOf(text: string, x0s: number[], x1s: number[]): StatementCell[] {
  const cells: StatementCell[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index++) {
    if (index === text.length || text[index] === "\t") {
      const raw = text.slice(start, index);
      const lead = raw.length - raw.trimStart().length;
      const trimmed = raw.trim();
      if (trimmed) cells.push({ text: trimmed, x0: x0s[start + lead], x1: x1s[start + lead + trimmed.length - 1] });
      start = index + 1;
    }
  }
  return cells;
}

/** One page's items as positioned lines, top to bottom. */
export function pageLines(page: StatementPageInput): PositionedLine[] {
  const items: PdfItem[] = page.items
    .filter((item) => typeof item.str === "string" && item.str.length)
    .map((item) => ({ str: item.str, x: item.x, y: item.y, w: item.w, h: item.h ?? 10 }));
  const lines = linesFromItems(items);
  return lines.map((line, index) => {
    let text = "";
    const x0s: number[] = [];
    const x1s: number[] = [];
    let end = -Infinity;
    const push = (char: string, x0: number, x1: number) => {
      text += char;
      x0s.push(x0);
      x1s.push(x1);
    };
    for (const item of line.items) {
      const value = item.str.replace(/\s+/g, " ");
      if (!value.trim()) continue;
      const charWidth = item.w / Math.max(1, value.length);
      const gap = item.x - end;
      if (text) {
        if (gap > Math.max(CELL_GAP_MIN, charWidth * CELL_GAP_CHARS)) push("\t", end, item.x);
        else if (gap > charWidth * 0.25 && !text.endsWith(" ") && !value.startsWith(" ")) push(" ", end, item.x);
      }
      for (let at = 0; at < value.length; at++) push(value[at], item.x + at * charWidth, item.x + (at + 1) * charWidth);
      end = Math.max(end, item.x + item.w);
    }
    return { page: page.page, y: line.y, h: line.h, text, x0s, x1s, cells: cellsOf(text, x0s, x1s), index, pageLines: lines.length };
  }).filter((line) => line.text.trim());
}

/** The text with tabs as spaces, folded for matching labels. */
export function foldedLine(line: Pick<PositionedLine, "text">): string {
  return foldText(line.text.replace(/\t/g, " ")).replace(/\s+/g, " ").trim();
}

/** The line as shown to a person: cells joined by wide spaces. */
export function displayLine(line: Pick<PositionedLine, "text">): string {
  return line.text.replace(/\t/g, "   ").replace(/ {4,}/g, "   ").trim();
}

const PAGE_NUMBER = /^(?:page|p\.)\s*\d+(?:\s*(?:of|de|\/|sur)\s*\d+)?$/;
const CONTINUED = /\b(?:continued on (?:the )?next page|continued|suite a la page suivante|a suivre|suite au verso|continues on next page)\b/;

/**
 * Lines that are page furniture: page numbers, "continued on next page", and
 * lines near the top or bottom of a page that repeat (numbers aside) on
 * another page, after their first appearance. `keep` spares lines the reader
 * needs on every page (a table's column headings).
 */
export function furnitureLines(lines: readonly PositionedLine[], keep: (line: PositionedLine) => boolean): Set<PositionedLine> {
  const key = (line: PositionedLine) => foldedLine(line).replace(/\d+/g, "#");
  const edge = (line: PositionedLine) => line.index < 8 || line.index >= line.pageLines - 4;
  const firstPage = new Map<string, number>();
  const pagesWith = new Map<string, Set<number>>();
  for (const line of lines) {
    if (!edge(line)) continue;
    const k = key(line);
    if (!pagesWith.has(k)) pagesWith.set(k, new Set());
    pagesWith.get(k)!.add(line.page);
    if (!firstPage.has(k) || line.page < firstPage.get(k)!) firstPage.set(k, line.page);
  }
  const out = new Set<PositionedLine>();
  for (const line of lines) {
    const folded = foldedLine(line);
    if (PAGE_NUMBER.test(folded) || CONTINUED.test(folded)) {
      out.add(line);
      continue;
    }
    if (!edge(line) || keep(line)) continue;
    const k = key(line);
    if ((pagesWith.get(k)?.size ?? 0) >= 2 && line.page > (firstPage.get(k) ?? line.page)) out.add(line);
  }
  return out;
}

/** The x range of a span of the line's text. */
export function spanX(line: Pick<PositionedLine, "x0s" | "x1s">, start: number, end: number): { x0: number; x1: number } {
  return { x0: line.x0s[start] ?? 0, x1: line.x1s[Math.max(start, end - 1)] ?? 0 };
}
