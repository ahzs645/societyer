/**
 * Employee self-service for payroll: personal pay page links, the
 * date-of-birth question, the employee's own statements and T4 copies,
 * requests that wait for approval, statement deliveries and the
 * administrator's controls. Proves that:
 *
 * - a link for one employee reads only that employee's statements, never
 *   another employee's or another workspace's;
 * - an expired or revoked link reads nothing, and a session never moves to
 *   another link;
 * - five wrong dates of birth lock the link (and tell the administrators);
 * - links and sessions are stored only as hashes;
 * - bank details are never returned in full;
 * - an employee's submission changes no payroll data until approved;
 * - finance roles without payroll access (Treasurer, Bookkeeper, Accountant)
 *   and Directors still cannot read statements or requests.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx, PortablePrincipal } from "../shared/portable/ctx";
import * as selfService from "../shared/functions/payrollSelfService";
import { forEmployeePortable } from "../shared/functions/payStatements";
import { exportTablePagePortable } from "../shared/functions/exports";
import { requireFunctionAction } from "../shared/functions/actionPolicy";
import {
  birthDateMatches,
  buildT4EmployeeCopies,
  checkedBankRequest,
  cleanStoredT4Slip,
  EMPLOYEE_PAY_MAX_ATTEMPTS,
  employeePayLinkState,
  hashEmployeePaySecret,
  maskedSin,
  statementFileName,
  t4EmployeeCopyReport,
  uniqueFileNames,
} from "../shared/payrollSelfService";
import { resolutionCalendarDate, resolutionTimeZone } from "../shared/writtenResolutionEvidence";

const user = (id: string, societyId: string, role: string) => ({ _id: id, societyId, role, status: "Active", displayName: id, authIssuer: "https://issuer.test", authSubject: `sub-${id}` });

function statement(employeeId: string, name: string, payDate: string, netCents: number, employer = "North Paper Society") {
  return {
    schemaVersion: 1,
    calculationId: "",
    calculationVersion: 1,
    statementNumber: "",
    status: "finalized",
    employer: { name: employer, address: "1 Press Lane, Victoria BC" },
    employee: { employeeId, name, provinceOfEmployment: "BC" },
    currency: "CAD",
    periodStart: "2026-11-15",
    periodEnd: "2026-11-28",
    payDate,
    runType: "regular",
    earnings: [],
    totals: { grossCents: 200000, taxableCents: 200000, cashCents: 200000, nonCashTaxableCents: 0, nonTaxableCashCents: 0, cppEmployeeCents: 10000, cpp2EmployeeCents: 0, eiEmployeeCents: 3000, incomeTaxCents: 25000, otherDeductionsCents: 0, netCents, cppEmployerCents: 10000, cpp2EmployerCents: 0, eiEmployerCents: 4200, employerCostCents: 214200 },
    otherDeductions: [],
    employerCosts: [],
    yearToDate: { year: Number(payDate.slice(0, 4)), grossCents: 4800000, cashCents: 4800000, taxableCents: 4800000, cppEmployeeCents: 240000, cpp2EmployeeCents: 0, eiEmployeeCents: 72000, incomeTaxCents: 600000, netCents: 3888000, pensionableCents: 4800000, insurableCents: 4800000 },
    rules: { edition: "2026", method: "option-1", sources: [], explanations: [] },
    warnings: [],
  };
}

function calculation(id: string, societyId: string, payDate: string, people: Array<[string, string, number]>, status = "finalized") {
  return {
    _id: id,
    societyId,
    version: 1,
    status,
    payDate,
    year: Number(payDate.slice(0, 4)),
    employeeIds: people.map(([employeeId]) => employeeId),
    inputJson: "{}",
    resultJson: JSON.stringify({ employees: people.map(([employeeId, name, net]) => ({ employeeId, employeeName: name, warnings: [], blockers: [], statement: statement(employeeId, name, payDate, net) })) }),
    createdAtISO: "2026-11-28T00:00:00.000Z",
    updatedAtISO: "2026-11-28T00:00:00.000Z",
  };
}

const db = new MemoryDb({
  seed: {
    societies: [{ _id: "s1", name: "North Paper Society" }, { _id: "s2", name: "Other Workspace" }],
    users: [
      user("owner", "s1", "Owner"), user("admin", "s1", "Admin"), user("treasurer", "s1", "Treasurer"),
      user("bookkeeper", "s1", "Bookkeeper"), user("accountant", "s1", "Accountant"), user("director", "s1", "Director"),
      user("owner2", "s2", "Owner"),
    ],
    employees: [
      { _id: "ana", societyId: "s1", firstName: "Ana", lastName: "Lee", email: "ana@example.test", birthDate: "1990-04-02", addressLine1: "9 Old Road", city: "Victoria", province: "BC", postalCode: "V8V 1A1", country: "CA", role: "Editor", startDate: "2025-01-01", employmentType: "PartTime", cppExempt: false, eiExempt: false },
      { _id: "ben", societyId: "s1", firstName: "Ben", lastName: "Ortiz", birthDate: "1985-01-01", role: "Writer", startDate: "2025-01-01", employmentType: "Casual", cppExempt: false, eiExempt: false },
      { _id: "dee", societyId: "s1", firstName: "Dee", lastName: "Nobirth", email: "dee@example.test", role: "Writer", startDate: "2025-01-01", employmentType: "Casual", cppExempt: false, eiExempt: false },
      { _id: "cat", societyId: "s2", firstName: "Cat", lastName: "Other", email: "cat@example.test", birthDate: "1990-04-02", role: "Clerk", startDate: "2025-01-01", employmentType: "FullTime", cppExempt: false, eiExempt: false },
    ],
    payrollCalculations: [
      calculation("calc1", "s1", "2026-11-28", [["ana", "Ana Lee", 161000], ["ben", "Ben Ortiz", 150000], ["dee", "Dee Nobirth", 140000]]),
      calculation("calc-draft", "s1", "2026-12-12", [["ana", "Ana Lee", 999999]], "draft"),
      calculation("calc2", "s2", "2026-11-28", [["cat", "Cat Other", 170000]]),
    ],
    payStatements: [
      { _id: "imp-ana", societyId: "s1", employeeId: "ana", provider: "Wave", providerStatementKey: "w-1", periodStart: "2026-10-01", periodEnd: "2026-10-14", payDate: "2026-10-15", statement: statement("ana", "Ana Lee", "2026-10-15", 160000), createdAtISO: "x", updatedAtISO: "x" },
      { _id: "imp-ben", societyId: "s1", employeeId: "ben", provider: "Wave", providerStatementKey: "w-2", periodStart: "2026-10-01", periodEnd: "2026-10-14", payDate: "2026-10-15", statement: statement("ben", "Ben Ortiz", "2026-10-15", 150000), createdAtISO: "x", updatedAtISO: "x" },
      { _id: "imp-cat", societyId: "s2", employeeId: "cat", provider: "Wave", providerStatementKey: "w-3", periodStart: "2026-10-01", periodEnd: "2026-10-14", payDate: "2026-10-15", statement: statement("cat", "Cat Other", "2026-10-15", 170000, "Other Workspace"), createdAtISO: "x", updatedAtISO: "x" },
    ],
    payrollEmployerProfiles: [{ _id: "employer-2026", societyId: "s1", year: 2026, payDates: ["2026-12-12", "2026-12-26"] }, { _id: "employer-2027", societyId: "s1", year: 2027, payDates: ["2027-01-09"] }],
    secretVaultItems: [{ _id: "vault-ana", societyId: "s1", name: "Bank details: Ana Lee", service: "Bank account", credentialType: "bank_account", storageMode: "stored_encrypted", secretEncrypted: "v1.sealed.ana", secretPreview: "003 · •••45 · ••••6789", status: "Active", sensitivity: "high", accessLevel: "restricted", createdAtISO: "x", updatedAtISO: "x" }],
    paymentPayees: [{ _id: "payee-ana", societyId: "s1", name: "Ana Lee", kind: "employee", employeeId: "ana", bankingVaultItemId: "vault-ana", bankingMasked: { institution: "003", transitMasked: "•••45", accountMasked: "••••6789" }, status: "active", createdAtISO: "x", updatedAtISO: "x" }],
  },
});

const capabilities = makeCapabilities({});
const ctxFor = (principal: PortablePrincipal): PortableMutationCtx => ({
  db,
  principal,
  capabilities,
  runQuery: async () => { throw new Error("Unexpected nested query"); },
  runMutation: async () => { throw new Error("Unexpected nested mutation"); },
});
const as = (userId: string, societyId = "s1") => ctxFor({ kind: "user", runtime: "test", assurance: "verified-jwt", subject: `sub-${userId}`, issuer: "https://issuer.test", userId, societyId });
const anonymous = ctxFor({ kind: "anonymous", runtime: "test", assurance: "none" });
const owner = as("owner");
const today = resolutionCalendarDate(new Date().toISOString(), resolutionTimeZone((await db.get("s1"))!))!;
const year = Number(today.slice(0, 4));
const rows = async (table: string) => db.query(table).collect();

/* ------------------------------------------------------- pure rules */
assert.equal(birthDateMatches("1990-04-02", "1990-04-02"), true);
assert.equal(birthDateMatches("1990-04-02", "1990-4-2"), false, "only real YYYY-MM-DD dates compare");
assert.equal(birthDateMatches(undefined, "1990-04-02"), false, "no stored date of birth never matches");
assert.equal(maskedSin("782"), "*** *** 782");
assert.equal(employeePayLinkState({ expiresAtISO: "2000-01-01T00:00:00.000Z" }, new Date().toISOString()), "expired");
const bank = checkedBankRequest({ institution: "003", transit: "12345", account: "1234567890" });
assert.equal(bank.summary.includes("1234567890"), false, "the bank summary never holds the full account");
assert.equal(bank.masked.accountMasked, "••••7890");
assert.throws(() => checkedBankRequest({ institution: "3", transit: "12345", account: "1" }), /three digits/);
assert.deepEqual(uniqueFileNames(["A.pdf", "A.pdf", "B.pdf"]), ["A.pdf", "A (2).pdf", "B.pdf"]);
assert.equal(statementFileName({ employee: { employeeId: "x", name: "Zoë Ann Lee", provinceOfEmployment: "BC" }, payDate: "2026-11-28" }), "Lee, Zoë Ann - pay statement 2026-11-28.pdf");

/* -------------------------------------- invite: hashed, one active link */
await assert.rejects(() => selfService.invitePortable(owner, { societyId: "s1", employeeId: "dee" }), /date of birth/, "an employee without a date of birth can't be invited");
const first = await selfService.invitePortable(owner, { societyId: "s1", employeeId: "ana" });
assert.match(first.token, /^emp_[a-f0-9]{64}$/);
const stored = (await rows("payrollEmployeeLinks"))[0];
assert.equal(stored.tokenHash, await hashEmployeePaySecret(first.token), "the link is stored as its SHA-256 hash");
assert.ok(!JSON.stringify(await rows("payrollEmployeeLinks")).includes(first.token), "the token itself is never stored");
assert.equal(Date.parse(stored.expiresAtISO) - Date.parse(stored.createdAtISO), 90 * 86_400_000, "links last 90 days by default");

/* ------------------------------------- nothing before the second fact */
const before = await selfService.pagePortable(anonymous, { token: first.token });
assert.deepEqual(before, { state: "verify" }, "the link alone shows nothing");
assert.deepEqual(await selfService.pagePortable(anonymous, { token: "emp_" + "0".repeat(64) }), { state: "unavailable" });
assert.deepEqual(await selfService.pagePortable(anonymous, { token: first.token, session: "f".repeat(64) }), { state: "verify" }, "a made-up session opens nothing");

/* --------------------------------- wrong dates of birth lock the link */
for (let attempt = 1; attempt < EMPLOYEE_PAY_MAX_ATTEMPTS; attempt += 1) {
  const result = await selfService.verifyPortable(anonymous, { token: first.token, birthDate: "1991-01-01" });
  assert.deepEqual(result, { ok: false, state: "wrong", attemptsLeft: EMPLOYEE_PAY_MAX_ATTEMPTS - attempt });
}
assert.deepEqual(await selfService.verifyPortable(anonymous, { token: first.token, birthDate: "1991-01-01" }), { ok: false, state: "locked" }, "the fifth wrong answer locks the link");
assert.deepEqual(await selfService.verifyPortable(anonymous, { token: first.token, birthDate: "1990-04-02" }), { ok: false, state: "locked" }, "a locked link stays locked, even for the right answer");
assert.deepEqual(await selfService.pagePortable(anonymous, { token: first.token }), { state: "locked" });
const lockNotices = (await rows("notifications")).filter((row) => row.kind === "payroll_request");
assert.deepEqual(lockNotices.map((row) => row.userId).sort(), ["admin", "owner"], "payroll administrators (and only they) hear about a lock");

/* ------------------------------------------ a new link, the right answer */
const link = await selfService.invitePortable(owner, { societyId: "s1", employeeId: "ana" });
assert.equal((await db.get(stored._id))!.revokedAtISO !== undefined, true, "a new link revokes the earlier one");
const verified = await selfService.verifyPortable(anonymous, { token: link.token, birthDate: "1990-04-02" });
assert.ok(verified.ok);
const session = verified.session;
const linkRow = (await rows("payrollEmployeeLinks")).find((row) => row._id === link.linkId)!;
assert.equal(linkRow.sessionHash, await hashEmployeePaySecret(session), "the session is stored as a hash");
assert.ok(!JSON.stringify(linkRow).includes(session), "the session itself is never stored");

const page = await selfService.pagePortable(anonymous, { token: link.token, session });
assert.equal(page.state, "ok");
if (page.state !== "ok") throw new Error("unreachable");
assert.deepEqual(page.statements.map((row) => row.ref), ["native:calc1", "imported:imp-ana"], "only Ana's finalized and imported statements, newest first");
assert.equal(page.statements[0].netCents, 161000);
assert.equal(page.nextPayDate !== undefined, true);
assert.deepEqual(page.bankOnFile, { institution: "003", transitMasked: "•••45", accountMasked: "••••6789" }, "bank details on file are masked");
const pageText = JSON.stringify(page);
for (const forbidden of ["Ben", "Ortiz", "Cat Other", "Other Workspace", '"ben"', '"cat"', "imp-ben", "imp-cat", "calc2", "calc-draft", "vault-ana", "v1.sealed", "999999", "1234567890", "secretEncrypted", "tokenHash", "sessionHash"]) {
  assert.equal(pageText.includes(forbidden), false, `the employee page never includes ${forbidden}`);
}
assert.equal(page.yearToDate?.grossCents ?? 4800000, 4800000);
const older = await selfService.olderStatementsPortable(anonymous, { token: link.token, session, before: "2026-10-31" });
assert.deepEqual(older.statements.map((row) => row.ref), ["imported:imp-ana"], "older pages stay scoped to the employee");

/* ---------------------------------------- one employee, one workspace */
const own = await selfService.openStatementPortable(anonymous, { token: link.token, session, ref: "native:calc1" });
assert.equal(own.statement.employee.employeeId, "ana");
assert.equal(own.statement.totals.netCents, 161000);
for (const ref of ["imported:imp-ben", "imported:imp-cat", "native:calc2", "native:calc-draft", "native:missing", "imported:", "ben"]) {
  await assert.rejects(() => selfService.openStatementPortable(anonymous, { token: link.token, session, ref }), /isn't available/, `Ana's link can't open ${ref}`);
}
const catLink = await selfService.invitePortable(as("owner2", "s2"), { societyId: "s2", employeeId: "cat" });
assert.deepEqual(await selfService.pagePortable(anonymous, { token: catLink.token, session }), { state: "verify" }, "Ana's session doesn't open another workspace's link, even with the same birth date");
await assert.rejects(() => selfService.openStatementPortable(anonymous, { token: catLink.token, session, ref: "native:calc2" }), /session ended/);
const events = (await rows("payrollEmployeeLinkEvents")).filter((row) => row.linkId === link.linkId).map((row) => row.kind);
assert.ok(events.includes("opened") && events.includes("statement_opened"), "each opening is recorded with what was opened");

/* ---------------------------- requests change nothing until approved */
const employeeBefore = JSON.stringify(await db.get("ana"));
await selfService.submitAddressPortable(anonymous, { token: link.token, session, address: { line1: "12 New Street", city: "Victoria", province: "BC", postalCode: "v8w2b2", country: "Canada" } });
await selfService.submitTd1Portable(anonymous, { token: link.token, session, td1: { year, federal: { totalClaimCents: 1_600_000, multipleEmployers: false, totalIncomeLessThanClaims: false, additionalTaxCents: 2_500 }, bc: { totalClaimCents: 1_250_000, multipleEmployers: false, totalIncomeLessThanClaims: false }, residentOfCanada: true, signedName: "Ana Lee" } });
await assert.rejects(() => selfService.submitTd1Portable(anonymous, { token: link.token, session, td1: { year, federal: { totalClaimCents: 100, multipleEmployers: true, totalIncomeLessThanClaims: false, additionalTaxCents: 0 }, residentOfCanada: true, signedName: "Ana Lee" } }), /enter 0/);
assert.equal(JSON.stringify(await db.get("ana")), employeeBefore, "a submitted address changes nothing on the employee record");
assert.equal((await rows("payrollTd1Declarations")).length, 0, "a submitted TD1 changes no withholding");
// A bank request as the hosted submit stores it: sealed value in the vault, masked summary on the row.
const bankVault = await db.insert("secretVaultItems", { societyId: "s1", name: "Bank details requested: Ana Lee", service: "Bank account", credentialType: "bank_account", storageMode: "stored_encrypted", secretEncrypted: "v1.sealed.new-account-1234567890", status: "NeedsReview", sensitivity: "high", accessLevel: "restricted", createdAtISO: "x", updatedAtISO: "x" });
await selfService.recordEmployeeRequest(anonymous, { link: linkRow as selfService.EmployeeLinkRow, employee: (await db.get("ana"))!, society: (await db.get("s1"))! }, "bank", { bankVaultItemId: bankVault, bankMasked: bank.masked });
assert.equal((await db.get("payee-ana"))!.bankingVaultItemId, "vault-ana", "a requested account doesn't touch the payee until approved");
const requestNotices = (await rows("notifications")).filter((row) => row.kind === "payroll_request" && /sent a/.test(String(row.title)));
assert.equal(requestNotices.length, 6, "each request tells both payroll administrators");
assert.ok(requestNotices.every((row) => !String(row.body).includes("1234567890")), "notifications carry no bank details");

/* ----------------- finance-only roles and directors read no statements */
for (const role of ["treasurer", "bookkeeper", "accountant", "director"]) {
  const reader = as(role);
  await assert.rejects(() => selfService.runStatementsPortable(reader, { societyId: "s1", calculationId: "calc1" }), /Permission/, `${role} can't read a run's statements`);
  await assert.rejects(() => selfService.employeeAccessPortable(reader, { societyId: "s1", employeeId: "ana" }), /Permission/, `${role} can't read pay page access`);
  await assert.rejects(() => selfService.pendingRequestsPortable(reader, { societyId: "s1" }), /Permission/, `${role} can't read employee requests`);
  await assert.rejects(() => forEmployeePortable(reader, { societyId: "s1", employeeId: "ana" }), /Permission/, `${role} can't read imported statements`);
  await assert.rejects(() => selfService.invitePortable(reader, { societyId: "s1", employeeId: "ben" }), /Permission/, `${role} can't invite`);
  assert.equal((await selfService.pendingRequestCountPortable(reader, { societyId: "s1" })).count, 0, `${role} sees no request count`);
  if (role !== "accountant") {
    const exported = await exportTablePagePortable(reader, { societyId: "s1", table: "payrollEmployeeRequests", paginationOpts: { numItems: 50, cursor: null } }).catch(() => ({ page: [] }));
    assert.deepEqual(exported.page, [], `${role} exports no employee requests`);
  }
}
await assert.rejects(() => requireFunctionAction(as("treasurer"), "payrollSelfServiceActions:sendStatements", "action", { societyId: "s1", calculationId: "calc1" }), /Permission employees:write/, "finance roles can't send statements");
await requireFunctionAction(anonymous, "employeePay:page", "query", { token: link.token });
await assert.rejects(() => selfService.runStatementsPortable(as("owner2", "s2"), { societyId: "s1", calculationId: "calc1" }), /membership/, "another workspace's owner reads nothing here");

/* -------------------------- the administrator sees masked requests only */
const pending = await selfService.pendingRequestsPortable(owner, { societyId: "s1" });
assert.deepEqual(pending.requests.map((row) => row.kind).sort(), ["address", "bank", "td1"]);
assert.equal((await selfService.pendingRequestCountPortable(owner, { societyId: "s1" })).count, 3, "the needs-you count");
const adminText = JSON.stringify([pending, await selfService.employeeAccessPortable(owner, { societyId: "s1", employeeId: "ana" })]);
for (const forbidden of ["1234567890", "v1.sealed", bankVault, "secretEncrypted", "tokenHash", "sessionHash"]) assert.equal(adminText.includes(forbidden), false, `administrator views never include ${forbidden}`);
const ownerExport = await exportTablePagePortable(owner, { societyId: "s1", table: "payrollEmployeeRequests", paginationOpts: { numItems: 50, cursor: null } });
assert.equal(ownerExport.page.length, 3, "Owners export employee requests");

/* ------------------------------------------------ approvals apply them */
const address = pending.requests.find((row) => row.kind === "address")!;
const td1 = pending.requests.find((row) => row.kind === "td1")!;
const bankRequest = pending.requests.find((row) => row.kind === "bank")!;
await assert.rejects(() => selfService.approveRequestPortable(as("owner2", "s2"), { societyId: "s1", requestId: address._id }), /membership/);
await assert.rejects(() => selfService.approveRequestPortable(as("treasurer"), { societyId: "s1", requestId: address._id }), /Permission/);
await selfService.approveRequestPortable(owner, { societyId: "s1", requestId: address._id });
const moved = (await db.get("ana"))!;
assert.equal(moved.addressLine1, "12 New Street");
assert.equal(moved.postalCode, "V8W 2B2");
assert.equal(moved.country, "CA");
await assert.rejects(() => selfService.approveRequestPortable(owner, { societyId: "s1", requestId: td1._id }), /reviewed/, "a TD1 needs the reviewer's confirmation");
await selfService.approveRequestPortable(owner, { societyId: "s1", requestId: td1._id, reviewed: true, effectiveFrom: today });
const declarations = await rows("payrollTd1Declarations");
assert.deepEqual(declarations.map((row) => [row.form, row.totalClaimCents, row.sourceKind]).sort(), [["BC", 1_250_000, "employer_reviewed_import"], ["federal", 1_600_000, "employer_reviewed_import"]], "an approved TD1 enters the reviewed TD1 history");
await assert.rejects(() => selfService.approveRequestPortable(owner, { societyId: "s1", requestId: bankRequest._id }), /hosted workspace/, "bank changes are approved through the vault");
await selfService.declineRequestPortable(owner, { societyId: "s1", requestId: bankRequest._id, reason: "Call to confirm first" });
const revokedVault = (await db.get(bankVault))!;
assert.equal(revokedVault.secretEncrypted, undefined, "a declined account's sealed value is dropped");
assert.equal(revokedVault.status, "Revoked");
assert.equal((await db.get("payee-ana"))!.bankingVaultItemId, "vault-ana", "declining leaves the payee as it was");
assert.equal((await selfService.pendingRequestCountPortable(owner, { societyId: "s1" })).count, 0);

/* ------------------------------------------- run statements, deliveries */
const run = await selfService.runStatementsPortable(owner, { societyId: "s1", calculationId: "calc1" });
assert.deepEqual(run.employees.map((row) => row.employeeId), ["ana", "ben", "dee"]);
assert.equal(run.employees.every((row) => row.statement?.calculationId === "calc1"), true);
const prepared = await selfService.prepareStatementEmailsPortable(owner, { societyId: "s1", calculationId: "calc1" });
assert.deepEqual(prepared.items.map((row) => [row.employeeId, row.to, Boolean(row.token)]), [["ana", "ana@example.test", false]], "Ana already has a working link; Ben has no email; Dee has no date of birth");
assert.equal(prepared.notSent, 2);
await selfService.recordStatementEmailPortable(owner, { societyId: "s1", deliveryId: prepared.items[0].deliveryId, accepted: true, provider: "demo", providerMessageId: "demo-1" });
const delivered = await selfService.runStatementsPortable(owner, { societyId: "s1", calculationId: "calc1" });
const byId = Object.fromEntries(delivered.employees.map((row) => [row.employeeId, row.delivery]));
assert.equal(byId.ana?.status, "sent");
assert.equal(byId.ana?.to, "ana@example.test");
assert.ok(byId.ana?.sentAtISO);
assert.equal(byId.ben?.status, "not_sent");
assert.match(byId.ben?.reason ?? "", /No email address/);
assert.match(byId.dee?.reason ?? "", /date of birth/);
await assert.rejects(() => selfService.prepareStatementEmailsPortable(owner, { societyId: "s1", calculationId: "calc-draft" }), /finalized/, "only finalized runs are sent");
await assert.rejects(() => selfService.prepareStatementEmailsPortable(as("treasurer"), { societyId: "s1", calculationId: "calc1" }), /Permission/);

/* ------------------------------------------------------ T4 copies */
const t4 = buildT4EmployeeCopies({
  year: 2026,
  records: [{ employeeId: "ana", provinceOfEmployment: "BC", employmentIncomeCents: 4_800_000, cppEmployeeCents: 240_000, cpp2EmployeeCents: 0, eiEmployeeCents: 72_000, incomeTaxCents: 600_000, pensionableEarningsCents: 9_000_000, insurableEarningsCents: 4_800_000, cppExempt: false, eiExempt: false, dentalBenefitsCode: "1" }],
  identities: [{ employeeId: "ana", surname: "Lee", givenName: "Ana", sin: "046 454 286", address: { line1: "12 New Street", city: "Victoria", province: "BC", country: "CAN", postalCode: "V8W2B2" } }],
  employer: { name: "North Paper Society", payrollAccount: "123456782RP0001", address: { line1: "1 Press Lane", city: "Victoria", province: "BC", country: "CAN", postalCode: "V8V1A1" } },
});
assert.equal(t4.problems.length, 0, JSON.stringify(t4.problems));
assert.ok(t4.copies[0].slip.amounts.pensionableEarningsCents < 9_000_000, "employee copies apply the same annual caps as the XML");
const officialText = JSON.stringify(t4EmployeeCopyReport(t4.copies[0].slip, "046 454 286"));
assert.ok(officialText.includes("046 454 286") && officialText.includes("Box") && officialText.includes("Employment income"), "the official copy prints the full SIN and box labels");
assert.ok(!JSON.stringify(t4.copies[0].slip).includes("046454286") && !JSON.stringify(t4.copies[0].slip).includes("046 454 286"), "the slip itself holds no SIN");
assert.throws(() => cleanStoredT4Slip({ ...t4.copies[0].slip, employeeName: "Ana 046 454 286" }, 2026), /SIN/, "a stored copy refuses anything that looks like a SIN");
const missing = buildT4EmployeeCopies({ ...{ year: 2026, records: [{ employeeId: "ana", provinceOfEmployment: "BC", employmentIncomeCents: 1, cppEmployeeCents: 0, cpp2EmployeeCents: 0, eiEmployeeCents: 0, incomeTaxCents: 0, pensionableEarningsCents: 1, insurableEarningsCents: 1, cppExempt: false, eiExempt: false, dentalBenefitsCode: "1" }] }, identities: [], employer: { name: "North Paper Society", payrollAccount: "123456782RP0001", address: { line1: "1", city: "V", province: "BC", country: "CAN", postalCode: "V8V1A1" } } });
assert.match(missing.problems[0]?.message ?? "", /legal name/, "a recipient without an identity is reported, not guessed");
await assert.rejects(() => selfService.publishT4CopiesPortable(owner, { societyId: "s1", year: 2026, copies: [{ employeeId: "ana", slip: t4.copies[0].slip, sinLast3: "046454286" }] }), /last three digits/);
await assert.rejects(() => selfService.publishT4CopiesPortable(as("bookkeeper"), { societyId: "s1", year: 2026, copies: [{ employeeId: "ana", slip: t4.copies[0].slip, sinLast3: "286" }] }), /Permission/);
await selfService.publishT4CopiesPortable(owner, { societyId: "s1", year: 2026, copies: [{ employeeId: "ana", slip: t4.copies[0].slip, sinLast3: "286" }] });
const withT4 = await selfService.pagePortable(anonymous, { token: link.token, session });
if (withT4.state !== "ok") throw new Error("session should still be open");
assert.equal(withT4.t4Copies.length, 1);
const openedT4 = await selfService.openT4Portable(anonymous, { token: link.token, session, copyId: withT4.t4Copies[0]._id });
assert.equal(openedT4.sinLast3, "286", "the employee page gets the last three digits only");
assert.ok(!JSON.stringify(openedT4).includes("046454286"));
await assert.rejects(() => selfService.openT4Portable(anonymous, { token: catLink.token, session, copyId: withT4.t4Copies[0]._id }), /session ended/);

/* -------------------------------------------- expired and revoked links */
await db.patch(link.linkId, { expiresAtISO: "2000-01-01T00:00:00.000Z" });
assert.deepEqual(await selfService.pagePortable(anonymous, { token: link.token, session }), { state: "unavailable" }, "an expired link reads nothing, even with a session");
await assert.rejects(() => selfService.openStatementPortable(anonymous, { token: link.token, session, ref: "native:calc1" }), /no longer works/);
await assert.rejects(() => selfService.olderStatementsPortable(anonymous, { token: link.token, session, before: "2026-12-31" }), /no longer works/);
assert.deepEqual(await selfService.verifyPortable(anonymous, { token: link.token, birthDate: "1990-04-02" }), { ok: false, state: "unavailable" });
await selfService.renewLinkPortable(owner, { societyId: "s1", linkId: link.linkId });
const renewed = await selfService.verifyPortable(anonymous, { token: link.token, birthDate: "1990-04-02" });
assert.ok(renewed.ok, "renewing brings the same link back");
await selfService.revokeLinkPortable(owner, { societyId: "s1", linkId: link.linkId });
assert.deepEqual(await selfService.pagePortable(anonymous, { token: link.token, session: renewed.session }), { state: "unavailable" }, "a revoked link reads nothing");
await assert.rejects(() => selfService.submitAddressPortable(anonymous, { token: link.token, session: renewed.session, address: { line1: "1", city: "V", province: "BC", postalCode: "V8V 1A1", country: "CA" } }), /no longer works/);
await assert.rejects(() => selfService.renewLinkPortable(owner, { societyId: "s1", linkId: link.linkId }), /new link/);
await assert.rejects(() => selfService.revokeLinkPortable(as("owner2", "s2"), { societyId: "s2", linkId: link.linkId }), /not found/, "another workspace can't touch this link");

/* ------------------------------- security review: leaks, scoping and limits */
{
  const benLink = await selfService.invitePortable(owner, { societyId: "s1", employeeId: "ben" });
  // Wrong answers are counted on the server; nothing a caller can send resets the count.
  for (let attempt = 0; attempt < EMPLOYEE_PAY_MAX_ATTEMPTS - 1; attempt += 1) await selfService.verifyPortable(anonymous, { token: benLink.token, birthDate: "2000-01-01" });
  await selfService.endSessionPortable(anonymous, { token: benLink.token, session: "a".repeat(64) });
  await selfService.pagePortable(anonymous, { token: benLink.token, session: "b".repeat(64) });
  assert.equal((await db.get(benLink.linkId))!.failedAttempts, EMPLOYEE_PAY_MAX_ATTEMPTS - 1, "ending a made-up session or reading the page doesn't reset wrong answers");
  const benVerified = await selfService.verifyPortable(anonymous, { token: benLink.token, birthDate: "1985-01-01" });
  assert.ok(benVerified.ok, "the right answer before the fifth wrong one opens the page");
  const benSession = benVerified.session;

  // One employee's session reads nothing of a coworker's, by any reference.
  const anaT4 = (await rows("payrollT4EmployeeCopies")).find((row) => row.employeeId === "ana")!;
  await assert.rejects(() => selfService.openStatementPortable(anonymous, { token: benLink.token, session: benSession, ref: "imported:imp-ana" }), /isn't available/, "Ben can't open Ana's imported statement");
  await assert.rejects(() => selfService.openT4Portable(anonymous, { token: benLink.token, session: benSession, copyId: String(anaT4._id) }), /isn't available/, "Ben can't open Ana's T4");
  // References naming the wrong table, or another workspace's run, open nothing.
  for (const ref of ["native:imp-ben", "imported:calc1", "native:calc2", "native:" + String(anaT4._id)]) {
    await assert.rejects(() => selfService.openStatementPortable(anonymous, { token: benLink.token, session: benSession, ref }), /isn't available|not found/i, `Ben's session can't open ${ref}`);
  }
  // A session belongs to its own link only.
  assert.deepEqual(await selfService.pagePortable(anonymous, { token: catLink.token, session: benSession }), { state: "verify" });

  // Submissions are bounded and refuse control characters (they reach administrators' screens and the T4).
  const address = { line1: "1 Main Street", city: "Victoria", province: "BC", postalCode: "V8V 1A1", country: "CA" };
  await assert.rejects(() => selfService.submitAddressPortable(anonymous, { token: benLink.token, session: benSession, address: { ...address, line1: "x".repeat(161) } }), /too long/);
  await assert.rejects(() => selfService.submitAddressPortable(anonymous, { token: benLink.token, session: benSession, address: { ...address, city: "Victoria\u0000\u001b[2J" } }), /characters that can't be saved/);
  await assert.rejects(() => selfService.submitTd1Portable(anonymous, { token: benLink.token, session: benSession, td1: { year, federal: { totalClaimCents: 1, multipleEmployers: false, totalIncomeLessThanClaims: false, additionalTaxCents: 0 }, residentOfCanada: true, signedName: "B".repeat(121) } }), /too long/);
  // At most three of a kind wait at once: a stolen session can't flood the administrators.
  for (let index = 0; index < 3; index += 1) await selfService.submitAddressPortable(anonymous, { token: benLink.token, session: benSession, address });
  await assert.rejects(() => selfService.submitAddressPortable(anonymous, { token: benLink.token, session: benSession, address }), /already have requests/);

  // No token or session is ever stored or written into activity, notifications or requests.
  const storedText = JSON.stringify(await Promise.all(["payrollEmployeeLinks", "payrollEmployeeLinkEvents", "notifications", "activity", "payrollEmployeeRequests", "payrollStatementDeliveries"].map(rows)));
  for (const secret of [first.token, link.token, catLink.token, benLink.token, session, renewed.session, benSession]) {
    assert.equal(storedText.includes(secret), false, "a link token or session appears nowhere in stored rows");
  }

  // "Send statements" never undoes an administrator's revocation or a lockout by quietly issuing a new link.
  await db.insert("payrollCalculations", calculation("calc3", "s1", "2026-12-12", [["ana", "Ana Lee", 161000]]));
  const linksBefore = (await rows("payrollEmployeeLinks")).filter((row) => row.employeeId === "ana").length;
  const resend = await selfService.prepareStatementEmailsPortable(owner, { societyId: "s1", calculationId: "calc3" });
  assert.deepEqual(resend.items, [], "Ana's link was revoked by an administrator: no notice and no new link");
  assert.equal((await rows("payrollEmployeeLinks")).filter((row) => row.employeeId === "ana").length, linksBefore, "no new link was issued");
  const anaDelivery = (await rows("payrollStatementDeliveries")).find((row) => row.calculationId === "calc3" && row.employeeId === "ana");
  assert.equal(anaDelivery?.status, "not_sent");
  assert.match(String(anaDelivery?.reason), /turned off or locked/);

  // Removing the employee ends their session and their link.
  await db.delete("ben");
  assert.deepEqual(await selfService.pagePortable(anonymous, { token: benLink.token, session: benSession }), { state: "unavailable" }, "a removed employee's link reads nothing");
  assert.deepEqual(await selfService.verifyPortable(anonymous, { token: benLink.token, birthDate: "1985-01-01" }), { ok: false, state: "unavailable" });
}

console.log("Payroll self-service checks passed: links, second fact, scoping, requests, deliveries, T4 copies and roles.");
