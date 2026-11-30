/**
 * Wave pay stub → pay statement converter. Synthetic fixtures only: every
 * name, address and amount below is invented.
 */
import assert from "node:assert/strict";
import {
  payrollStatementCsv,
  payrollStatementReport,
  validatePayrollStatement,
  type PayrollStatement,
} from "../shared/payrollReporting";
import {
  WAVE_DERIVED_BASES_WARNING,
  WAVE_EMPLOYER_CONTRIBUTIONS_WARNING,
  parseWaveHourlyRate,
  parseWaveMoney,
  waveEarningCode,
  waveStatementKey,
  waveStubToPayrollStatement,
  type WaveStubPayload,
} from "../shared/payrollImport/waveStatement";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import {
  forEmployeePortable,
  forPayRunPortable,
  upsertImportedPortable,
} from "../shared/functions/payStatements";

// ---------------------------------------------------------------- parsing
assert.equal(parseWaveMoney("$1,234.56"), 123456);
assert.equal(parseWaveMoney("($3.41)"), -341);
assert.equal(parseWaveMoney("$0.00"), 0);
assert.ok(Object.is(parseWaveMoney("($0.00)"), 0), "no negative zero");
assert.equal(parseWaveMoney("-$5.00"), -500);
assert.equal(parseWaveMoney("$7"), 700);
assert.equal(parseWaveMoney("$7.5"), 750);
assert.equal(parseWaveMoney(null), null);
assert.equal(parseWaveMoney(""), null);
assert.throws(() => parseWaveMoney("abc"), /Unrecognized/);
assert.throws(() => parseWaveMoney("($3.41"), /Unrecognized/);
assert.throws(() => parseWaveMoney("$1,23.00"), /Unrecognized/);
assert.equal(parseWaveHourlyRate("$20.00/hour"), 2000);
assert.equal(parseWaveHourlyRate("$18.50 / hr"), 1850);
assert.equal(parseWaveHourlyRate("$52,000.00/year"), null);
assert.equal(parseWaveHourlyRate(null), null);
assert.equal(waveEarningCode("Regular Pay"), "REG");
assert.equal(waveEarningCode("Vacation Pay"), "VAC");
assert.equal(waveEarningCode("Statutory Holiday Pay"), "HOL");
assert.equal(waveEarningCode("Sick Pay"), "SICK");
assert.equal(waveEarningCode("Overtime Pay"), "OT");
assert.equal(waveEarningCode("Signing Bonus"), "OTHER");
assert.equal(waveStatementKey({ runId: "run-1", statementNumber: 2 }), "wave:run-1:2");
assert.throws(() => waveStatementKey({ runId: "", statementNumber: "1" }), /run ID/);

// ---------------------------------------------------------------- a regular stub with vacation pay
const employer = { name: "Sample Community Society", address: "100 Example Street, Victoria BC V8V 0A0" };
const regular: WaveStubPayload = {
  provider: "wave",
  runId: "run-1",
  statementNumber: "1",
  waveEmployeeId: "emp-1",
  periodStart: "2026-03-01",
  periodEnd: "2026-03-15",
  payDate: "2026-03-20",
  amounts: { grossCents: 99200, cppCents: 5173, cpp2Cents: 0, eiCents: 1627, federalTaxCents: 7810, provincialTaxCents: 3105, netCents: 81485 },
  statement: {
    employer,
    employee: { name: "Alex Sample", address: "200 Placeholder Road, Victoria BC V8V 0B0" },
    payTotal: "$814.85",
    paidBy: "Direct deposit",
    earnings: [
      { label: "Regular Pay", rate: "$20.00/hour", amount: "$800.00", ytd: "$4,000.00" },
      { label: "Vacation Pay", rate: null, amount: "$32.00", ytd: "$160.00" },
      { label: "Statutory Holiday Pay", rate: null, amount: "$160.00", ytd: "$320.00" },
    ],
    taxes: [
      { label: "Canada Pension Plan", amount: "($51.73)", ytd: "($258.65)" },
      { label: "Second additional CPP contribution", amount: "$0.00", ytd: "$0.00" },
      { label: "Employment Insurance", amount: "($16.27)", ytd: "($81.35)" },
      { label: "Federal Tax", amount: "($78.10)", ytd: "($390.50)" },
      { label: "Provincial Tax", amount: "($31.05)", ytd: "($155.25)" },
    ],
    nonTaxable: [],
    nonCashTaxable: [],
    nonCashNonTaxable: [],
    sections: {
      "Gross income": { amount: "$992.00", ytd: "$4,480.00" },
      Taxes: { amount: "($177.15)", ytd: "($885.75)" },
      "Non-taxable items": { amount: "$0.00", ytd: "$0.00" },
      "Net income": { amount: "$814.85", ytd: null },
      "Taxable non-cash benefits": { amount: "$0.00", ytd: "$0.00" },
      "Non-taxable non-cash benefits": { amount: "$0.00", ytd: "$0.00" },
    },
    regularHours: 40,
    availableVacationHours: 12.5,
  },
};
const statement = waveStubToPayrollStatement(regular);
assert.deepEqual(validatePayrollStatement(statement), statement, "converter output is already normalized");
assert.equal(statement.calculationId, "wave:run-1:1");
assert.equal(statement.calculationVersion, 1);
assert.equal(statement.status, "finalized");
assert.equal(statement.statementNumber, "2026-03-20-1");
assert.deepEqual(statement.source, { kind: "provider_import", provider: "Wave", reference: "wave:run-1:1" });
assert.equal(statement.employee.employeeId, "wave:emp-1");
assert.equal(statement.employee.name, "Alex Sample");
assert.equal(statement.employee.address, "200 Placeholder Road, Victoria BC V8V 0B0");
assert.equal(statement.employee.provinceOfEmployment, "BC");
assert.equal(statement.employer.address, employer.address);
assert.equal(statement.paidBy, "Direct deposit");
assert.equal(statement.hoursWorked, 40);
assert.deepEqual(statement.leaveBalances, { vacationHours: 12.5 });
assert.deepEqual(statement.earnings.map((line) => line.code), ["REG", "VAC", "HOL"]);
const [reg, vac, hol] = statement.earnings;
assert.equal(reg.hours, 40);
assert.equal(reg.rateCents, 2000);
assert.equal(reg.yearToDateCents, 400000);
assert.equal(vac.amountCents, 3200);
assert.equal(vac.vacationableCents, 0, "vacation pay doesn't earn vacation pay");
assert.equal(vac.pensionableCents, 3200);
assert.equal(vac.insurableCents, 3200);
assert.equal(vac.hours, undefined);
assert.equal(hol.vacationableCents, 16000);
for (const line of statement.earnings)
  for (const key of ["cashCents", "taxableCents", "pensionableCents", "insurableCents", "ehtCents", "workSafeCents"] as const)
    assert.equal(line[key], line.amountCents, `${line.code} ${key}`);
assert.deepEqual(statement.totals, {
  grossCents: 99200,
  taxableCents: 99200,
  cashCents: 99200,
  nonCashTaxableCents: 0,
  nonTaxableCashCents: 0,
  cppEmployeeCents: 5173,
  cpp2EmployeeCents: 0,
  eiEmployeeCents: 1627,
  federalTaxCents: 7810,
  provincialTaxCents: 3105,
  incomeTaxCents: 10915,
  otherDeductionsCents: 0,
  netCents: 81485,
  cppEmployerCents: 0,
  cpp2EmployerCents: 0,
  eiEmployerCents: 0,
  employerCostCents: 99200,
});
assert.deepEqual(statement.reportedYearToDate, {
  year: 2026,
  grossCents: 448000,
  nonTaxableCashCents: 0,
  nonCashTaxableCents: 0,
  cppEmployeeCents: 25865,
  cpp2EmployeeCents: 0,
  eiEmployeeCents: 8135,
  federalTaxCents: 39050,
  provincialTaxCents: 15525,
  incomeTaxCents: 54575,
});
assert.equal(statement.yearToDate, undefined, "pensionable/insurable YTD isn't printed, so none is invented");
assert.ok(statement.warnings.includes(WAVE_DERIVED_BASES_WARNING));
assert.ok(statement.warnings.includes(WAVE_EMPLOYER_CONTRIBUTIONS_WARNING));

// Top-level amounts (as in the raw import file) are read when `amounts` is absent.
const { amounts: nested, ...withoutAmounts } = regular;
assert.deepEqual(waveStubToPayrollStatement({ ...withoutAmounts, ...nested }), statement);

// ---------------------------------------------------------------- the imported report
const report = payrollStatementReport(statement);
const titles = (report.sections ?? []).map((section) => section.title);
assert.ok(!titles.includes("Calculation record"), "no calculation record for an import");
assert.ok(!titles.includes("Employer costs"), "employer contributions weren't printed");
assert.ok(titles.includes("2026 year to date as printed by Wave"));
assert.ok(titles.includes("Hours and leave balances"));
assert.ok(report.filterSummary?.includes("Imported from Wave"));
assert.ok(report.filterSummary?.includes("Paid by: Direct deposit"));
assert.ok(!report.filterSummary?.some((line) => line.startsWith("Status:")));
assert.ok(!report.warnings?.some((line) => /Draft\/review|Reversed|calculation;/.test(line)));
assert.ok(!report.warnings?.some((line) => /Year-to-date totals are not available/.test(line)));
const earningsSection = report.sections?.find((section) => section.title === "Detailed earnings");
assert.equal(earningsSection?.columns.at(-1)?.label, "Year to date");
assert.equal(earningsSection?.rows[0].cells.at(-1), "$4,000.00");
assert.match(
  report.sections?.find((section) => section.title === "Earning classification bases")?.description ?? "",
  /derived/i,
);
const csv = payrollStatementCsv(statement);
assert.ok(csv.includes('"Imported from","Wave"'));
assert.ok(!csv.includes("Calculation version"));

// Employer contributions from the pay run line bring the employer section back.
const withEmployer = waveStubToPayrollStatement(regular, { employerContributions: { cppCents: 5173, cpp2Cents: 0, eiCents: 2278 } });
assert.equal(withEmployer.totals.employerCostCents, 99200 + 5173 + 2278);
assert.ok(!withEmployer.warnings.includes(WAVE_EMPLOYER_CONTRIBUTIONS_WARNING));
assert.ok((payrollStatementReport(withEmployer).sections ?? []).some((section) => section.title === "Employer costs"));

// ---------------------------------------------------------------- native statements keep their record
const native: PayrollStatement = {
  ...statement,
  calculationId: "native-calculation",
  statementNumber: "PAY-1",
  source: undefined,
  paidBy: undefined,
  hoursWorked: undefined,
  leaveBalances: undefined,
  reportedYearToDate: undefined,
  employee: { employeeId: "employee-1", name: "Alex Sample", provinceOfEmployment: "BC" },
  earnings: statement.earnings.map(({ yearToDateCents: _ytd, ...line }) => line),
  warnings: [],
};
const nativeReport = payrollStatementReport(native);
assert.ok((nativeReport.sections ?? []).some((section) => section.title === "Calculation record"));
assert.ok((nativeReport.sections ?? []).some((section) => section.title === "Employer costs"));
assert.ok(nativeReport.filterSummary?.includes("Status: finalized · regular"));
assert.ok(!(nativeReport.sections ?? []).some((section) => section.title === "Hours and leave balances"));
assert.equal(nativeReport.sections?.[0].columns.length, 6, "no YTD column on native statements");
assert.ok(!("source" in validatePayrollStatement(native)), "native snapshots gain no provider keys");
assert.ok(payrollStatementCsv(native).includes("Calculation version"));
const draftReport = payrollStatementReport({ ...native, status: "draft" });
assert.ok(draftReport.warnings?.some((line) => line.startsWith("Draft/review")));

// ---------------------------------------------------------------- a zero-pay stub
const zero: WaveStubPayload = {
  provider: "wave",
  runId: "run-2",
  statementNumber: 3,
  waveEmployeeId: "emp-2",
  periodStart: "2026-04-01",
  periodEnd: "2026-04-15",
  payDate: "2026-04-20",
  amounts: { grossCents: 0, cppCents: 0, cpp2Cents: 0, eiCents: 0, federalTaxCents: 0, provincialTaxCents: 0, netCents: 0 },
  statement: {
    employer,
    employee: { name: "Jordan Placeholder", address: "300 Sample Avenue, Nanaimo BC V9R 0C0" },
    payTotal: "$0.00",
    paidBy: "Cheque",
    earnings: [
      { label: "Regular Pay", rate: "$22.50/hour", amount: "$0.00", ytd: "$1,800.00" },
      { label: "Statutory Holiday Pay", rate: null, amount: "$0.00", ytd: "$0.00" },
      { label: "Vacation Pay", rate: null, amount: "$0.00", ytd: "$72.00" },
    ],
    taxes: [
      { label: "Canada Pension Plan", amount: "$0.00", ytd: "($91.10)" },
      { label: "Employment Insurance", amount: "$0.00", ytd: "($29.52)" },
      { label: "Federal Tax", amount: "$0.00", ytd: "($120.00)" },
      { label: "Provincial Tax", amount: "$0.00", ytd: "($40.00)" },
      { label: "Second additional CPP contribution", amount: "$0.00", ytd: "$0.00" },
    ],
    sections: {
      "Gross income": { amount: "$0.00", ytd: "$1,872.00" },
      "Net income": { amount: "$0.00", ytd: null },
    },
    regularHours: 0,
    availableVacationHours: 0,
  },
};
const zeroStatement = waveStubToPayrollStatement(zero);
assert.equal(zeroStatement.calculationId, "wave:run-2:3");
assert.equal(zeroStatement.totals.netCents, 0);
assert.equal(zeroStatement.totals.grossCents, 0);
assert.equal(zeroStatement.earnings[0].hours, 0);
for (const [key, value] of Object.entries(zeroStatement.totals))
  assert.ok(!Object.is(value, -0), `${key} is not negative zero`);
assert.equal(zeroStatement.reportedYearToDate?.cppEmployeeCents, 9110);
assert.ok(payrollStatementReport(zeroStatement).sections?.length);

// ---------------------------------------------------------------- other earnings and items
const mixed: WaveStubPayload = {
  ...regular,
  runId: "run-3",
  amounts: null,
  statement: {
    ...regular.statement,
    employer: { address: employer.address },
    employee: { address: "200 Placeholder Road, Victoria BC V8V 0B0" },
    earnings: [
      { label: "Regular Pay", rate: "$20.00/hour", amount: "$800.00", ytd: "$800.00" },
      { label: "Overtime Pay", rate: "$30.00/hour", amount: "$60.00", ytd: "$60.00" },
      { label: "Sick Pay", amount: "$40.00", ytd: "$40.00" },
      { label: "Retention Award", amount: "$100.00", ytd: "$100.00" },
    ],
    taxes: [
      { label: "Canada Pension Plan", amount: "($50.00)", ytd: "($50.00)" },
      { label: "Employment Insurance", amount: "($16.00)", ytd: "($16.00)" },
      { label: "Federal Tax", amount: "($90.00)", ytd: "($90.00)" },
      { label: "Provincial Tax", amount: "($40.00)", ytd: "($40.00)" },
    ],
    nonTaxable: [{ label: "Mileage reimbursement", amount: "$25.00", ytd: "$25.00" }],
    // 1,000 - 196 + 25
    payTotal: "$829.00",
    sections: { "Gross income": { amount: "$1,000.00", ytd: "$1,000.00" } },
  },
};
assert.throws(() => waveStubToPayrollStatement(mixed), /Employer name/, "names come from the stub or the importer");
const mixedStatement = waveStubToPayrollStatement(mixed, { employerName: "Sample Community Society", employeeName: "Alex Sample" });
assert.deepEqual(mixedStatement.earnings.map((line) => line.code), ["REG", "OT", "SICK", "OTHER", "NONTAX"]);
assert.equal(mixedStatement.earnings[3].vacationableCents, 0);
assert.equal(mixedStatement.earnings[2].vacationableCents, 4000);
assert.equal(mixedStatement.earnings[4].taxableCents, 0);
assert.equal(mixedStatement.earnings[4].cashCents, 2500);
assert.equal(mixedStatement.totals.grossCents, 100000);
assert.equal(mixedStatement.totals.cashCents, 102500);
assert.equal(mixedStatement.totals.nonTaxableCashCents, 2500);
assert.equal(mixedStatement.totals.netCents, 82900);
assert.equal(mixedStatement.totals.cpp2EmployeeCents, 0);
assert.ok(mixedStatement.warnings.some((line) => line.includes("Retention Award")));

// ---------------------------------------------------------------- reconciliation failures
assert.throws(() => waveStubToPayrollStatement({ ...regular, statement: { ...regular.statement, payTotal: "$814.84" } }), /net pay/);
assert.throws(() => waveStubToPayrollStatement({ ...regular, amounts: { ...regular.amounts, cppCents: 5172 } }), /cpp withholding/);
assert.throws(() => waveStubToPayrollStatement({ ...regular, amounts: { ...regular.amounts, grossCents: 99300 } }), /gross/);
assert.throws(
  () => waveStubToPayrollStatement({ ...regular, statement: { ...regular.statement, taxes: [{ label: "QPP", amount: "($1.00)" }] } }),
  /Quebec/,
);
assert.throws(
  () => waveStubToPayrollStatement({ ...regular, statement: { ...regular.statement, taxes: [{ label: "Mystery levy", amount: "($1.00)" }] } }),
  /Unrecognized Wave tax/,
);
assert.throws(
  () => waveStubToPayrollStatement({ ...regular, statement: { ...regular.statement, employer: { name: "X" }, employee: { name: "Y" } } }),
  /province/,
);
assert.equal(
  waveStubToPayrollStatement(
    { ...regular, statement: { ...regular.statement, employer: { name: "X" }, employee: { name: "Y" } } },
    { provinceOfEmployment: "on" },
  ).employee.provinceOfEmployment,
  "ON",
);
assert.throws(() => waveStubToPayrollStatement({ ...regular, provider: "quickbooks" }), /Wave pay stub/);

// ---------------------------------------------------------------- identifiers never reach a statement
// Extra keys on the stub's people are ignored by the converter, not copied.
const employeeWithIdentifiers = { name: "Alex Sample", address: "200 Placeholder Road, Victoria BC V8V 0B0", sxn: "046454286", formatted_sxn: "046 454 286", birthday: "1990-01-01" };
const stubWithIdentifiers: WaveStubPayload = { ...regular, statement: { ...regular.statement, employee: employeeWithIdentifiers } };
const cleaned = waveStubToPayrollStatement(stubWithIdentifiers);
assert.ok(!JSON.stringify(cleaned).includes("046"), "no SIN digits");
assert.ok(!JSON.stringify(cleaned).includes("1990-01-01"), "no birth date");

const withKey = (path: "employee" | "root", key: string, value: string): PayrollStatement =>
  path === "employee"
    ? ({ ...statement, employee: { ...statement.employee, [key]: value } } as PayrollStatement)
    : ({ ...statement, [key]: value } as PayrollStatement);
for (const key of ["sin", "SIN", "sxn", "formatted_sxn", "formattedSxn", "socialInsuranceNumber", "birthday", "birthDate", "birth_date", "dateOfBirth", "dob", "bankAccountNumber", "bank_account_number", "accountNumber", "transitNumber", "institutionNumber", "bankCredentials"])
  for (const path of ["employee", "root"] as const)
    assert.throws(() => validatePayrollStatement(withKey(path, key, "x")), /Sensitive/, `${path}.${key}`);
assert.throws(
  () => validatePayrollStatement({ ...statement, employee: { ...statement.employee, address: "SIN 046 454 286" } }),
  /Sensitive/,
  "a formatted SIN in any text is refused",
);
assert.throws(
  () => validatePayrollStatement({ ...statement, paidBy: "Direct deposit 046-454-286" }),
  /Sensitive/,
);
// Ordinary numbers that aren't valid SINs (Luhn) are fine.
assert.equal(
  validatePayrollStatement({ ...statement, employee: { ...statement.employee, address: "Unit 123 456 789 Road" } }).employee.address,
  "Unit 123 456 789 Road",
);

// ---------------------------------------------------------------- provider fields validate
assert.throws(
  () => validatePayrollStatement({ ...statement, reportedYearToDate: { year: 2025, grossCents: 1 } }),
  /payment year/,
);
assert.throws(() => validatePayrollStatement({ ...statement, hoursWorked: -1 }), /Hours worked/);
assert.throws(
  () => validatePayrollStatement({ ...statement, earnings: statement.earnings.map((line) => ({ ...line, yearToDateCents: 1.5 })) }),
  /year-to-date/,
);

// ---------------------------------------------------------------- storage and access
const db = new MemoryDb({
  seed: {
    societies: [{ _id: "society-a", name: "Sample A" }, { _id: "society-b", name: "Sample B" }],
    users: ["Owner", "Director", "Member"].map((role) => ({ _id: `user-${role}`, societyId: "society-a", role, status: "Active" })),
    payRuns: [
      { _id: "run-a", societyId: "society-a", source: "import", providerName: "Wave", providerRunId: "run-1", periodStart: "2026-03-01", periodEnd: "2026-03-15", payDate: "2026-03-20" },
      { _id: "run-manual", societyId: "society-a", source: "manual", periodStart: "2026-03-01", periodEnd: "2026-03-15", payDate: "2026-03-20" },
      { _id: "run-b", societyId: "society-b", source: "import", periodStart: "2026-03-01", periodEnd: "2026-03-15", payDate: "2026-03-20" },
    ],
    employees: [{ _id: "employee-a", societyId: "society-a", firstName: "Alex", lastName: "Sample", providerName: "Wave", providerEmployeeId: "emp-1" }],
    documents: [{ _id: "document-a", societyId: "society-a", title: "Pay stub" }],
  },
});
const ctxAs = (userId?: string): PortableMutationCtx => ({
  db,
  capabilities: makeCapabilities({}),
  principal: userId
    ? { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: userId, userId, societyId: "society-a" }
    : { kind: "anonymous", runtime: "test", assurance: "none" },
  runQuery: async () => { throw new Error("not used"); },
  runMutation: async () => { throw new Error("not used"); },
});
const importer = ctxAs();
const upsertArgs = { societyId: "society-a", payRunId: "run-a", employeeId: "employee-a", provider: "Wave", providerStatementKey: "wave:run-1:1", originalDocumentId: "document-a", statement };
const first = await upsertImportedPortable(importer, upsertArgs);
assert.equal(first.created, true);
const again = await upsertImportedPortable(importer, { ...upsertArgs, statement: withEmployer });
assert.deepEqual(again, { id: first.id, created: false }, "re-importing the same key updates in place");
assert.equal(db.dump("payStatements").length, 1);
await assert.rejects(() => upsertImportedPortable(importer, { ...upsertArgs, statement: native }), /provider-imported/);
await assert.rejects(() => upsertImportedPortable(importer, { ...upsertArgs, providerStatementKey: "wave:run-1:9", payRunId: "run-manual" }), /imported pay run/);
await assert.rejects(() => upsertImportedPortable(importer, { ...upsertArgs, providerStatementKey: "wave:run-1:9", payRunId: "run-b" }), /not found/i);
await assert.rejects(() => upsertImportedPortable(importer, { ...upsertArgs, providerStatementKey: "wave:run-1:9", statement: zeroStatement }), /pay date/);
assert.equal(db.dump("payStatements").length, 1);

const listed = await forPayRunPortable(ctxAs("user-Owner"), { societyId: "society-a", payRunId: "run-a" });
assert.equal(listed.length, 1);
assert.equal(listed[0].employeeName, "Alex Sample");
assert.equal(listed[0].originalDocumentId, "document-a");
assert.equal(listed[0].statement.totals.employerCostCents, withEmployer.totals.employerCostCents);
assert.equal((await forEmployeePortable(ctxAs("user-Owner"), { societyId: "society-a", employeeId: "employee-a" })).length, 1);
// Statements are payroll records: Owners and Admins only. Directors read the
// register's totals but not employees' statements, by run or by employee.
await assert.rejects(() => forPayRunPortable(ctxAs("user-Director"), { societyId: "society-a", payRunId: "run-a" }), /employees:write/);
await assert.rejects(() => forEmployeePortable(ctxAs("user-Director"), { societyId: "society-a", employeeId: "employee-a" }), /employees:write/);
await assert.rejects(() => forPayRunPortable(ctxAs("user-Member"), { societyId: "society-a", payRunId: "run-a" }), /financials:read/);
await assert.rejects(() => forPayRunPortable(ctxAs(), { societyId: "society-a", payRunId: "run-a" }));
await assert.rejects(() => forPayRunPortable(ctxAs("user-Owner"), { societyId: "society-a", payRunId: "run-b" }), /not found/i);

console.log("Wave statement checks passed.");
