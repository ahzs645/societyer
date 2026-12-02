/**
 * Which lines of a bank statement file are new for one account.
 *
 * - A line with a bank id (OFX FITID) already on the account is a duplicate.
 * - Otherwise lines are matched by date, amount and description, counted: a
 *   file with two identical $5.00 coffees on one day adds the second only if
 *   the account holds just one. This also catches a re-download whose bank ids
 *   changed and the same lines imported earlier from a CSV, Wave or Vancity.
 * - A line with the same date and amount but a different description is a
 *   possible duplicate (the same payment described by another source); it is
 *   left out unless the person chooses to import those too.
 * - Lines dated on or before the books close date are never added.
 */
import { normalizeDescription, parseDateCell, stableHash } from "./tabular";

export type StatementLine = {
  date: string;
  amountCents: number;
  description: string;
  /** The bank's own id for the line (OFX FITID). */
  fitId?: string;
  reference?: string;
};

export type ExistingAccountLine = { externalId?: string | null; date: string; amountCents: number; description?: string | null };

export type StatementLineStatus = "new" | "duplicate" | "possible_duplicate" | "closed_books" | "invalid";

export type StatementLinePlan = { index: number; status: StatementLineStatus; externalId?: string; reason?: string };

export type StatementPlan = {
  lines: StatementLinePlan[];
  counts: Record<StatementLineStatus, number>;
  firstDate?: string;
  lastDate?: string;
};

export const MAX_STATEMENT_LINES = 5_000;

/** The FITID a stored line was imported with, if it came from an OFX file. */
export function fitIdOf(externalId: string | null | undefined): string | null {
  const value = String(externalId ?? "");
  if (!value.startsWith("ofx:")) return null;
  const second = value.indexOf(":", 4);
  return second > 0 ? value.slice(second + 1) : null;
}

/** Same date, amount and description. */
export function contentKey(line: { date: string; amountCents: number; description?: string | null }): string {
  return `${line.date}|${line.amountCents}|${normalizeDescription(line.description)}`;
}

const looseKey = (line: { date: string; amountCents: number }) => `${line.date}|${line.amountCents}`;

/**
 * The id a new line is stored under: `ofx:<account>:<FITID>` for OFX lines,
 * else `file:<account>:<hash of date, amount, description, reference>#n`
 * where n counts identical lines in the file, so a re-import maps onto the
 * same ids.
 */
export function statementExternalId(accountId: string, line: StatementLine, occurrence: number): string {
  if (line.fitId) return `ofx:${accountId}:${line.fitId}`;
  const hash = stableHash(`${contentKey(line)}|${String(line.reference ?? "").trim().toLowerCase()}`);
  return `file:${accountId}:${line.date}:${hash}${occurrence > 1 ? `#${occurrence}` : ""}`;
}

function validLine(line: StatementLine): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(line.date)) || parseDateCell(line.date) !== line.date) return "no valid date";
  if (!Number.isSafeInteger(line.amountCents)) return "no valid amount";
  if (line.amountCents === 0) return "zero amount";
  if (typeof line.description !== "string") return "no description";
  if (line.fitId !== undefined && (typeof line.fitId !== "string" || !line.fitId.trim() || line.fitId.length > 255)) return "bank id is not valid";
  return null;
}

export function planStatementImport(
  accountId: string,
  existing: ReadonlyArray<ExistingAccountLine>,
  incoming: ReadonlyArray<StatementLine>,
  options: { closeDate?: string | null } = {},
): StatementPlan {
  if (incoming.length > MAX_STATEMENT_LINES) throw new Error(`Import at most ${MAX_STATEMENT_LINES.toLocaleString("en-CA")} lines at a time.`);
  const existingIds = new Set(existing.map((line) => String(line.externalId ?? "")));
  const existingFitIds = new Set(existing.map((line) => fitIdOf(line.externalId)).filter((id): id is string => Boolean(id)));
  const fileFitIds = new Set(incoming.map((line) => line.fitId).filter((id): id is string => Boolean(id)));
  // Existing lines a FITID in this file already accounts for don't also count for content matches.
  const contentPool = new Map<string, number>();
  const loosePool = new Map<string, number>();
  for (const line of existing) {
    const fit = fitIdOf(line.externalId);
    if (fit && fileFitIds.has(fit)) continue;
    contentPool.set(contentKey(line), (contentPool.get(contentKey(line)) ?? 0) + 1);
    loosePool.set(looseKey(line), (loosePool.get(looseKey(line)) ?? 0) + 1);
  }
  const counts: Record<StatementLineStatus, number> = { new: 0, duplicate: 0, possible_duplicate: 0, closed_books: 0, invalid: 0 };
  const seenFit = new Set<string>();
  const occurrences = new Map<string, number>();
  const lines: StatementLinePlan[] = [];
  let firstDate: string | undefined;
  let lastDate: string | undefined;
  incoming.forEach((line, index) => {
    const push = (plan: Omit<StatementLinePlan, "index">) => {
      counts[plan.status] += 1;
      lines.push({ index, ...plan });
    };
    const problem = validLine(line);
    if (problem) return push({ status: "invalid", reason: problem });
    if (!firstDate || line.date < firstDate) firstDate = line.date;
    if (!lastDate || line.date > lastDate) lastDate = line.date;
    if (line.fitId) {
      if (seenFit.has(line.fitId)) return push({ status: "duplicate", reason: "listed twice in this file" });
      seenFit.add(line.fitId);
      if (existingFitIds.has(line.fitId)) return push({ status: "duplicate", reason: "already imported (same bank id)" });
    }
    const key = contentKey(line);
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    const externalId = statementExternalId(accountId, line, occurrence);
    if (existingIds.has(externalId)) return push({ status: "duplicate", reason: "already imported" });
    const pooled = contentPool.get(key) ?? 0;
    if (pooled > 0) {
      contentPool.set(key, pooled - 1);
      loosePool.set(looseKey(line), Math.max(0, (loosePool.get(looseKey(line)) ?? 0) - 1));
      return push({ status: "duplicate", reason: "same date, amount and description already on the account" });
    }
    if (options.closeDate && line.date <= options.closeDate) return push({ status: "closed_books", externalId, reason: `on or before the books close date ${options.closeDate}` });
    const loose = loosePool.get(looseKey(line)) ?? 0;
    if (loose > 0) {
      loosePool.set(looseKey(line), loose - 1);
      return push({ status: "possible_duplicate", externalId, reason: "same date and amount, different description" });
    }
    push({ status: "new", externalId });
  });
  return { lines, counts, firstDate, lastDate };
}
