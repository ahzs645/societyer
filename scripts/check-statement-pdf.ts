// Starting a bank reconciliation from the bank's PDF statement:
// - the reader's small recognizers (amounts with separators and negatives in
//   every printed form, English and French dates and labels, years taken from
//   the period, including one that crosses a year end);
// - nine synthetic statements given as text-layer extractions (two-column and
//   single signed-amount tables, French, a credit card, a year end, lines that
//   don't add up, two pages with repeated headers, no recognizable balances),
//   every field, the arithmetic check and the lines asserted;
// - the comparison with a sample account's bank lines;
// - on the portable engine seeded with the demo workspace: a reconciliation
//   started with a statement read keeps it (lines only when they add up),
//   compares it with the statement's bank lines, adds the missing lines as an
//   import marked with the statement (refused for another workspace's, a
//   completed or another account's statement), and undoes that import;
// - a statement drawn into a real PDF with pdf-lib and read back with pdf.js.
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { tables } from "../src/lib/staticConvexFixtures";
import { DEMO_RECONCILIATION } from "../src/lib/staticFinanceWorkflowFixtures";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableDoc, PortableMutationCtx } from "../shared/portable/ctx";
import * as recon from "../shared/functions/reconciliation";
import * as bank from "../shared/functions/bankImports";
import { backfillFinancialTransactionsToJournalPortable, postedJournalForTransaction } from "../shared/functions/accounting";
import { assertStoredTotalsIntact, buildStoredTotals, withLedgerWriter } from "./rollup-probe";
import {
  balanceFromToken,
  checkStatementArithmetic,
  cleanStatementRead,
  compareStatementLines,
  findAmounts,
  findDates,
  leadingDates,
  maskAccountNumbers,
  readStatementPdf,
  resolveDate,
  type StatementPageInput,
  type StatementReading,
} from "../shared/statementPdf";
import { pageLines } from "../shared/statementPdf/text";
import { readPeriod, labelsOn } from "../shared/statementPdf/recognizers";
import { columnRole } from "../shared/statementPdf/transactions";
import * as F from "./fixtures/statementPdfFixtures";

/* ============================================ amounts */

const amounts = (text: string) => findAmounts(text).map((token) => [token.cents, token.marker]);
assert.deepEqual(amounts("Total deposits (12)   4,200.00"), [[420000, null]], "a count in parentheses is not an amount");
assert.deepEqual(amounts("$1,234,567.89"), [[123456789, null]]);
assert.deepEqual(amounts("1,234.56-"), [[123456, "minus"]], "trailing minus");
assert.deepEqual(amounts("-45.00"), [[4500, "minus"]]);
assert.deepEqual(amounts("-$512.30"), [[51230, "minus"]]);
assert.deepEqual(amounts("(600.00)"), [[60000, "parens"]]);
assert.deepEqual(amounts("300.00 DR   1,700.00 CR"), [[30000, "dr"], [170000, "cr"]]);
assert.deepEqual(amounts("12.40OD"), [[1240, "od"]]);
assert.deepEqual(amounts("1 234,56 $"), [[123456, null]], "French: space thousands, decimal comma, trailing dollar sign");
assert.deepEqual(amounts("1 234,56"), [[123456, null]], "French with a no-break space");
assert.deepEqual(amounts("567,89"), [[56789, null]]);
assert.deepEqual(amounts("Rate 19.99%  limit 5,000  2026.11.30  1-800-555-0100"), [], "rates, whole numbers, dotted dates and phone numbers are not amounts");
assert.deepEqual(amounts("Credit  4.50"), [[450, null]], "the word Credit is not a CR marker");
assert.equal(balanceFromToken({ cents: 84510, marker: null }, "card"), -84510, "a card balance owed is negative");
assert.equal(balanceFromToken({ cents: 2500, marker: "cr" }, "card"), 2500, "a card in credit is positive");
assert.equal(balanceFromToken({ cents: 2500, marker: "od" }, "bank"), -2500, "an overdrawn bank balance is negative");
assert.equal(balanceFromToken({ cents: 2500, marker: "cr" }, "bank"), 2500);

/* ============================================ dates */

const iso = (text: string, context = { start: "2026-11-01", end: "2026-11-30" }) => {
  const [token] = findDates(text);
  return token ? resolveDate(token, context) : null;
};
assert.equal(iso("Nov 3"), "2026-11-03");
assert.equal(iso("NOV03"), "2026-11-03");
assert.equal(iso("3 nov."), "2026-11-03");
assert.equal(iso("1er novembre 2026"), "2026-11-01");
assert.equal(iso("03-Nov-2026"), "2026-11-03");
assert.equal(iso("November 30, 2026"), "2026-11-30");
assert.equal(iso("2026-11-15"), "2026-11-15");
assert.equal(iso("29 févr. 2028"), "2028-02-29");
assert.equal(iso("déc. 3", { start: "2026-12-01", end: "2026-12-31" }), "2026-12-03");
assert.equal(iso("Jan 3", { start: "2026-12-15", end: "2027-01-14" }), "2027-01-03", "a period across a year end gives January the later year");
assert.equal(iso("Dec 20", { start: "2026-12-15", end: "2027-01-14" }), "2026-12-20");
assert.equal(iso("Nov 3", { start: "", end: "" }), null, "without a period a yearless date is unread");
assert.equal(iso("Jun 3"), null, "a date far outside the period is unread, not forced into it");
assert.deepEqual(leadingDates("03 Nov\t04 Nov\tDépôt").map((token) => [token.month, token.day]), [[11, 3], [11, 4]], "two day-first dates at the start of a row");
assert.deepEqual(leadingDates("Oct 20\tOct 21\tSTAPLES").map((token) => [token.month, token.day]), [[10, 20], [10, 21]]);
assert.equal(leadingDates("May Fair Market 12.00").length, 0, "a month name in a description is not a date");

/* ============================================ period and label recognizers */

const periodOf = (text: string) => {
  const read = readPeriod(pageLines({ page: 1, items: [{ str: text, x: 40, y: 700, w: text.length * 5, h: 9 }] }));
  return [read.start?.value ?? null, read.end?.value ?? null];
};
assert.deepEqual(periodOf("Statement period: Nov 1 to Nov 30, 2026"), ["2026-11-01", "2026-11-30"]);
assert.deepEqual(periodOf("From 2026-11-01 To 2026-11-30"), ["2026-11-01", "2026-11-30"]);
assert.deepEqual(periodOf("For the period ending November 30, 2026"), [null, "2026-11-30"], "the end alone; the start is not guessed");
assert.deepEqual(periodOf("Statement period Dec 15 - Jan 14, 2027"), ["2026-12-15", "2027-01-14"]);
assert.deepEqual(periodOf("Période du 1er novembre au 30 novembre 2026"), ["2026-11-01", "2026-11-30"]);
assert.deepEqual(periodOf("Relevé du 2026-11-01 au 2026-11-30"), ["2026-11-01", "2026-11-30"]);
assert.deepEqual(periodOf("Pour la période se terminant le 30 novembre 2026"), [null, "2026-11-30"]);
assert.deepEqual(periodOf("Statement period: 11/01/2026 to 11/30/2026"), ["2026-11-01", "2026-11-30"]);
assert.deepEqual(periodOf("Payment due date Dec 6, 2026"), [null, null], "a due date is not the period");
const labelKinds = (text: string) => labelsOn({ text }).map((hit) => hit.kind);
for (const text of ["Opening balance", "Balance forward", "Previous balance", "Solde d'ouverture", "Solde précédent", "Ancien solde"]) assert.deepEqual(labelKinds(text), ["opening"], text);
for (const text of ["Closing balance", "Ending balance", "New balance", "Solde de clôture", "Nouveau solde", "Solde final"]) assert.deepEqual(labelKinds(text), ["closing"], text);
assert.deepEqual(labelKinds("Previous statement balance"), ["opening"], "not also read as the closing statement balance");
assert.deepEqual(labelKinds("Balance carried forward"), ["carry"], "a page's carried balance is neither");
assert.deepEqual(labelKinds("Total des dépôts   Total des retraits"), ["deposits", "withdrawals"]);
assert.equal(columnRole("Cheques & Debits ($)"), "withdrawal");
assert.equal(columnRole("Deposits & Credits ($)"), "deposit");
assert.equal(columnRole("Retraits"), "withdrawal");
assert.equal(columnRole("Dépôts"), "deposit");
assert.equal(columnRole("Montant"), "amount");
assert.equal(columnRole("Solde"), "balance");
assert.equal(columnRole("Date d'inscription"), "postDate");
assert.equal(maskAccountNumbers("Transfer to 12345 678 9012"), "Transfer to •••• 9012");

/* ============================================ the nine statements */

type Expect = {
  kind?: "bank" | "card";
  institution?: string | null;
  digits?: string | null;
  start?: string | null;
  end?: string | null;
  opening?: number | null;
  closing?: number | null;
  deposits?: number | null;
  withdrawals?: number | null;
  check: StatementReading["check"]["status"];
  difference?: number;
  lines: Array<[string, number, string?]>;
};

function expectReading(name: string, reading: StatementReading, expected: Expect) {
  const value = <T,>(field: { value: T } | undefined) => (field ? field.value : null);
  if (expected.kind) assert.equal(reading.kind, expected.kind, `${name}: kind`);
  const fields: Array<[keyof StatementReading["fields"], unknown]> = [
    ["institution", expected.institution], ["accountDigits", expected.digits], ["periodStart", expected.start], ["periodEnd", expected.end],
    ["openingBalanceCents", expected.opening], ["closingBalanceCents", expected.closing], ["depositsTotalCents", expected.deposits], ["withdrawalsTotalCents", expected.withdrawals],
  ];
  for (const [key, want] of fields) {
    if (want === undefined) continue;
    assert.equal(value(reading.fields[key] as { value: unknown } | undefined), want, `${name}: ${key}`);
    if (want === null) assert.ok(reading.unread[key], `${name}: ${key} says why it could not be read`);
    else {
      const field = reading.fields[key]!;
      assert.ok(field.text.length > 0 && field.page >= 1, `${name}: ${key} keeps the text it was read from`);
      assert.ok(field.confidence > 0 && field.confidence <= 1, `${name}: ${key} has a confidence`);
    }
  }
  assert.equal(reading.check.status, expected.check, `${name}: check (${reading.check.message})`);
  if (expected.difference !== undefined) assert.equal(reading.check.differenceCents, expected.difference, `${name}: difference`);
  assert.equal(reading.linesReliable, expected.check === "balanced", `${name}: lines reliable only when they add up`);
  assert.deepEqual(
    reading.lines.map((line) => [line.date, line.amountCents, ...(expected.lines.some((entry) => entry[2] !== undefined) ? [line.description] : [])]),
    expected.lines.map((entry) => (entry[2] !== undefined ? entry : [entry[0], entry[1]])),
    `${name}: lines`,
  );
  for (const line of reading.lines) assert.ok(line.text && line.page >= 1 && line.confidence > 0, `${name}: each line keeps its source`);
}

const read = (pages: F.FixturePage[], kind?: "bank" | "card") => readStatementPdf(F.fixturePages(pages), kind ? { kind } : {});

expectReading("two-column chequing", read(F.twoColumnChequing), {
  kind: "bank", institution: "RBC Royal Bank", digits: "8901", start: "2026-11-01", end: "2026-11-30",
  opening: 1245000, closing: 1369235, deposits: 435075, withdrawals: 310840, check: "balanced",
  lines: [
    ["2026-11-03", 120000, "Deposit - Member dues"],
    ["2026-11-05", -85000, "Cheque #1043"],
    ["2026-11-05", -21240, "Online banking payment BC HYDRO - ACCOUNT 2210"],
    ["2026-11-12", 65075, "e-Transfer received"],
    ["2026-11-15", -150000, "Payroll Pay period ending Nov 14"],
    ["2026-11-20", 250000, "Grant deposit - City of Riverside community fund"],
    ["2026-11-28", -52000, "Insurance premium"],
    ["2026-11-30", -2600, "Monthly fee"],
  ],
});
const chequing = read(F.twoColumnChequing);
assert.equal(chequing.fields.openingBalanceCents!.confidence, 0.97, "the summary and the table agree on the opening balance");
assert.match(chequing.fields.accountDigits!.text, /•••• 8901/, "the source text keeps only the last four digits");
assert.doesNotMatch(chequing.fields.accountDigits!.text, /5678901/);
assert.equal(chequing.lines[0].balanceCents, 1365000, "the running balance is kept");
assert.ok(chequing.lines.every((line) => line.confidence >= 0.95), "every line agrees with the running balance");

expectReading("single signed column", read(F.singleSignedIso), {
  institution: "Riverbank Credit Union", digits: "4821", start: "2026-11-01", end: "2026-11-30",
  opening: 500000, closing: 585413, deposits: null, withdrawals: null, check: "balanced",
  lines: [["2026-11-02", -4567], ["2026-11-04", 100000], ["2026-11-09", -8820], ["2026-11-18", -1200]],
});

expectReading("period ending, DR/CR", read(F.periodEndingDrCr), {
  institution: "Prairie Valley Credit Union", digits: "7712", start: "2026-11-01", end: "2026-11-30",
  opening: 200000, closing: 214300, check: "balanced",
  lines: [["2026-11-03", -30000], ["2026-11-10", 45050], ["2026-11-21", -750]],
});
const drcr = read(F.periodEndingDrCr);
assert.equal(drcr.fields.periodEnd!.confidence, 0.88);
assert.equal(drcr.fields.periodStart!.confidence, 0.75, "the start comes from the dated opening balance line, with less confidence");

expectReading("French", read(F.frenchDesjardins), {
  kind: "bank", institution: "Desjardins", digits: "3456", start: "2026-11-01", end: "2026-11-30",
  opening: 123456, closing: 266667, deposits: 200000, withdrawals: 56789, check: "balanced",
  lines: [["2026-11-03", 200000, "Dépôt - cotisations"], ["2026-11-12", -46789, "Hydro-Québec"], ["2026-11-29", -10000, "Frais mensuels"]],
});

const cardRead = read(F.creditCard);
assert.equal(cardRead.detectedKind, "card", "a card statement says so");
expectReading("credit card", cardRead, {
  kind: "card", institution: "Riverbank Credit Union", digits: "4417", start: "2026-10-16", end: "2026-11-15",
  opening: -51230, closing: -84510, deposits: 51230, withdrawals: 84510, check: "balanced",
  lines: [
    ["2026-10-21", -12045, "STAPLES #214 PRINCE GEORGE"],
    ["2026-10-29", 51230, "PAYMENT - THANK YOU"],
    ["2026-11-03", -19999, "ZOOM.US 888-799-9666"],
    ["2026-11-15", -52466, "NEW BALANCE STORE #22 VANCOUVER"],
  ],
});
const cardForBank = readStatementPdf(F.fixturePages(F.creditCard), { accountKind: "bank" });
assert.match(cardForBank.notes.join(" "), /looks like a credit card statement/, "a card statement read for a bank account is flagged");
assert.equal(cardForBank.kind, "card", "and still read as the card statement it is");
assert.equal(cardForBank.check.status, "balanced");
assert.equal(readStatementPdf(F.fixturePages(F.noBalances), { accountKind: "card" }).kind, "bank", "the text decides when it says");
assert.match(cardRead.check.message, /closing balance of \$845\.10 owed/);

expectReading("year end", read(F.yearEnd), {
  institution: "Scotiabank", digits: "8765", start: "2026-12-15", end: "2027-01-14", opening: 80000, closing: 170042, check: "balanced",
  lines: [["2026-12-20", -60000], ["2026-12-31", 42], ["2027-01-03", 150000]],
});

const off = read(F.doesNotAddUp);
expectReading("does not add up", off, {
  institution: "TD Canada Trust", digits: null, start: "2026-11-01", end: "2026-11-30", opening: 100000, closing: 115000, check: "off", difference: -2500,
  lines: [["2026-11-04", 30000], ["2026-11-09", -12500]],
});
assert.match(off.check.message, /comes to \$1,175\.00, \$25\.00 away from the closing balance of \$1,150\.00/);
assert.match(off.check.message, /period and balances can still be used/);

const twoPages = read(F.twoPages);
expectReading("two pages", twoPages, {
  institution: "Northern Lights Credit Union", digits: "1234", start: "2026-11-01", end: "2026-11-30",
  opening: 300000, closing: 254481, deposits: 125000, withdrawals: 170519, check: "balanced",
  lines: [
    ["2026-11-02", 25000], ["2026-11-06", -40000], ["2026-11-09", -7525], ["2026-11-13", -1999],
    ["2026-11-17", 100000], ["2026-11-24", -120000], ["2026-11-30", -995],
  ],
});
assert.equal(twoPages.pageCount, 2);
assert.ok(!twoPages.lines.some((line) => /Northern Lights|Page 2/.test(line.description)), "repeated headers and footers stay out of the lines");

expectReading("no balances", read(F.noBalances), {
  institution: null, start: null, end: null, opening: null, closing: null, check: "no_balances",
  lines: [["2026-11-03", 50000], ["2026-11-05", -20000]],
});
const scan = readStatementPdf([{ page: 1, items: [] }, { page: 2, items: [] }]);
assert.equal(scan.scanned, true);
assert.equal(scan.check.status, "no_lines");
assert.match(scan.unread.closingBalanceCents ?? "", /scan/);

// Totals that disagree with the lines make them unreliable even when the balances agree.
assert.equal(checkStatementArithmetic({ openingBalanceCents: 0, closingBalanceCents: 100, depositsTotalCents: 250, lines: [{ amountCents: 300 }, { amountCents: -200 }] }, "bank").status, "off");

/* ============================================ compared with a sample account */

const statementLines = chequing.lines;
const sampleAccount = [
  { _id: "b1", date: "2026-11-03", description: "DEPOSIT MEMBER DUES", amountCents: 120000 },
  { _id: "b2", date: "2026-11-06", description: "CHQ 1043", amountCents: -85000 }, // a day later in the feed
  { _id: "b3", date: "2026-11-05", description: "BC HYDRO", amountCents: -21240 },
  { _id: "b4", date: "2026-11-12", description: "E-TRANSFER RECEIVED", amountCents: 65075 },
  { _id: "b5", date: "2026-11-15", description: "PAYROLL", amountCents: -150000 },
  // The grant deposit is missing from the feed.
  { _id: "b6", date: "2026-11-28", description: "INSURANCE PREMIUM", amountCents: -52500 }, // a different amount
  { _id: "b7", date: "2026-11-30", description: "MONTHLY FEE", amountCents: -2600 },
  { _id: "b8", date: "2026-11-22", description: "BANK DRAFT", amountCents: -10000 }, // not on the statement
];
const compared = compareStatementLines(statementLines, sampleAccount);
assert.equal(compared.matchedCount, 6);
assert.deepEqual(compared.missing.map((line) => [line.date, line.amountCents]), [["2026-11-20", 250000]], "the grant deposit is on the statement only");
assert.deepEqual(compared.notOnStatement.map((line) => line._id), ["b8"]);
assert.deepEqual(compared.amountMismatches.map((entry) => [entry.statement.date, entry.bank._id, entry.differenceCents]), [["2026-11-28", "b6", 500]]);
const twin = compareStatementLines(
  [{ date: "2026-11-03", description: "Coffee", amountCents: -500 }, { date: "2026-11-03", description: "Coffee", amountCents: -500 }],
  [{ _id: "c1", date: "2026-11-03", description: "COFFEE", amountCents: -500 }],
);
assert.equal(twin.matchedCount, 1);
assert.equal(twin.missing.length, 1, "two identical lines need two bank lines");
const empty = compareStatementLines(statementLines, []);
assert.equal(empty.missing.length, statementLines.length, "with no bank lines every statement line is missing");

/* ============================================ what is kept */

const kept = cleanStatementRead({
  fileName: "nov.pdf", kind: "bank", institution: "RBC Royal Bank", accountDigits: "•••• 8901", periodStart: "2026-11-01", periodEnd: "2026-11-30",
  openingBalanceCents: 1245000, closingBalanceCents: 1369235,
  lines: statementLines.map((line) => ({ date: line.date, description: line.description, amountCents: line.amountCents })),
}, "2026-12-01T00:00:00.000Z");
assert.equal(kept.checkStatus, "balanced");
assert.equal(kept.lines?.length, 8);
assert.equal(kept.accountDigits, "8901");
const notKept = cleanStatementRead({ fileName: "nov.pdf", kind: "bank", openingBalanceCents: 1245000, closingBalanceCents: 1369000, lines: [{ date: "2026-11-03", description: "Transfer to 12345 678 9012", amountCents: 120000 }] }, "2026-12-01T00:00:00.000Z");
assert.equal(notKept.checkStatus, "off");
assert.equal(notKept.lines, undefined, "lines that don't add up are never kept");
assert.equal(notKept.lineCount, 1);
assert.equal(cleanStatementRead({ fileName: "a.pdf", kind: "bank", openingBalanceCents: 0, closingBalanceCents: 100, lines: [{ date: "2026-11-03", description: "Transfer to 12345 678 9012", amountCents: 100 }] }, "x").lines?.[0].description, "Transfer to •••• 9012");
assert.throws(() => cleanStatementRead({ fileName: "a.pdf", kind: "bank", periodStart: "2026-12-01", periodEnd: "2026-11-01" }, "x"), /start date is after/);
assert.throws(() => cleanStatementRead({ fileName: "a.pdf", kind: "bank", closingBalanceCents: 1.5 }, "x"), /valid amount/);

/* ============================================ on the portable engine */

type Row = PortableDoc & Record<string, unknown>;
const seed: Record<string, Row[]> = JSON.parse(JSON.stringify(tables));
seed.users = seed.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
const db = new MemoryDb({ seed });
const S = String(seed.users[0].societyId);
const nested = async (): Promise<never> => { throw new Error("nested"); };
// The ledger writer around the store, as both runtimes put it (it keeps the stored totals and numbers entries).
const ctxFor = (userId: string, societyId = S): PortableMutationCtx => withLedgerWriter({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${userId}`, issuer: "https://issuer.test", userId, societyId },
  capabilities: makeCapabilities({}),
  runQuery: nested,
  runMutation: nested,
});
const owner = ctxFor(String(seed.users[0]._id));
const entriesBefore = await buildStoredTotals(owner, S);
const cashId = "static_financial_cash";

// The demo's March statement is open: discard it and start March again from a PDF.
await recon.removePeriodPortable(owner, { id: DEMO_RECONCILIATION.marPeriodId });
const periodsBefore = await recon.periodsPortable(owner, { societyId: S });
const cash = periodsBefore.accounts.find((account) => account._id === cashId)!;
assert.equal(cash.nextStartDate, "2026-03-01");
assert.equal(cash.lastFour, "4821", "the account's last four digits come from the Accounts page");
const marchRows = (await db.query("financialTransactions").collect())
  .filter((row) => String(row.accountId) === cashId && String(row.date) >= "2026-03-01" && String(row.date) <= "2026-03-31" && !row.reconciliationDate)
  .sort((a, b) => String(a.date).localeCompare(String(b.date)));
assert.ok(marchRows.length >= 4, "the demo has March bank lines");
const dropped = marchRows[1];
const changed = marchRows[2];
const statementMarch = [
  ...marchRows.filter((row) => row !== dropped).map((row) => ({
    date: String(row.date),
    description: String(row.description ?? "Bank line"),
    amountCents: row === changed ? Number(row.amountCents) - 1000 : Number(row.amountCents),
  })),
  { date: "2026-03-17", description: "STATEMENT ONLY - WIRE FEE", amountCents: -2500 },
].sort((a, b) => a.date.localeCompare(b.date));
const opening = Number(cash.nextBeginningBalanceCents);
const closing = opening + statementMarch.reduce((sum, line) => sum + line.amountCents, 0);
const periodId = String(await recon.startPeriodPortable(owner, {
  societyId: S, accountId: cashId, endDate: "2026-03-31", endingBalanceCents: closing,
  statementRead: { fileName: "march.pdf", kind: "bank", institution: "Riverbank Credit Union", accountDigits: "4821", periodStart: "2026-03-01", periodEnd: "2026-03-31", openingBalanceCents: opening, closingBalanceCents: closing, lines: statementMarch },
}));
const started = await db.get(periodId, "reconciliationPeriods");
assert.equal(started?.status, "in_progress", "a PDF read never completes a reconciliation by itself");
assert.equal((started?.statementRead as { lines?: unknown[] }).lines?.length, statementMarch.length);
const periodsAfter = await recon.periodsPortable(owner, { societyId: S });
const listed = periodsAfter.periods.find((period) => String(period._id) === periodId);
assert.equal(listed?.hasStatementRead, true);
assert.equal((listed as Record<string, unknown>).statementRead, undefined, "the statement list doesn't carry the PDF's lines");
assert.equal(marchRows.filter((row) => row.reconciledAtISO).length, (await db.query("financialTransactions").collect()).filter((row) => marchRows.some((m) => m._id === row._id) && row.reconciledAtISO).length, "nothing is ticked off from the PDF");

const view = await recon.statementPortable(owner, { id: periodId });
const comparison = view.statementPdf?.comparison;
assert.ok(comparison, "lines that add up are compared");
assert.deepEqual(comparison!.missing.map((line) => line.description), ["STATEMENT ONLY - WIRE FEE"]);
assert.deepEqual(comparison!.notOnStatement.map((line) => line._id), [String(dropped._id)]);
assert.deepEqual(comparison!.amountMismatches.map((entry) => [entry.bank._id, entry.differenceCents]), [[String(changed._id), -1000]]);
assert.equal(view.statementPdf?.checkStatus, "balanced");
assert.equal(view.statementPdf?.accountDigits, "4821");

// Adding the missing line: marked with the statement, refused when it can't belong to it.
const missingLines = comparison!.missing.map((line) => ({ date: line.date, description: line.description, amountCents: line.amountCents }));
await assert.rejects(bank.importStatementPortable(owner, { societyId: S, accountId: cashId, format: "pdf", fileName: "march.pdf", lines: missingLines }), /from its reconciliation/);
await assert.rejects(
  bank.importStatementPortable(owner, { societyId: S, accountId: cashId, format: "pdf", fileName: "march.pdf", reconciliationPeriodId: periodId, lines: [{ date: "2026-04-02", description: "Later", amountCents: -100 }] }),
  /dated inside this reconciliation/,
);
const otherAccount = periodsAfter.accounts.find((account) => account._id !== cashId && account.accountType === "Bank");
if (otherAccount) {
  await assert.rejects(bank.importStatementPortable(owner, { societyId: S, accountId: otherAccount._id, format: "pdf", fileName: "march.pdf", reconciliationPeriodId: periodId, lines: missingLines }), /another account/);
}
await assert.rejects(bank.importStatementPortable(owner, { societyId: S, accountId: cashId, format: "pdf", fileName: "march.pdf", reconciliationPeriodId: DEMO_RECONCILIATION.janPeriodId, lines: [{ date: "2026-01-10", description: "x", amountCents: -100 }] }), /completed/);
const added = await bank.importStatementPortable(owner, { societyId: S, accountId: cashId, format: "pdf", fileName: "march.pdf", reconciliationPeriodId: periodId, lines: missingLines });
assert.equal(added.inserted, 1);
const importRow = await db.get(String(added.importId), "bankStatementImports");
assert.equal(importRow?.reconciliationPeriodId, periodId);
assert.equal(importRow?.format, "pdf");
const afterAdd = await recon.statementPortable(owner, { id: periodId });
assert.equal(afterAdd.statementPdf?.comparison?.missing.length, 0, "the added line now matches");
assert.equal(afterAdd.statementPdf?.comparison?.matchedCount, comparison!.matchedCount + 1);
const undone = await bank.undoImportPortable(owner, { importId: String(added.importId) });
assert.equal(undone.job.status, "done", "the added lines come off through Undo import");
assert.equal((await recon.statementPortable(owner, { id: periodId })).statementPdf?.comparison?.missing.length, 1);

// Added from the PDF again and categorized: the line posts like any bank line, numbered and kept in the stored totals.
const readded = await bank.importStatementPortable(owner, { societyId: S, accountId: cashId, format: "pdf", fileName: "march.pdf", reconciliationPeriodId: periodId, lines: missingLines });
assert.equal(readded.inserted, 1);
const fee = (await db.query("financialTransactions").collect()).find((row) => String(row.importId ?? row.bankStatementImportId ?? "") === String(readded.importId) || (row.description === "STATEMENT ONLY - WIRE FEE" && !row.deletedAtISO && !row.removedAtISO))!;
assert.ok(fee, "the added line is in the bank lines");
await db.patch(String(fee._id), { category: "Bank fees", accountingAccountId: "static_financial_facilities_expense" });
const backfillResult = async (id: string) => {
  const result = await backfillFinancialTransactionsToJournalPortable(owner, { societyId: S, transactionIds: [id], includeBeforeOpening: true });
  return { result, entry: (await postedJournalForTransaction(owner, id)).entries[0] };
};
const posting = await backfillResult(String(fee._id));
assert.ok(posting.entry, `categorizing posts the line (${JSON.stringify(posting.result)})`);
const postedFromPdf = await assertStoredTotalsIntact(owner, S, "statement PDF", entriesBefore);
console.log(`PASS a line added from a PDF and categorized posts with its number, in the stored totals (${postedFromPdf} entries checked)`);

// Another workspace can't add to this statement.
const strangerSociety = await db.insert("societies", { name: "Other workspace" });
const strangerId = await db.insert("users", { societyId: strangerSociety, displayName: "Outsider", email: "out@example.test", role: "Owner", status: "Active", authIssuer: "https://issuer.test", authSubject: "sub-outsider" });
const strangerAccount = await db.insert("financialAccounts", { societyId: strangerSociety, connectionId: "static_connection_other", name: "Their chequing", currency: "CAD", accountType: "Bank", balanceCents: 0, isRestricted: false });
// (Membership itself is the stage-2 probe's to check: this test runtime trusts its whole local file.)
const stranger = ctxFor(strangerId, strangerSociety);
await assert.rejects(
  bank.importStatementPortable(stranger, { societyId: strangerSociety, accountId: strangerAccount, format: "pdf", fileName: "x.pdf", reconciliationPeriodId: periodId, lines: missingLines }),
  /not found/,
  "another workspace's import can't be tied to this workspace's statement",
);

/* ============================================ a real PDF, drawn and read back */

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
const widthOf = (text: string) => font.widthOfTextAtSize(text, F.FONT_SIZE);
for (const page of F.fixturePages(F.twoPages, widthOf)) {
  const drawn = pdf.addPage([612, 792]);
  for (const item of page.items) drawn.drawText(item.str.replace(/[·]/g, "-"), { x: item.x, y: item.y, size: F.FONT_SIZE, font });
}
const bytes = await pdf.save();
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const document = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
const pages: StatementPageInput[] = [];
for (let number = 1; number <= document.numPages; number++) {
  const page = await document.getPage(number);
  const content = await page.getTextContent();
  const items = content.items.flatMap((item) => ("str" in item ? [{ str: item.str, x: Number(item.transform[4]), y: Number(item.transform[5]), w: Number(item.width), h: Math.abs(Number(item.height || item.transform[3])) }] : []));
  pages.push({ page: number, items });
}
await document.destroy();
const fromPdf = readStatementPdf(pages);
assert.equal(fromPdf.fields.closingBalanceCents?.value, 254481, "the closing balance reads back from a real PDF");
assert.equal(fromPdf.fields.openingBalanceCents?.value, 300000);
assert.equal(fromPdf.fields.periodEnd?.value, "2026-11-30");
assert.equal(fromPdf.check.status, "balanced", fromPdf.check.message);
assert.deepEqual(fromPdf.lines.map((line) => line.amountCents), twoPages.lines.map((line) => line.amountCents));

console.log("statement PDF checks passed");
