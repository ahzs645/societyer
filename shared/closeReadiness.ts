/**
 * What to look at before closing a fiscal period or locking the books through
 * a date: each bank or card account's reconciliation through that date, bank
 * lines nobody categorized, and draft journal entries, bills and invoices
 * dated in the period. Every item links to where it is fixed. Warnings don't
 * stop a close; closing past them needs a reason, which is kept in the books
 * change log.
 */

import { statementRangeLabel } from "./reconciliationPeriods";

export type ReadinessItem = {
  key: string;
  status: "ok" | "warn";
  label: string;
  detail?: string;
  href?: string;
  linkLabel?: string;
};

export type ReadinessAccount = {
  _id: string;
  name: string;
  /** End of the latest completed statement, if any. */
  reconciledThrough?: string;
  /** The first statement up to the close date that is still open or out of balance. */
  problem?: { periodId: string; startDate: string; endDate: string; status: "in_progress" | "out_of_balance" };
};

export type ReadinessInput = {
  endDate: string;
  accounts: readonly ReadinessAccount[];
  uncategorizedCount: number;
  /** More bank lines than were read; the count is a floor. */
  uncategorizedCapped?: boolean;
  draftEntryCount: number;
  draftBillCount: number;
  draftInvoiceCount: number;
};

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-CA")} ${count === 1 ? one : many}`;

function shortDate(iso: string) {
  return statementRangeLabel(iso, iso).split(" – ")[1];
}

export function closeReadinessItems(input: ReadinessInput): ReadinessItem[] {
  const through = shortDate(input.endDate);
  const items: ReadinessItem[] = [];
  for (const account of input.accounts) {
    const href = account.problem
      ? `/app/reconciliation?account=${encodeURIComponent(account._id)}&period=${encodeURIComponent(account.problem.periodId)}`
      : `/app/reconciliation?account=${encodeURIComponent(account._id)}`;
    if (account.problem) {
      const range = statementRangeLabel(account.problem.startDate, account.problem.endDate);
      items.push({
        key: `account:${account._id}`,
        status: "warn",
        label: `${account.name}: the ${range} statement ${account.problem.status === "in_progress" ? "is still in progress" : "no longer balances"}`,
        detail: account.problem.status === "in_progress" ? "Finish it so the account is reconciled through the close date." : "A line in it changed after it was completed. Reopen it and complete it again.",
        href,
        linkLabel: "Open the statement",
      });
      continue;
    }
    const reconciled = Boolean(account.reconciledThrough && account.reconciledThrough >= input.endDate);
    items.push({
      key: `account:${account._id}`,
      status: reconciled ? "ok" : "warn",
      label: reconciled
        ? `${account.name}: reconciled through ${shortDate(account.reconciledThrough!)}`
        : account.reconciledThrough
          ? `${account.name}: reconciled only through ${shortDate(account.reconciledThrough)}`
          : `${account.name}: not reconciled yet`,
      ...(reconciled ? {} : { detail: `Reconcile its statements through ${through}.`, href, linkLabel: "Reconcile" }),
    });
  }
  const count = (key: string, n: number, okLabel: string, warnLabel: string, detail: string, href: string, linkLabel: string) => {
    items.push(n > 0 ? { key, status: "warn", label: warnLabel, detail, href, linkLabel } : { key, status: "ok", label: okLabel });
  };
  count(
    "uncategorized",
    input.uncategorizedCount,
    "Every bank line is categorized",
    `${input.uncategorizedCapped ? "More than " : ""}${plural(input.uncategorizedCount, "bank line")} not categorized yet`,
    "Uncategorized lines leave money out of the reports for this period.",
    "/app/financials?tab=transactions",
    "Categorize",
  );
  count(
    "draft-entries",
    input.draftEntryCount,
    "No draft journal entries",
    `${plural(input.draftEntryCount, "draft journal entry", "draft journal entries")} dated in the period`,
    "Drafts aren't in the books. Post or delete them before closing.",
    "/app/financials/journal-entries",
    "Review entries",
  );
  count(
    "draft-bills",
    input.draftBillCount,
    "No draft bills",
    `${plural(input.draftBillCount, "draft bill")} dated in the period`,
    "A draft bill isn't in the books yet.",
    "/app/bills",
    "Review bills",
  );
  count(
    "draft-invoices",
    input.draftInvoiceCount,
    "No draft invoices",
    `${plural(input.draftInvoiceCount, "draft invoice")} dated in the period`,
    "A draft invoice isn't in the books yet.",
    "/app/invoices",
    "Review invoices",
  );
  return items;
}

export function readinessWarnings(items: readonly ReadinessItem[]): ReadinessItem[] {
  return items.filter((item) => item.status === "warn");
}

/** The note kept in the books change log when a period is closed past warnings. */
export function overrideNote(items: readonly ReadinessItem[], reason: string): string {
  const warnings = readinessWarnings(items).map((item) => item.label);
  return `${reason.trim()} (closed with ${plural(warnings.length, "open item")}: ${warnings.join("; ")})`.slice(0, 2000);
}
