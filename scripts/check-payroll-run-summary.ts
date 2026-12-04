/**
 * Run review pay table (shared/payrollRunSummary.ts): one row per employee,
 * totals equal the sum of the rows, and the short statuses (negative net,
 * TD1 missing, no hours) come from the calculation's blockers and amounts.
 */
import assert from "node:assert/strict";
import type { PayrollCalculatedEmployee, PayrollCalculationPreview } from "../shared/payrollCalculation";
import { payrollPayTable } from "../shared/payrollRunSummary";

type EmployeeFixture = {
  id: string;
  name: string;
  regularMinutes: number;
  overtimeMinutes?: number;
  gross: number;
  cpp: number;
  cpp2?: number;
  ei: number;
  tax: number;
  other?: number;
  employerCpp: number;
  employerEi: number;
  employerCost: number;
  blockers?: string[];
  warnings?: string[];
  noStatement?: boolean;
};

function employee(fixture: EmployeeFixture): PayrollCalculatedEmployee {
  const net = fixture.gross - fixture.cpp - (fixture.cpp2 ?? 0) - fixture.ei - fixture.tax - (fixture.other ?? 0);
  const value = {
    employeeId: fixture.id,
    employeeName: fixture.name,
    provinceOfEmployment: "BC",
    profileId: `profile-${fixture.id}`,
    earnings: {
      lines: [],
      bases: { cashCents: fixture.gross, taxableCents: fixture.gross, pensionableCents: fixture.gross, insurableCents: fixture.gross, vacationableCents: 0, ehtCents: fixture.gross, workSafeCents: fixture.gross },
      minutes: { regular: fixture.regularMinutes, overtime15: fixture.overtimeMinutes ?? 0, overtime2: 0 },
    },
    ytdBefore: {},
    workDayIds: [],
    warnings: fixture.warnings ?? [],
    blockers: fixture.blockers ?? [],
    statement: fixture.noStatement
      ? undefined
      : {
          totals: {
            grossCents: fixture.gross,
            taxableCents: fixture.gross,
            cashCents: fixture.gross,
            nonCashTaxableCents: 0,
            nonTaxableCashCents: 0,
            cppEmployeeCents: fixture.cpp,
            cpp2EmployeeCents: fixture.cpp2 ?? 0,
            eiEmployeeCents: fixture.ei,
            incomeTaxCents: fixture.tax,
            otherDeductionsCents: fixture.other ?? 0,
            netCents: net,
            cppEmployerCents: fixture.employerCpp,
            cpp2EmployerCents: 0,
            eiEmployerCents: fixture.employerEi,
            employerCostCents: fixture.employerCost,
          },
        },
  };
  // A partial snapshot: the pay table reads only these fields.
  return value as unknown as PayrollCalculatedEmployee;
}

const employees = [
  employee({ id: "e1", name: "Avery", regularMinutes: 80 * 60, overtimeMinutes: 90, gross: 250000, cpp: 13500, cpp2: 200, ei: 4100, tax: 30000, other: 1500, employerCpp: 13500, employerEi: 5740, employerCost: 285000 }),
  employee({ id: "e2", name: "Blake", regularMinutes: 40 * 60, gross: 90000, cpp: 4500, ei: 1500, tax: 6000, employerCpp: 4500, employerEi: 2100, employerCost: 101000, warnings: ["Rounded to the cent."] }),
  employee({ id: "e3", name: "Casey", regularMinutes: 2 * 60, gross: 1000, cpp: 500, ei: 400, tax: 300, other: 900, employerCpp: 500, employerEi: 560, employerCost: 2200 }),
  employee({ id: "e4", name: "Devon", regularMinutes: 0, gross: 0, cpp: 0, ei: 0, tax: 0, employerCpp: 0, employerEi: 0, employerCost: 0, noStatement: true, blockers: ["Confirm the TD1 assumptions and complete same-employer year-to-date balances before calculating deductions."] }),
];
const input = { periodStart: "2026-03-01", periodEnd: "2026-03-14", payDate: "2026-03-20", runType: "regular", employeeIds: employees.map((row) => row.employeeId), method: "option1" };
const result = { input, employees } as unknown as Pick<PayrollCalculationPreview, "employees" | "input">;

const { rows, summary } = payrollPayTable(result);
assert.equal(rows.length, 4, "one row per employee");
assert.equal(summary.people, 4);
assert.equal(summary.payDate, "2026-03-20");

const avery = rows[0];
assert.equal(avery.regularHours, 80);
assert.equal(avery.overtimeHours, 1.5);
assert.equal(avery.deductionsCents, 13500 + 200 + 4100 + 30000 + 1500, "deductions are CPP + CPP2 + EI + tax + other");
assert.equal(avery.netCents, 250000 - 49300);
assert.equal(avery.cppCents, 13700, "CPP column includes CPP2");
assert.equal(avery.employerContributionsCents, 13500 + 5740);
assert.deepEqual(avery.statuses, [], "a clean row has no status");

assert.equal(rows[1].statuses[0]?.label, "Check notes", "warnings alone are a quiet note");
assert.equal(rows[1].statuses[0]?.tone, "info");

assert.equal(rows[2].netCents, 1000 - 2100);
assert.equal(rows[2].statuses[0]?.label, "Negative net pay");
assert.equal(rows[2].statuses[0]?.tone, "danger");

assert.equal(rows[3].netCents, null, "no statement: no net pay yet");
assert.equal(rows[3].regularHours, null);
assert.deepEqual(rows[3].statuses.map((status) => status.label), ["TD1 missing", "No hours entered"]);

const sum = (pick: (row: (typeof rows)[number]) => number | null) => rows.reduce((total, row) => total + (pick(row) ?? 0), 0);
assert.equal(summary.grossCents, sum((row) => row.grossCents), "total gross is the sum of the rows");
assert.equal(summary.grossCents, 341000);
assert.equal(summary.deductionsCents, sum((row) => row.deductionsCents));
assert.equal(summary.netCents, sum((row) => row.netCents));
assert.equal(summary.netCents, summary.grossCents - summary.deductionsCents, "net = gross − deductions over the calculated rows");
assert.equal(summary.employerCostCents, 285000 + 101000 + 2200);
assert.equal(summary.incompleteCount, 1);
assert.equal(summary.needsAttentionCount, 2, "negative net and TD1 rows need attention; a note does not");

console.log("payroll run summary: pay table rows, statuses and totals ok");
