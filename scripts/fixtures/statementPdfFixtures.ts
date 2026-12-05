/**
 * Synthetic bank and card statements for scripts/check-statement-pdf.ts, as
 * the strings and positions a PDF text layer gives (no real statement is
 * ever committed). Each page is a list of lines; each line a list of cells
 * placed at an x position, left-aligned or right-aligned (amount columns).
 * `fixturePages` turns them into text-layer items with a width function, so
 * the same layout can also be drawn into a real PDF and read back.
 */
import type { StatementPageInput } from "../../shared/statementPdf";

export type FixtureCell = { t: string; x: number; r?: boolean };
export type FixtureLine = FixtureCell[];
export type FixturePage = FixtureLine[];

const LEFT = 40;
export const PAGE_TOP = 760;
export const LINE_STEP = 13;
export const FONT_SIZE = 9;

/** A line of one or more cells; a plain string is one cell at the left margin. */
export function line(...cells: Array<FixtureCell | string>): FixtureLine {
  return cells.map((cell) => (typeof cell === "string" ? { t: cell, x: LEFT } : cell));
}
export const at = (x: number, t: string): FixtureCell => ({ t, x });
export const right = (x: number, t: string): FixtureCell => ({ t, x, r: true });

export function fixturePages(pages: FixturePage[], widthOf: (text: string) => number = (text) => text.length * 5): StatementPageInput[] {
  return pages.map((page, pageIndex) => ({
    page: pageIndex + 1,
    items: page.flatMap((cells, lineIndex) =>
      cells.filter((cell) => cell.t).map((cell) => {
        const w = widthOf(cell.t);
        return { str: cell.t, x: cell.r ? cell.x - w : cell.x, y: PAGE_TOP - lineIndex * LINE_STEP, w, h: FONT_SIZE };
      })),
  }));
}

/* ----------------------------------------------- 1. Two-column chequing statement (English) */

const C2 = { date: 40, desc: 92, out: 360, in: 440, bal: 540 };
const header2 = line(at(C2.date, "Date"), at(C2.desc, "Description"), right(C2.out, "Withdrawals ($)"), right(C2.in, "Deposits ($)"), right(C2.bal, "Balance ($)"));
const row2 = (date: string, desc: string, out: string, inn: string, bal: string) =>
  line(at(C2.date, date), at(C2.desc, desc), right(C2.out, out), right(C2.in, inn), right(C2.bal, bal));

export const twoColumnChequing: FixturePage[] = [[
  line("RBC Royal Bank"),
  line("Business Account Statement"),
  line("Riverside Community Society", at(380, "Account number: 01234-5678901")),
  line("Statement period: Nov 1 to Nov 30, 2026"),
  line(),
  line("Summary of your account"),
  line(at(40, "Opening balance on November 1, 2026"), right(300, "$12,450.00")),
  line(at(40, "Total deposits (3)"), right(300, "+ 4,350.75")),
  line(at(40, "Total withdrawals (5)"), right(300, "- 3,108.40")),
  line(at(40, "Closing balance on November 30, 2026"), right(300, "= $13,692.35")),
  line(),
  header2,
  row2("Nov 1", "Opening balance", "", "", "12,450.00"),
  row2("Nov 3", "Deposit - Member dues", "", "1,200.00", "13,650.00"),
  row2("Nov 5", "Cheque #1043", "850.00", "", ""),
  row2("", "Online banking payment", "212.40", "", "12,587.60"),
  line(at(C2.desc, "BC HYDRO - ACCOUNT 2210")),
  row2("Nov 12", "e-Transfer received", "", "650.75", "13,238.35"),
  row2("Nov 15", "Payroll", "1,500.00", "", "11,738.35"),
  line(at(C2.desc, "Pay period ending Nov 14")),
  row2("Nov 20", "Grant deposit - City of", "", "2,500.00", "14,238.35"),
  line(at(C2.desc, "Riverside community fund")),
  row2("Nov 28", "Insurance premium", "520.00", "", "13,718.35"),
  row2("Nov 30", "Monthly fee", "26.00", "", "13,692.35"),
  row2("Nov 30", "Closing balance", "", "", "13,692.35"),
]];

/* ----------------------------------------------- 2. Single signed-amount column, ISO dates */

const C1 = { date: 40, desc: 110, amt: 420, bal: 540 };
const header1 = line(at(C1.date, "Date"), at(C1.desc, "Transaction details"), right(C1.amt, "Amount"), right(C1.bal, "Balance"));
const row1 = (date: string, desc: string, amt: string, bal: string) => line(at(C1.date, date), at(C1.desc, desc), right(C1.amt, amt), right(C1.bal, bal));

export const singleSignedIso: FixturePage[] = [[
  line("Riverbank Credit Union"),
  line("Member statement"),
  line("Account no. 4821"),
  line("From 2026-11-01 To 2026-11-30"),
  line(),
  header1,
  row1("", "Balance forward", "", "5,000.00"),
  row1("2026-11-02", "POS PURCHASE STAPLES #214", "45.67-", "4,954.33"),
  row1("2026-11-04", "DEPOSIT", "1,000.00", "5,954.33"),
  row1("2026-11-09", "PREAUTHORIZED DEBIT TELUS", "88.20-", "5,866.13"),
  row1("2026-11-18", "SERVICE CHARGE", "12.00-", "5,854.13"),
  row1("", "Ending balance", "", "5,854.13"),
]];

/* ----------------------------------------------- 3. Period ending, DR / CR markers, day-first dates */

export const periodEndingDrCr: FixturePage[] = [[
  line("Prairie Valley Credit Union"),
  line("For the period ending November 30, 2026"),
  line("Acct # XXXX-XX-7712"),
  line(at(40, "Balance on November 1, 2026: previous balance"), right(320, "2,000.00")),
  line(),
  line(at(40, "Date"), at(100, "Particulars"), right(420, "Amount"), right(540, "Balance")),
  line(at(40, "03 Nov"), at(100, "Cheque 211"), right(420, "300.00 DR"), right(540, "1,700.00 CR")),
  line(at(40, "10 Nov"), at(100, "Transfer in"), right(420, "450.50 CR"), right(540, "2,150.50 CR")),
  line(at(40, "21 Nov"), at(100, "Bank charge"), right(420, "7.50 DR"), right(540, "2,143.00 CR")),
  line(),
  line(at(40, "Closing balance"), right(320, "2,143.00 CR")),
]];

/* ----------------------------------------------- 4. French, two-column, decimal commas */

const CF = { date: 40, desc: 92, out: 360, in: 440, bal: 540 };
const rowFr = (date: string, desc: string, out: string, inn: string, bal: string) =>
  line(at(CF.date, date), at(CF.desc, desc), right(CF.out, out), right(CF.in, inn), right(CF.bal, bal));

export const frenchDesjardins: FixturePage[] = [[
  line("Desjardins"),
  line("Caisse populaire de Saint-Boniface"),
  line("Relevé de compte · Folio 123456"),
  line("Période du 1er novembre au 30 novembre 2026"),
  line(),
  line(at(40, "Solde d'ouverture"), right(300, "1 234,56 $")),
  line(at(40, "Total des dépôts"), right(300, "2 000,00 $")),
  line(at(40, "Total des retraits"), right(300, "567,89 $")),
  line(at(40, "Solde de clôture"), right(300, "2 666,67 $")),
  line(),
  line(at(CF.date, "Date"), at(CF.desc, "Description"), right(CF.out, "Retraits"), right(CF.in, "Dépôts"), right(CF.bal, "Solde")),
  rowFr("03 nov", "Dépôt - cotisations", "", "2 000,00", "3 234,56"),
  rowFr("12 nov", "Hydro-Québec", "467,89", "", "2 766,67"),
  rowFr("29 nov", "Frais mensuels", "100,00", "", "2 666,67"),
]];

/* ----------------------------------------------- 5. Credit card */

const CC = { trans: 40, post: 110, desc: 175, amt: 540 };
const rowCc = (trans: string, post: string, desc: string, amt: string) => line(at(CC.trans, trans), at(CC.post, post), at(CC.desc, desc), right(CC.amt, amt));

export const creditCard: FixturePage[] = [[
  line("Riverbank Credit Union Visa"),
  line("Business credit card statement"),
  line("Card number 4500 XXXX XXXX 4417"),
  line("Statement period Oct 16, 2026 - Nov 15, 2026"),
  line(at(40, "Previous balance"), right(300, "$512.30")),
  line(at(40, "Payments & credits"), right(300, "-$512.30")),
  line(at(40, "Purchases & debits"), right(300, "$845.10")),
  line(at(40, "New balance"), right(300, "$845.10")),
  line(at(40, "Minimum payment"), right(300, "$10.00")),
  line(at(40, "Payment due date Dec 6, 2026")),
  line(at(40, "Credit limit $5,000.00")),
  line(),
  line(at(CC.trans, "Trans. date"), at(CC.post, "Post date"), at(CC.desc, "Description"), right(CC.amt, "Amount ($)")),
  rowCc("Oct 20", "Oct 21", "STAPLES #214 PRINCE GEORGE", "120.45"),
  rowCc("Oct 28", "Oct 29", "PAYMENT - THANK YOU", "-512.30"),
  rowCc("Nov 2", "Nov 3", "ZOOM.US 888-799-9666", "199.99"),
  rowCc("Nov 14", "Nov 15", "NEW BALANCE STORE #22 VANCOUVER", "524.66"),
]];

/* ----------------------------------------------- 6. A period crossing a year end, parentheses */

export const yearEnd: FixturePage[] = [[
  line("Scotiabank"),
  line("Statement period: Dec 15, 2026 to Jan 14, 2027"),
  line("Account 12345 00987-65"),
  line(),
  line(at(40, "Date"), at(100, "Description"), right(420, "Amount"), right(540, "Balance")),
  line(at(40, "Dec 15"), at(100, "Opening balance"), right(540, "800.00")),
  line(at(40, "Dec 20"), at(100, "Rent payment"), right(420, "(600.00)"), right(540, "200.00")),
  line(at(40, "Dec 31"), at(100, "Interest"), right(420, "0.42"), right(540, "200.42")),
  line(at(40, "Jan 3"), at(100, "Deposit"), right(420, "1,500.00"), right(540, "1,700.42")),
  line(at(40, "Jan 14"), at(100, "Closing balance"), right(540, "1,700.42")),
]];

/* ----------------------------------------------- 7. A statement whose lines do not add up */

export const doesNotAddUp: FixturePage[] = [[
  line("TD Canada Trust"),
  line("Statement period: Nov 1 to Nov 30, 2026"),
  line(at(40, "Opening balance"), right(300, "1,000.00")),
  line(at(40, "Closing balance"), right(300, "1,150.00")),
  line(),
  header1,
  row1("Nov 4", "DEPOSIT", "300.00", ""),
  row1("Nov 9", "CHQ#00102", "-125.00", ""),
]];

/* ----------------------------------------------- 8. Two pages with repeated headers and footers */

const banner = (page: number) => [
  line("Northern Lights Credit Union"),
  line("Statement of account", at(380, `Page ${page} of 2`)),
  line("Account number: 7788-001234", at(380, "Nov 1 to Nov 30, 2026")),
];
const footer = line("Northern Lights Credit Union · 100 Main St · Prince George BC · 1-800-555-0100");

export const twoPages: FixturePage[] = [
  [
    ...banner(1),
    line("Statement period: Nov 1 to Nov 30, 2026"),
    line(),
    header2,
    row2("Nov 1", "Opening balance", "", "", "3,000.00"),
    row2("Nov 2", "Deposit", "", "250.00", "3,250.00"),
    row2("Nov 6", "Cheque #88", "400.00", "", "2,850.00"),
    row2("Nov 9", "Pre-authorized debit", "75.25", "", "2,774.75"),
    line(at(C2.desc, "FORTISBC GAS")),
    row2("Nov 13", "Point of sale purchase", "19.99", "", "2,754.76"),
    row2("", "Balance carried forward", "", "", "2,754.76"),
    line(),
    footer,
  ],
  [
    ...banner(2),
    line(),
    header2,
    row2("", "Balance brought forward", "", "", "2,754.76"),
    row2("Nov 17", "Deposit", "", "1,000.00", "3,754.76"),
    row2("Nov 24", "Cheque #89", "1,200.00", "", "2,554.76"),
    row2("Nov 30", "Service charge", "9.95", "", "2,544.81"),
    row2("", "Closing totals", "1,705.19", "1,250.00", ""),
    row2("Nov 30", "Closing balance", "", "", "2,544.81"),
    line(),
    footer,
  ],
];

/* ----------------------------------------------- 9. No recognizable balances */

export const noBalances: FixturePage[] = [[
  line("Account activity"),
  line("Printed Dec 2, 2026"),
  line(),
  header1,
  row1("2026-11-03", "Deposit", "500.00", "1,500.00"),
  row1("2026-11-05", "Withdrawal", "-200.00", "1,300.00"),
  line(at(40, "Available balance"), right(420, "1,300.00")),
]];
