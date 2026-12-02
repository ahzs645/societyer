// Statement and books file readers on small synthetic fixtures
// (fixtures/finance-import): OFX 1.x / 2.x / QFX / QBO, the Canadian bank
// CSV layouts and their detection, saved-layout signatures, duplicate
// planning, the QuickBooks / Xero / Wave ledger exports, chart lists, the
// mapping suggestions, and Bank of Canada rates. Offline: no network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseOfx, looksLikeOfx, lastFourDigits } from "../shared/financeImport/ofx";
import { applyBankCsvMapping, bankCsvSignature, detectBankCsv, validateBankCsvMapping } from "../shared/financeImport/bankCsv";
import { parseCsv, parseDateCell, parseMoneyCents, inferDateOrder } from "../shared/financeImport/tabular";
import { planStatementImport, fitIdOf } from "../shared/financeImport/bankImportPlan";
import { looksLikeChart, parseChartRows, parseLedgerRows, resolveLedger, sectionForTypeLabel, splitAccountLabel } from "../shared/financeImport/ledgerFile";
import { mappedSections, mappingProblems, suggestAccountMappings } from "../shared/financeImport/booksMapping";
import { convertCents, parseValetRates, quoteRate, rateToMicros, validateDailyRates } from "../shared/exchangeRates";

const fixture = (name: string) => readFileSync(new URL(`../fixtures/finance-import/${name}`, import.meta.url), "utf8");

/* ------------------------------------------------ money, dates, CSV */

assert.equal(parseMoneyCents("1,234.56"), 123456);
assert.equal(parseMoneyCents("$1,234.56"), 123456);
assert.equal(parseMoneyCents("(12.00)"), -1200);
assert.equal(parseMoneyCents("12.00-"), -1200);
assert.equal(parseMoneyCents("-0.50"), -50);
assert.equal(parseMoneyCents("12.00 DR"), -1200, "statement DR is money out");
assert.equal(parseMoneyCents("12.00 CR"), 1200);
assert.equal(parseMoneyCents("12.00 CR", { ledger: true }), -1200, "ledger CR is a credit");
assert.equal(parseMoneyCents("1 234,56"), 123456, "decimal comma");
assert.equal(parseMoneyCents("abc"), null);
assert.equal(parseMoneyCents("12.34.56"), null);
assert.equal(parseMoneyCents(""), null);
assert.equal(parseDateCell("2026-03-14"), "2026-03-14");
assert.equal(parseDateCell("20260314"), "2026-03-14");
assert.equal(parseDateCell("14-Mar-2026"), "2026-03-14");
assert.equal(parseDateCell("15 Jan 2026"), "2026-01-15");
assert.equal(parseDateCell("Jan 15, 2026"), "2026-01-15");
assert.equal(parseDateCell("03/04/2026", "mdy"), "2026-03-04");
assert.equal(parseDateCell("03/04/2026", "dmy"), "2026-04-03");
assert.equal(parseDateCell("02/30/2026"), null, "no Feb 30");
assert.equal(parseDateCell("Beginning Balance"), null);
assert.equal(inferDateOrder(["01/02/2026", "25/02/2026"]), "dmy");
assert.equal(inferDateOrder(["01/02/2026", "02/25/2026"]), "mdy");
assert.deepEqual(parseCsv('a,"b, c","d ""q"""\n\n1,"multi\nline",3\n'), [["a", "b, c", 'd "q"'], ["1", "multi\nline", "3"]]);
assert.deepEqual(parseCsv("a;b;c\n1;2;3"), [["a", "b", "c"], ["1", "2", "3"]], "semicolon files");
assert.throws(() => parseCsv('a,"open'), /quoted/);
assert.throws(() => parseCsv("x".repeat(5_000_001)), /too large/);
assert.throws(() => parseCsv(Array.from({ length: 70 }, (_, i) => `c${i}`).join(",")), /columns/);

/* ------------------------------------------------ OFX */

const v1 = parseOfx(fixture("chequing-v1.ofx"));
assert.equal(v1.version, "sgml");
assert.equal(v1.organization, "Example Credit Union");
assert.equal(v1.statements.length, 1);
const statement = v1.statements[0];
assert.deepEqual([statement.kind, statement.currency, lastFourDigits(statement.accountId), statement.accountType], ["bank", "CAD", "6789", "CHECKING"]);
assert.deepEqual([statement.ledgerBalanceCents, statement.ledgerBalanceDate, statement.startDate, statement.endDate], [239485, "2026-02-28", "2026-02-01", "2026-02-28"]);
assert.equal(statement.transactions.length, 6);
assert.deepEqual(statement.transactions.map((t) => t.amountCents), [-4520, -500, -500, 125000, -30000, -495]);
assert.equal(statement.transactions[0].description, "COFFEE ROASTERS · POS PURCHASE");
assert.equal(statement.transactions[3].name, "GRANT DEPOSIT & DONATION", "entities decoded");
assert.equal(statement.transactions[4].checkNumber, "1042");
assert.equal(statement.transactions[0].date, "2026-02-03", "date part of DTPOSTED with a time zone");

const v2 = parseOfx(fixture("card-v2.qfx"));
assert.equal(v2.version, "xml");
assert.equal(v2.intuitBankId, "00000");
assert.deepEqual([v2.statements[0].kind, lastFourDigits(v2.statements[0].accountId)], ["creditcard", "4417"]);
assert.deepEqual(v2.statements[0].transactions.map((t) => [t.fitId, t.amountCents]), [["CC-2026-03-02-001", -8999], ["CC-2026-03-05-001", 50000], ["CC-2026-03-08-001", -1234]]);
assert.equal(v2.statements[0].ledgerBalanceCents, -60233);

const qbo = parseOfx(fixture("chequing.qbo"));
assert.equal(qbo.intuitBankId, "3000");
assert.deepEqual(qbo.statements[0].transactions.map((t) => [t.date, t.amountCents, t.fitId]), [["2026-03-02", -6000, "QB-1"], ["2026-03-16", 7500, "QB-2"]], "one-line QBO file");
assert.equal(looksLikeOfx("Date,Amount\n"), false);
assert.throws(() => parseOfx("Date,Amount\n2026-01-01,1"), /doesn't look like/);
assert.throws(() => parseOfx("OFXHEADER:100\n<OFX><SIGNONMSGSRSV1></SIGNONMSGSRSV1></OFX>"), /no bank or credit card statement/);
assert.throws(() => parseOfx(`OFXHEADER:100\n<OFX>${"<A>".repeat(60)}`), /nested too deeply/);

/* ------------------------------------------------ bank CSV layouts */

const detected = (name: string) => detectBankCsv(fixture(name));
const parsed = (name: string) => {
  const result = detected(name);
  assert.ok(result.mapping, `${name} maps itself`);
  return { detection: result, ...applyBankCsvMapping(result.rows, result.mapping) };
};

const vancity = parsed("vancity.csv");
assert.deepEqual([vancity.detection.source, vancity.detection.layoutId, vancity.detection.institution], ["known", "vancity", "Vancity"]);
assert.deepEqual(vancity.rows.map((row) => [row.date, row.amountCents]), [["2026-02-03", -4520], ["2026-02-10", 125000], ["2026-02-15", -30000], ["2026-03-01", 8000]]);
assert.equal(vancity.rows[2].reference, "1042");

const td = parsed("td.csv");
assert.equal(td.detection.layoutId, "td");
assert.deepEqual(td.rows.map((row) => [row.date, row.amountCents, row.description]), [["2026-03-02", -8999, "WEB HOSTING CO"], ["2026-03-05", 50000, "DEPOSIT"], ["2026-03-13", -1234, "SUPPLIES, OFFICE"]]);

const rbc = parsed("rbc.csv");
assert.equal(rbc.detection.layoutId, "rbc");
assert.deepEqual(rbc.rows.map((row) => [row.date, row.amountCents, row.description]), [["2026-03-02", -8999, "WEB HOSTING CO"], ["2026-03-05", 50000, "DEPOSIT · MOBILE"], ["2026-03-14", -15000, "CHEQUE"]]);

const scotia = parsed("scotiabank.csv");
assert.equal(scotia.detection.layoutId, "scotiabank");
assert.deepEqual(scotia.rows.map((row) => row.amountCents), [-8999, 50000], "Debit / Credit type column sets the sign");

const scotiaLegacy = parsed("scotiabank-legacy.csv");
assert.equal(scotiaLegacy.detection.layoutId, "scotiabank-legacy");
assert.deepEqual(scotiaLegacy.rows.map((row) => [row.amountCents, row.description]), [[-8999, "WEB HOSTING CO · ONLINE"], [50000, "DEPOSIT"]]);

const bmo = parsed("bmo.csv");
assert.equal(bmo.detection.layoutId, "bmo", "header found below BMO's preamble");
assert.deepEqual(bmo.rows.map((row) => [row.date, row.amountCents]), [["2026-03-02", -8999], ["2026-03-05", 50000]]);

const cibc = parsed("cibc.csv");
assert.equal(cibc.detection.layoutId, "cibc");
assert.deepEqual(cibc.rows.map((row) => row.amountCents), [-8999, 50000]);

const other = parsed("other-bank.csv");
assert.equal(other.detection.source, "header", "an unknown bank is read from its header names");
assert.deepEqual(other.rows.map((row) => [row.date, row.amountCents, row.description]), [["2026-03-02", -8999, "Web Hosting Co"], ["2026-03-05", 50000, "Deposit"]]);

// A layout saved under the file's signature wins over detection.
const signature = bankCsvSignature(parseCsv(fixture("other-bank.csv")));
assert.ok(signature.startsWith("header:posted on|payee|memo"));
const saved = detectBankCsv(fixture("other-bank.csv"), [{ _id: "m1", name: "Credit union chequing", signature, mapping: { ...other.detection.mapping!, descriptionColumns: [1, 2] } }]);
assert.deepEqual([saved.source, saved.savedMappingId, saved.label], ["saved", "m1", "Credit union chequing"]);
assert.equal(applyBankCsvMapping(saved.rows, saved.mapping!).rows[0].description, "Web Hosting Co · March plan");
assert.equal(bankCsvSignature(parseCsv(fixture("td.csv"))), bankCsvSignature(parseCsv("04/01/2026,OTHER PAYEE,1.00,,5.00")), "headerless files sign by shape");
assert.deepEqual(validateBankCsvMapping({ skipRows: 0, hasHeaderRow: true, dateColumn: 0, dateOrder: "auto", descriptionColumns: [1], amountMode: "split" }, 5), ["Choose the money out and money in columns."]);
const flipped = applyBankCsvMapping(parseCsv("Date,Desc,Amount\n2026-03-02,Purchase,89.99"), { skipRows: 0, hasHeaderRow: true, dateColumn: 0, dateOrder: "auto", descriptionColumns: [1], amountMode: "signed", amountColumn: 2, invertSign: true });
assert.equal(flipped.rows[0].amountCents, -8999, "card downloads with purchases as positive");
const unreadable = applyBankCsvMapping(parseCsv("Date,Desc,Amount\nsoon,Purchase,1.00\n2026-03-02,Ok,abc"), { skipRows: 0, hasHeaderRow: true, dateColumn: 0, dateOrder: "auto", descriptionColumns: [1], amountMode: "signed", amountColumn: 2 });
assert.deepEqual(unreadable.skipped.map((row) => row.reason), ["“soon” is not a date", "no amount"]);

/* ------------------------------------------------ duplicate planning */

const fileLines = statement.transactions.map((t) => ({ date: t.date, amountCents: t.amountCents, description: t.description, fitId: t.fitId }));
let plan = planStatementImport("acct1", [], fileLines);
assert.equal(plan.counts.new, 6);
assert.equal(fitIdOf(plan.lines[0].externalId), "90000001");
const stored = plan.lines.map((line) => ({ externalId: line.externalId, ...fileLines[line.index] }));
plan = planStatementImport("acct1", stored, fileLines);
assert.equal(plan.counts.duplicate, 6, "same file again: all duplicates by bank id");
// The bank re-issued its ids (some do between downloads): matched by date, amount and description, counted.
plan = planStatementImport("acct1", stored, fileLines.map((line) => ({ ...line, fitId: `new-${line.fitId}` })));
assert.equal(plan.counts.duplicate, 6);
// Two identical $5.00 coffees on one day: a file with both adds only the one missing.
plan = planStatementImport("acct1", stored.filter((line) => line.fitId !== "90000003").map((line) => ({ ...line, externalId: `csv:${line.date}` })), fileLines.map(({ fitId: _drop, ...line }) => line));
assert.deepEqual([plan.counts.new, plan.counts.duplicate], [1, 5]);
// Lines another source described differently: possible duplicates.
plan = planStatementImport("acct1", [{ externalId: "wave-1", date: "2026-02-10", amountCents: 125000, description: "Deposit - grant" }], fileLines);
assert.equal(plan.lines[3].status, "possible_duplicate");
// Closed books.
plan = planStatementImport("acct1", [], fileLines, { closeDate: "2026-02-10" });
assert.deepEqual([plan.counts.closed_books, plan.counts.new], [4, 2]);
plan = planStatementImport("acct1", [], [...fileLines, fileLines[0]]);
assert.equal(plan.lines[6].reason, "listed twice in this file");
assert.equal(planStatementImport("acct1", [], [{ date: "2026-13-01", amountCents: 1, description: "x" }]).counts.invalid, 1);

/* ------------------------------------------------ books: QuickBooks General Ledger (sectioned, one amount column) */

const qboGl = parseLedgerRows(parseCsv(fixture("qbo-general-ledger.csv")));
assert.deepEqual([qboGl.systemGuess, qboGl.layout, qboGl.amountStyle], ["quickbooks", "sectioned", "amount"]);
assert.deepEqual(qboGl.accounts.map((a) => [a.name, a.section]), [
  ["Chequing", "Bank"],
  ["Accounts Payable (A/P)", "Liability"],
  ["Opening Balance Equity", "Equity"],
  ["Donations", "Income"],
  ["Office supplies", "Expense"],
  ["Utilities", "Expense"],
]);
assert.equal(qboGl.entries.length, 4, "each transaction once, its lines gathered from every account section");
assert.deepEqual([qboGl.firstDate, qboGl.lastDate], ["2026-01-05", "2026-02-01"]);
assert.equal(qboGl.openingBalances.length, 3);
const qboSections = new Map(qboGl.accounts.map((a) => [a.key, a.section]));
const qboResolved = resolveLedger(qboGl, (key) => qboSections.get(key));
assert.equal(qboResolved.convention, "natural", "QuickBooks shows amounts in each account's own direction");
assert.equal(qboResolved.unbalancedCount, 0);
const deposit = qboResolved.entries.find((entry) => entry.type === "Deposit")!;
assert.deepEqual(deposit.lines.map((l) => [l.accountKey, l.side, l.amountCents]), [["Chequing", "debit", 50000], ["Donations", "credit", 50000]]);
assert.deepEqual(qboResolved.openingBalances.map((o) => [o.accountKey, o.side, o.amountCents]), [["Chequing", "debit", 100000], ["Accounts Payable (A/P)", "credit", 8000], ["Opening Balance Equity", "credit", 92000]]);
// Stable keys: the same file read again gives the same keys.
assert.deepEqual(parseLedgerRows(parseCsv(fixture("qbo-general-ledger.csv"))).entries.map((e) => e.key), qboGl.entries.map((e) => e.key));

/* ------------------------------------------------ books: QuickBooks Journal report (dates filled down) */

const qboJournal = parseLedgerRows(parseCsv(fixture("qbo-journal.csv")));
assert.deepEqual([qboJournal.layout, qboJournal.amountStyle, qboJournal.entries.length], ["journal", "debit_credit", 2]);
assert.deepEqual(qboJournal.entries[1].lines.map((l) => [l.accountKey, l.debitCents, l.creditCents]), [["Professional fees", 100000, 0], ["Accrued liabilities", 0, 100000]]);
assert.equal(qboJournal.entries[1].reference, "JE-1");
assert.equal(resolveLedger(qboJournal, () => undefined).unbalancedCount, 0);

/* ------------------------------------------------ books: Xero General Ledger (sectioned, debit/credit, codes) */

const xeroGl = parseLedgerRows(parseCsv(fixture("xero-general-ledger.csv")));
assert.deepEqual([xeroGl.systemGuess, xeroGl.layout, xeroGl.amountStyle], ["xero", "sectioned", "debit_credit"]);
assert.deepEqual(xeroGl.accounts.map((a) => [a.name, a.code]), [["Business Bank Account", "090"], ["Donations", "260"], ["Office Expenses", "429"], ["Owner A Funds Introduced", "970"]]);
assert.equal(xeroGl.entries.length, 2);
const xeroResolved = resolveLedger(xeroGl, () => undefined);
assert.equal(xeroResolved.unbalancedCount, 0);
assert.deepEqual(xeroResolved.openingBalances.map((o) => [o.side, o.amountCents]), [["debit", 100000], ["credit", 100000]]);

/* ------------------------------------------------ books: Wave Account Transactions (transaction ids, types) */

const wave = parseLedgerRows(parseCsv(fixture("wave-account-transactions.csv")));
assert.deepEqual([wave.systemGuess, wave.layout, wave.entries.length], ["wave", "journal", 3]);
assert.deepEqual(wave.entries.map((e) => e.key), ["tx:W-1001", "tx:W-1002", "tx:W-1003"]);
assert.deepEqual(Object.fromEntries(wave.accounts.map((a) => [a.name, a.section])), { Chequing: "Bank", Donations: "Income", "Office Supplies": "Expense", Visa: "Credit", Software: "Expense" });
assert.equal(wave.entries[1].memo, "Paper · Printer paper", "transaction and line descriptions joined");
assert.equal(resolveLedger(wave, () => undefined).unbalancedCount, 0);

/* ------------------------------------------------ books: a journal with a USD column */

const usd = parseLedgerRows(parseCsv(fixture("xero-journal-usd.csv")));
assert.equal(usd.homeCurrencyAmounts, false);
assert.deepEqual(usd.entries[0].lines.map((l) => l.currency), ["USD", "USD"]);
assert.deepEqual(usd.accounts.map((a) => [a.name, a.code]), [["Business Bank Account", "090"], ["Sponsorships", "265"], ["Bank Fees", "404"]]);
assert.throws(() => parseLedgerRows([["Name", "Email"], ["A", "b"]]), /No header row/);

/* ------------------------------------------------ chart lists and mapping */

const qboChart = parseChartRows(parseCsv(fixture("qbo-account-list.csv")));
assert.ok(looksLikeChart(parseCsv(fixture("qbo-account-list.csv"))));
assert.deepEqual(qboChart.accounts.map((a) => [a.name, a.section]), [
  ["Chequing", "Bank"], ["Accounts Receivable (A/R)", "Asset"], ["Accounts Payable (A/P)", "Liability"], ["Visa", "Credit"],
  ["Opening Balance Equity", "Equity"], ["Donations", "Income"], ["Office supplies", "Expense"], ["Utilities", "Expense"],
]);
const xeroChart = parseChartRows(parseCsv(fixture("xero-chart-of-accounts.csv")));
assert.deepEqual(xeroChart.accounts.map((a) => [a.code, a.name, a.section]), [["090", "Business Bank Account", "Bank"], ["260", "Donations", "Income"], ["429", "Office Expenses", "Expense"], ["800", "Accounts Payable", "Liability"], ["970", "Owner A Funds Introduced", "Equity"]]);
assert.equal(sectionForTypeLabel("Sales Taxes on Sales and Purchases"), "Liability");
assert.equal(sectionForTypeLabel("Other Current Assets"), "Asset");
assert.equal(sectionForTypeLabel("Cost of Goods Sold"), "Expense");
assert.deepEqual(splitAccountLabel("1000 Chequing", true), { code: "1000", name: "Chequing" });
assert.deepEqual(splitAccountLabel("2026 Grant", false), { name: "2026 Grant" });

const chart = [
  { _id: "a1000", code: "1000", name: "Cash and bank", accountType: "Asset" },
  { _id: "a4000", code: "4000", name: "Donations and fundraising", accountType: "Income" },
  { _id: "a5000", code: "5000", name: "Office supplies", accountType: "Expense" },
];
const suggestions = suggestAccountMappings(qboGl.accounts, chart, [{ externalAccountName: "Chequing", financialAccountId: "a1000" }]);
const choice = (name: string) => suggestions.find((row) => row.source.name === name)!.choice;
assert.deepEqual(choice("Chequing"), { kind: "existing", accountId: "a1000", reason: "saved" });
assert.deepEqual(choice("Office supplies"), { kind: "existing", accountId: "a5000", reason: "name" });
assert.deepEqual(choice("Donations"), { kind: "create", name: "Donations", section: "Income" });
assert.deepEqual(mappingProblems(suggestions, chart), []);
assert.equal(mappedSections(suggestions, chart).get("Chequing"), "Asset");
assert.deepEqual(mappingProblems([{ source: qboGl.accounts[0], choice: { kind: "create", name: "X", code: "1000", section: null } }], chart), ["Choose the type of the new account “X”.", "Account code 1000 is already used."]);

/* ------------------------------------------------ Bank of Canada rates */

const rates = parseValetRates(JSON.parse(fixture("boc-valet-sample.json")));
assert.equal(rates.length, 9, "blank, malformed and undated values are dropped");
const storedRates = validateDailyRates(rates);
assert.equal(rateToMicros("1.3954"), 1_395_400);
assert.equal(rateToMicros("0.009150"), 9_150);
assert.equal(rateToMicros("0.0000785"), 79);
assert.deepEqual(quoteRate(storedRates, "USD", "CAD", "2026-01-12"), { from: "USD", to: "CAD", rate: "1.4000", rateMicros: 1_400_000, asOfDate: "2026-01-12", source: "Bank of Canada" });
assert.equal(quoteRate(storedRates, "USD", "CAD", "2026-01-11")?.asOfDate, "2026-01-09", "a weekend uses Friday's rate");
assert.equal(quoteRate(storedRates, "USD", "CAD", "2026-01-30"), null, "no rate more than a week old");
assert.equal(quoteRate(storedRates, "CAD", "USD", "2026-01-12")?.rate, "0.7142857143");
assert.equal(quoteRate(storedRates, "EUR", "USD", "2026-01-12")?.rate, "1.0857142857", "cross rate through CAD");
assert.equal(convertCents(25000, "1.4000"), 35000);
assert.equal(convertCents(-1, "1.5"), -2, "half away from zero");
assert.throws(() => parseValetRates({ nothing: true }), /no rates/);
assert.throws(() => validateDailyRates([{ currency: "CAD", date: "2026-01-01", rate: "1" }]), /foreign currency/);

console.log("finance import parsers: OFX/QFX/QBO, 8 bank CSV layouts, duplicates, QuickBooks/Xero/Wave ledgers, charts, mapping and Bank of Canada rates OK");
