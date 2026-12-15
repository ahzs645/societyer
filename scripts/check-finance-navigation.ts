/**
 * Finance navigation: the sidebar's finance sections, the tab rows across
 * the finance pages and the way back from a detail page.
 *
 * - The sections come in the order a treasurer works, each short.
 * - Every finance route in the router (mirrored by the interface route
 *   manifest, which test:interface-route-coverage keeps equal to main.tsx)
 *   highlights the sidebar row it belongs to: its own, the row whose tab it
 *   is, or the row that claims its address. A new finance route fails here
 *   until it is given a place.
 * - A page that gained a row of its own keeps the same module, permission
 *   and organization gates as the row that used to lead to it, so no row
 *   appears for someone who could not reach the page before.
 * - Tab rows stay short enough for a desktop and only link to finance pages.
 * - Old addresses (?tab=, /financials/receipts) still land on their page.
 */
import assert from "node:assert/strict";
import { RESOLVED_NAV_TREE, breadcrumbTrailForPath, navParentForRoute, navRouteForPath, type NavTreeParentNode } from "../src/lib/navTree";
import { ROUTE_IDENTITY, resolveRouteIdentity } from "../src/lib/routeIdentity";
import { INTERFACE_ROUTES } from "../tests/helpers/interfaceRoutes";
import { BANKING_TABS, BOOKS_TAB_GROUPS, FINANCIALS_TABS, FINANCIALS_VIEW_PATHS, PAYMENTS_TABS, booksTabForPath } from "../src/features/financials/components/financeTabs";
import { pathTabTarget } from "../src/hooks/usePathTab";
import { financeRecordHref } from "../src/features/financials/financeRecordLinks";
import { matchPath } from "react-router-dom";

const SECTION_ORDER = ["finance", "finance-money-in", "finance-money-out", "finance-banking", "finance-books", "finance-year-end", "finance-payroll"];
const sections = RESOLVED_NAV_TREE.filter((node): node is NavTreeParentNode => node.kind === "parent" && node.area === "finance");
assert.deepEqual(sections.map((node) => node.id), SECTION_ORDER, "finance sections in the order a treasurer works");
assert.deepEqual(
  sections.map((node) => node.label),
  ["Finance", "Money in", "Money out", "Banking", "Books", "Year-end", "Payroll"],
);
for (const section of sections) {
  // "About six": a section may run to eight when module-gated pages are all on.
  assert.ok(section.children.length <= 8, `${section.label} has ${section.children.length} rows`);
}
const rowsOf = (id: string) => sections.find((node) => node.id === id)!.children.map((child) => child.to);
assert.ok(rowsOf("finance-banking")[0] === "/app/financials/transactions", "Transactions is Banking's first row");
assert.deepEqual(rowsOf("finance"), ["/app/financials"], "the finance home is one row; the Board report is its second view, not a row of its own");

const moneyIn = rowsOf("finance-money-in");
assert.equal(moneyIn[moneyIn.indexOf("/app/agreements") + 1], "/app/agreements/review", "Contract review follows Agreements");

/** Where each finance route's sidebar highlight lands (route pattern → row). */
const OWNER: Record<string, string> = {
  "/app/financials": "/app/financials",
  "/app/financials/board-report": "/app/financials",
  "/app/invoices": "/app/invoices",
  "/app/invoices/customers": "/app/invoices/customers",
  "/app/financials/online-payments": "/app/financials/online-payments",
  "/app/receipts": "/app/receipts",
  "/app/grants": "/app/grants",
  "/app/grants/sources": "/app/grants",
  "/app/grants/sources/:libraryKey": "/app/grants",
  "/app/grants/:id": "/app/grants",
  "/app/grants/:id/edit": "/app/grants",
  "/app/agreements": "/app/agreements",
  "/app/agreements/review": "/app/agreements/review",
  "/app/agreements/:id": "/app/agreements",
  "/app/membership": "/app/membership",
  "/app/bills": "/app/bills",
  "/app/bills/vendors": "/app/bills/vendors",
  "/app/approvals": "/app/approvals",
  "/app/financials/payment-batches": "/app/financials/payment-batches",
  // The cheque register highlights Payment batches; the pre-authorized debits page, Vendors.
  "/app/financials/cheques": "/app/financials/payment-batches",
  "/app/financials/pre-authorized-debits": "/app/bills/vendors",
  "/app/payouts": "/app/payouts",
  "/app/spend-budgets": "/app/spend-budgets",
  "/app/financials/receipt-inbox": "/app/financials/receipt-inbox",
  "/app/dividends": "/app/dividends",
  "/app/financials/transactions": "/app/financials/transactions",
  "/app/financials/subscriptions": "/app/financials/transactions",
  "/app/financials/accounts": "/app/financials/accounts",
  "/app/corporate-cards": "/app/corporate-cards",
  "/app/investments": "/app/investments",
  "/app/reconciliation": "/app/reconciliation",
  "/app/transaction-rules": "/app/transaction-rules",
  "/app/financials/tags": "/app/transaction-rules",
  "/app/financials/imported": "/app/financials/imported",
  "/app/financials/wave/:resourceType": "/app/financials/imported",
  "/app/financials/wave/:resourceType/:resourceId": "/app/financials/imported",
  "/app/financials/wave/account/:resourceId": "/app/financials/imported",
  "/app/finance-imports": "/app/financials/imported",
  "/app/financials/reports": "/app/financials/reports",
  "/app/financials/reports/catalog": "/app/financials/reports",
  "/app/financials/reports/:report": "/app/financials/reports",
  "/app/financials/journal-entries": "/app/financials/journal-entries",
  "/app/financials/recurring-schedules": "/app/financials/journal-entries",
  "/app/financials/chart-of-accounts": "/app/financials/chart-of-accounts",
  "/app/financials/budgets": "/app/financials/budgets",
  "/app/financials/planning": "/app/financials/budgets",
  "/app/financials/sales-tax": "/app/financials/sales-tax",
  "/app/financials/accounting": "/app/financials/accounting",
  "/app/financials/change-log": "/app/financials/change-log",
  "/app/financials/books-settings": "/app/financials/books-settings",
  "/app/financials/year-end-close": "/app/financials/year-end-close",
  "/app/financials/year-end": "/app/financials/year-end",
  "/app/financials/fy/:fiscalYear": "/app/financials/year-end",
  "/app/payroll": "/app/payroll",
  "/app/payroll/calculator": "/app/payroll/calculator",
  // In the Assets section (finance pages that sit with the organization's property).
  "/app/assets": "/app/assets",
  "/app/assets/:id": "/app/assets",
  "/app/assets/verification/:runId": "/app/assets",
  "/app/inventory": "/app/inventory",
};
/** Old addresses that only redirect: they never render, so they need no row. */
const REDIRECTS = new Set(["/app/financials/receipts", "/app/treasurer"]);

const financeRoutes = INTERFACE_ROUTES.filter((route) => {
  if (route.kind !== "app") return false;
  const pattern = route.pattern;
  if (pattern.startsWith("/app/financials") || pattern.startsWith("/app/finance-")) return true;
  const identity = resolveRouteIdentity(pattern.split("/:")[0]);
  return identity?.group === "finance" || pattern === "/app/dividends";
});
assert.ok(financeRoutes.length >= 50, `expected the finance routes, found ${financeRoutes.length}`);
const unplaced: string[] = [];
for (const route of financeRoutes) {
  if (REDIRECTS.has(route.pattern)) continue;
  const expected = OWNER[route.pattern];
  if (!expected) {
    unplaced.push(route.pattern);
    continue;
  }
  const path = route.path.replace(/^\/demo/, "").split(/[?#]/)[0];
  assert.equal(navRouteForPath(path), expected, `${route.pattern} (${path}) highlights ${expected}`);
  assert.ok(navParentForRoute(expected), `${expected} is a sidebar row`);
}
assert.deepEqual(unplaced, [], `finance routes with no sidebar place: give each a row, a tab (also) or an address claim (match) in navConfig, then list it here`);
for (const [pattern, owner] of Object.entries(OWNER)) {
  assert.ok(INTERFACE_ROUTES.some((route) => route.pattern === pattern), `${pattern} is still routed`);
  assert.ok(ROUTE_IDENTITY[owner], `${owner} has a route identity`);
}

/**
 * Pages that used to be reached only through another row (its tabs, or its
 * page): their new row must not be shown more widely than that row was.
 */
const FORMERLY_REACHED_THROUGH: Record<string, string> = {
  "/app/financials/transactions": "/app/financials",
  "/app/financials/subscriptions": "/app/financials",
  "/app/financials/imported": "/app/financials",
  "/app/financials/receipt-inbox": "/app/financials",
  "/app/transaction-rules": "/app/financials",
  "/app/financials/tags": "/app/financials",
  "/app/invoices/customers": "/app/invoices",
  "/app/financials/online-payments": "/app/invoices",
  "/app/financials/payment-batches": "/app/bills",
  "/app/financials/reports": "/app/financials/accounting",
  "/app/financials/journal-entries": "/app/financials/accounting",
  "/app/financials/recurring-schedules": "/app/financials/accounting",
  "/app/financials/chart-of-accounts": "/app/financials/accounting",
  "/app/financials/budgets": "/app/financials/accounting",
  "/app/financials/planning": "/app/financials/accounting",
  "/app/financials/sales-tax": "/app/financials/accounting",
  "/app/financials/change-log": "/app/financials/accounting",
  "/app/financials/books-settings": "/app/financials/accounting",
  "/app/financials/year-end-close": "/app/financials/accounting",
  "/app/payroll/calculator": "/app/payroll",
};
const gates = (path: string) => {
  const identity = ROUTE_IDENTITY[path];
  assert.ok(identity, `${path} has a route identity`);
  return { module: identity.module ?? null, permission: identity.permission ?? null, entityKinds: identity.entityKinds ?? null, legalForms: identity.legalForms ?? null };
};
for (const [page, through] of Object.entries(FORMERLY_REACHED_THROUGH)) {
  const own = gates(page);
  const before = gates(through);
  // Narrower is fine (payment batches need Bills on); wider is not.
  if (before.module) assert.equal(own.module, before.module, `${page} keeps ${through}'s module gate`);
  if (before.permission) assert.equal(own.permission, before.permission, `${page} keeps ${through}'s permission gate`);
  if (before.entityKinds) assert.deepEqual(own.entityKinds, before.entityKinds, `${page} keeps ${through}'s organization gate`);
  if (before.legalForms) assert.deepEqual(own.legalForms, before.legalForms, `${page} keeps ${through}'s legal-form gate`);
}
// Pages that were rows before keep exactly the gates they had.
assert.deepEqual(gates("/app/financials/payment-batches"), { module: "bills", permission: null, entityKinds: null, legalForms: null });
assert.deepEqual(gates("/app/dividends").entityKinds, ["corporation"]);
assert.equal(gates("/app/receipts").module, "donationReceipts");
assert.equal(gates("/app/membership").module, "membershipBilling");
assert.deepEqual(gates("/app/agreements/review"), gates("/app/agreements"));
assert.equal(gates("/app/reconciliation").module, "reconciliation");
assert.equal(gates("/app/payroll").module, "payroll");

// Names that say how look-alike pages differ.
assert.equal(ROUTE_IDENTITY["/app/financials/receipt-inbox"].label, "Receipt inbox");
assert.equal(ROUTE_IDENTITY["/app/receipts"].label, "Donation receipts");
// The Treasurer's report was folded into Financials: its address only redirects, and Board report is a view of the finance home.
assert.equal(ROUTE_IDENTITY["/app/treasurer"], undefined, "the old Treasurer's report address is only a redirect");
assert.equal(ROUTE_IDENTITY["/app/financials/board-report"].label, "Board report");
assert.ok(INTERFACE_ROUTES.some((route) => route.pattern === "/app/treasurer" && route.redirectTo === "/demo/app/financials/board-report"), "the old Treasurer's report address redirects to the Board report");
assert.deepEqual(gates("/app/financials/board-report"), gates("/app/financials"), "the Board report shows to exactly the people who see the finance home");
assert.ok(!sections.some((node) => node.children.some((child) => child.to === "/app/treasurer" || child.to === "/app/financials/board-report")), "no sidebar row of its own");
assert.equal(ROUTE_IDENTITY["/app/financials/receipts"], undefined, "the old receipt inbox address is only a redirect");
assert.equal(ROUTE_IDENTITY["/app/finance-imports"], undefined, "Finance imports is a view of Imported data, not a page of its own");

// Tab rows: short, and only to finance pages.
assert.ok(BANKING_TABS.length <= 5);
for (const tab of BANKING_TABS) assert.ok(navRouteForPath(tab.to.split("?")[0]), `${tab.to} has a sidebar row`);
// Payment batches and the cheque register are one tab row under one sidebar row; both pages are in the command palette.
for (const tab of PAYMENTS_TABS) {
  assert.equal(navRouteForPath(tab.to), "/app/financials/payment-batches", `${tab.label} highlights Payment batches`);
  assert.ok(ROUTE_IDENTITY[tab.to], `${tab.label} is a page the command palette lists`);
}
assert.equal(navRouteForPath("/app/financials/pre-authorized-debits"), "/app/bills/vendors", "Pre-authorized debits highlights Vendors");
assert.ok(ROUTE_IDENTITY["/app/financials/pre-authorized-debits"], "Pre-authorized debits is a page the command palette lists");
for (const group of BOOKS_TAB_GROUPS) {
  assert.ok(group.tabs.length >= 2 && group.tabs.length <= 4, `${group.label} has ${group.tabs.length} tabs`);
  for (const tab of group.tabs) {
    const path = tab.to.split("?")[0];
    assert.ok(INTERFACE_ROUTES.some((route) => route.pattern === path || (route.pattern === "/app/financials/reports/:report" && path.startsWith("/app/financials/reports/"))), `${tab.to} is routed`);
    assert.equal(booksTabForPath(path)?.tab.id, tab.id, `${tab.to} marks its own tab`);
  }
}
assert.equal(booksTabForPath("/app/financials/reports/profit-and-loss")?.tab.id, "reports");
assert.equal(booksTabForPath("/app/financials/reports/catalog")?.tab.id, "report-catalog");
assert.equal(booksTabForPath("/app/financials/year-end-close")?.tab.id, "year-end-close");
assert.equal(booksTabForPath("/app/financials/year-end")?.tab.id, "year-end");
assert.equal(booksTabForPath("/app/financials/transactions"), null);

// Financials' views: own addresses, and older ?tab= links move to them.
assert.deepEqual(pathTabTarget("transactions", FINANCIALS_TABS, "overview", "/app/financials", FINANCIALS_VIEW_PATHS), { pathname: "/app/financials/transactions", tabParam: null });
assert.deepEqual(pathTabTarget("overview", FINANCIALS_TABS, "overview", "/app/financials", FINANCIALS_VIEW_PATHS), { pathname: "/app/financials", tabParam: null });
assert.deepEqual(pathTabTarget("imported", FINANCIALS_TABS, "overview", "/app/financials", FINANCIALS_VIEW_PATHS), { pathname: "/app/financials/imported", tabParam: null });
assert.deepEqual(pathTabTarget("board-report", FINANCIALS_TABS, "overview", "/app/financials", FINANCIALS_VIEW_PATHS), { pathname: "/app/financials/board-report", tabParam: null });
assert.equal(navRouteForPath("/app/financials/board-report"), "/app/financials", "the Board report highlights the finance home's row");
const INVOICE_TABS = ["all", "drafts", "customers", "statements", "catalog"] as const;
const INVOICE_PATHS = { customers: "/app/invoices/customers", statements: "/app/invoices/customers" };
assert.deepEqual(pathTabTarget("statements", INVOICE_TABS, "all", "/app/invoices", INVOICE_PATHS), { pathname: "/app/invoices/customers", tabParam: "statements" });
assert.deepEqual(pathTabTarget("customers", INVOICE_TABS, "all", "/app/invoices", INVOICE_PATHS), { pathname: "/app/invoices/customers", tabParam: null });
assert.deepEqual(pathTabTarget("drafts", INVOICE_TABS, "all", "/app/invoices", INVOICE_PATHS), { pathname: "/app/invoices", tabParam: "drafts" });
assert.ok(INTERFACE_ROUTES.some((route) => route.pattern === "/app/financials/receipts" && route.redirectTo === "/demo/app/financials/receipt-inbox"), "the old receipt inbox address redirects");

// Getting back: a detail page's crumbs lead to the row that owns it.
assert.deepEqual(breadcrumbTrailForPath("/app/financials/fy/2025-2026")?.map((crumb) => crumb.label), ["Year-end", "Year-end reports"]);
assert.equal(breadcrumbTrailForPath("/app/financials/fy/2025-2026")?.[1]?.to, "/app/financials/year-end");
assert.deepEqual(breadcrumbTrailForPath("/app/grants/abc")?.map((crumb) => crumb.label), ["Money in", "Grants"]);
assert.deepEqual(breadcrumbTrailForPath("/app/financials/reports/balance-sheet")?.map((crumb) => crumb.label), ["Books", "Financial reports"]);
assert.equal(breadcrumbTrailForPath("/app/financials/transactions"), null, "a sidebar page needs no crumbs");

// Links between records: every record a finance screen names opens a routed page.
for (const table of ["journalEntries", "bills", "invoices", "financialTransactions", "financialAccounts", "paymentBatches", "expenseReports", "reconciliationPeriods", "payRuns", "payrollCalculations", "adjustingEntries", "yearEndCloses", "booksSettings", "accountingFiscalPeriods", "documents"]) {
  const href = financeRecordHref(table, "abc 1");
  assert.ok(href, `${table} has a page`);
  const pathname = href.split("?")[0];
  assert.ok(INTERFACE_ROUTES.some((route) => matchPath({ path: route.pattern, end: true }, pathname)), `${table} opens ${pathname}, a routed page`);
  if (href.includes("?")) assert.ok(href.includes("abc%201"), `${table}'s id is encoded`);
}
assert.equal(financeRecordHref("ledgerChanges", "x"), null, "a record with no page of its own is not a link");
assert.equal(financeRecordHref("bills", null), null);

console.log(`Finance navigation: ${sections.length} sections, ${sections.reduce((sum, node) => sum + node.children.length, 0)} rows; ${financeRoutes.length} finance routes placed; ${BOOKS_TAB_GROUPS.length} books tab groups, ${BANKING_TABS.length} banking tabs.`);
