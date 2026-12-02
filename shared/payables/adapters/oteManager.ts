/**
 * OTE manager (Over the Edge's article and contributor-payment app).
 *
 * Two inputs are understood:
 *
 * 1. The payment batch the app's Utilities › Payment manager prepares for
 *    Vancity e-transfers (`kind: "ote-payment-batch"`, `schemaVersion: 1`).
 *    This shape was read from the app's own code on 2026-12-01. Every article
 *    in it is still unpaid when the batch is made.
 * 2. A list of articles with their payment fields, as the app stores them
 *    (`paymentAmount` in cents, `paymentStatus`, `paidAt`,
 *    `paymentBankReference`, `author`, `issue`). The app has no export for
 *    this yet; the field names are the app's, the envelope (`{ articles: [...] }`
 *    or a bare list) is assumed. It is what a pull would return.
 *
 * `pull` targets an endpoint OTE manager does not have yet
 * (`GET /api/payables/articles?since=` with a bearer token). It's here so
 * the contract is exercised end to end; see the design doc.
 */
import {
  cleanText,
  dateOnlyFrom,
  type PayableItem,
  type PayableItemPart,
  type PayableParseResult,
  type PayableSkippedRow,
  type PayableSourceAdapter,
  type PayablePullRequest,
} from "../contract";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function records(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function positiveCents(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function partsFrom(value: unknown): PayableItemPart[] | undefined {
  const parts = records(value)
    .map((part) => ({ label: cleanText(part.description), amountCents: positiveCents(part.amountCents) ?? 0 }))
    .filter((part) => part.label && part.amountCents > 0);
  return parts.length ? parts : undefined;
}

/* ---------------------------------------------------- 1. payment batch */

export function parseOtePaymentBatch(batch: JsonRecord): PayableParseResult {
  const items: PayableItem[] = [];
  const skipped: PayableSkippedRow[] = [];
  const warnings: string[] = [];
  if (batch.schemaVersion !== 1) warnings.push(`This batch uses version ${String(batch.schemaVersion)} of OTE manager's format; only version 1 is known. Check the result before importing.`);
  const batchId = cleanText(batch.batchId);
  const currency = (cleanText(batch.currency) || "CAD").toUpperCase();
  const createdOn = dateOnlyFrom(batch.createdAt);
  for (const payment of records(batch.payments)) {
    const paymentId = cleanText(payment.id);
    const authorId = cleanText(payment.authorId);
    const recipientName = cleanText(payment.recipientName);
    const recipientEmail = cleanText(payment.recipientEmail).toLowerCase() || undefined;
    const articles = records(payment.articles);
    let articleTotal = 0;
    for (const article of articles) {
      const articleId = cleanText(article.id);
      const amountCents = positiveCents(article.amountCents);
      if (!articleId || amountCents === null) {
        skipped.push({ ref: cleanText(article.title) || `Payment ${paymentId}`, reason: "Article without an id or amount" });
        continue;
      }
      articleTotal += amountCents;
      items.push({
        externalId: `article:${articleId}`,
        payeeKey: authorId ? `author:${authorId}` : `email:${recipientEmail ?? recipientName.toLowerCase()}`,
        payeeName: recipientName || "Unnamed contributor",
        payeeEmail: recipientEmail,
        amountCents,
        currency,
        description: cleanText(article.title),
        group: cleanText(article.issue) || undefined,
        earnedOn: createdOn,
        status: "owed",
        paymentGroupId: batchId && paymentId ? `${batchId}:${paymentId}` : undefined,
        parts: partsFrom(article.items),
      });
    }
    const declared = positiveCents(payment.amountCents);
    if (declared !== null && declared !== articleTotal) {
      warnings.push(`The payment to ${recipientName || "a contributor"} says ${(declared / 100).toFixed(2)} but its articles add up to ${(articleTotal / 100).toFixed(2)}.`);
    }
  }
  for (const skip of records(batch.skipped)) {
    skipped.push({ ref: cleanText(skip.title) || cleanText(skip.articleId), reason: cleanText(skip.reason) || "Left out of the batch by OTE manager" });
  }
  return { items, skipped, warnings, batchExternalId: batchId || undefined };
}

/* ----------------------------------------------------- 2. article list */

function issueLabel(article: JsonRecord): string | undefined {
  const issue = isRecord(article.issue) ? article.issue : null;
  const volume = issue && isRecord(issue.volume) ? issue.volume.volumeNumber : article.volume;
  const number = issue ? issue.issueNumber : article.issueNumber;
  return typeof volume === "number" && typeof number === "number" ? `Vol ${volume}, Issue ${number}` : undefined;
}

function rateParts(article: JsonRecord, amountCents: number): PayableItemPart[] | undefined {
  if (article.paymentIsManual === true || typeof article.paymentRateSnapshot !== "string") return undefined;
  try {
    const snapshot: unknown = JSON.parse(article.paymentRateSnapshot);
    if (!isRecord(snapshot)) return undefined;
    const base = positiveCents(snapshot.baseAmount);
    const bonuses = records(snapshot.bonuses)
      .map((bonus) => ({ label: `${cleanText(bonus.type)} bonus`, amountCents: positiveCents(bonus.amount) ?? 0 }))
      .filter((bonus) => bonus.amountCents > 0);
    if (base === null || base + bonuses.reduce((sum, bonus) => sum + bonus.amountCents, 0) !== amountCents) return undefined;
    return [{ label: cleanText(snapshot.tierName) || cleanText(article.articleTier) || "Article", amountCents: base }, ...bonuses];
  } catch {
    return undefined;
  }
}

export function parseOteArticles(list: JsonRecord[]): PayableParseResult {
  const items: PayableItem[] = [];
  const skipped: PayableSkippedRow[] = [];
  let unpriced = 0;
  for (const article of list) {
    const id = cleanText(article.id);
    const title = cleanText(article.title);
    const author = isRecord(article.author) ? article.author : null;
    if (!id || !author) {
      skipped.push({ ref: title || id || "An article", reason: "No id or author" });
      continue;
    }
    const amountCents = positiveCents(article.paymentAmount);
    if (amountCents === null) {
      unpriced += 1;
      continue;
    }
    const name = cleanText(`${cleanText(author.givenName)} ${cleanText(author.surname)}`);
    const email = (cleanText(author.etransferEmail) || cleanText(author.email)).toLowerCase() || undefined;
    const paid = article.paymentStatus === true || article.paymentStatus === "paid";
    const paymentReference = cleanText(article.paymentBankReference) || undefined;
    items.push({
      externalId: `article:${id}`,
      payeeKey: cleanText(author.id) ? `author:${cleanText(author.id)}` : `email:${email ?? name.toLowerCase()}`,
      payeeName: name || "Unnamed contributor",
      payeeEmail: email,
      amountCents,
      currency: "CAD",
      description: title,
      group: issueLabel(article),
      earnedOn: dateOnlyFrom(article.earnedOn) ?? dateOnlyFrom(article.approvedAt) ?? dateOnlyFrom(article.createdAt),
      status: paid ? "paid" : "owed",
      paidOn: paid ? dateOnlyFrom(article.paidOn) ?? dateOnlyFrom(article.paidAt) : undefined,
      paymentReference,
      paymentGroupId: paid && paymentReference ? `bank:${paymentReference}` : undefined,
      parts: rateParts(article, amountCents),
    });
  }
  const warnings = unpriced ? [`${unpriced} article${unpriced === 1 ? " has" : "s have"} no payment amount yet and ${unpriced === 1 ? "was" : "were"} left out.`] : [];
  return { items, skipped, warnings };
}

/* --------------------------------------------------------------- entry */

export function parseOteFile(text: string): PayableParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { items: [], skipped: [], warnings: ["This isn't a file from OTE manager. Export the payment batch (JSON) from Utilities › Payment manager."] };
  }
  if (isRecord(data) && data.kind === "ote-payment-batch") return parseOtePaymentBatch(data);
  if (isRecord(data) && data.kind === "ote-payables") {
    if (data.version !== 1 || data.currency !== "CAD" || !Array.isArray(data.articles)) {
      return { items: [], skipped: [], warnings: ["This paid and unpaid article export has an unsupported version, currency or layout."] };
    }
    return parseOteArticles(records(data.articles));
  }
  if (isRecord(data) && Array.isArray(data.articles)) return parseOteArticles(records(data.articles));
  if (Array.isArray(data) && data.some((row) => isRecord(row) && "paymentAmount" in row)) return parseOteArticles(records(data));
  return { items: [], skipped: [], warnings: ["This file isn't a payment batch or article list from OTE manager."] };
}

/** Assumed endpoint; OTE manager doesn't serve it yet (see the design doc). */
export const OTE_ARTICLES_PATH = "/api/payables/articles";

async function pullOte(request: PayablePullRequest): Promise<PayableParseResult> {
  const url = new URL(OTE_ARTICLES_PATH, request.config.baseUrl);
  if (request.sinceISO) url.searchParams.set("since", request.sinceISO);
  const response = await request.fetch(url.toString(), { method: "GET", headers: { Authorization: `Bearer ${request.credential}`, Accept: "application/json" } });
  if (response.status === 404) throw new Error("OTE manager doesn't offer an export address yet. Import the payment batch file instead.");
  if (!response.ok) throw new Error(`OTE manager answered ${response.status}. Check the address and the access token.`);
  return parseOteFile(await response.text());
}

export const oteManagerAdapter: PayableSourceAdapter = {
  id: "ote-manager",
  label: "OTE manager",
  summary: "Over the Edge's article tracker: contributor payments per article, from its payment batches.",
  delivery: ["file", "pull"],
  fileHelp: "In OTE manager, open Utilities › Payment manager. Download paid and unpaid articles for Societyer, or import a prepared payment batch (JSON).",
  accept: ".json,application/json",
  parseFile: (text) => parseOteFile(text),
  pull: pullOte,
};
