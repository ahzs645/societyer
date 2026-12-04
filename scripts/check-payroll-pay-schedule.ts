/**
 * Generated pay schedules (shared/payrollPaySchedule.ts): pay dates from a
 * frequency and first pay date, weekend and B.C. statutory holiday moves to
 * the previous business day (and turning that off), single-date overrides,
 * quarterly and annual honoraria, the pay periods behind each date, and the
 * employer year's validation that saved dates match their schedule.
 */
import assert from "node:assert/strict";
import { cleanPayrollEmployer } from "../shared/payrollCalculationValidation";
import type { EmployerSettingsFields } from "../shared/payrollCalculation";
import { BC_STATUTORY_HOLIDAYS } from "../shared/payrollEarnings";
import {
  bcStatutoryHolidays,
  generatePaySchedule,
  nextPayPeriod,
  nonBusinessReason,
  payScheduleDates,
  previousBusinessDay,
} from "../shared/payrollPaySchedule";

/* B.C. statutory holidays by rule match the reviewed list. */
for (const year of [2024, 2025, 2026]) {
  const reviewed = BC_STATUTORY_HOLIDAYS.filter((date) => date.startsWith(String(year))).sort();
  assert.deepEqual([...bcStatutoryHolidays(year)].sort(), reviewed, `${year} B.C. statutory holidays`);
}
assert.equal(nonBusinessReason("2026-12-25"), "holiday");
assert.equal(nonBusinessReason("2026-02-28"), "weekend");
assert.equal(nonBusinessReason("2026-02-27"), null);
assert.equal(previousBusinessDay("2026-04-06"), "2026-04-06", "Easter Monday is not a B.C. statutory holiday");
assert.equal(previousBusinessDay("2026-04-03"), "2026-04-02", "Good Friday moves to Thursday");
assert.equal(previousBusinessDay("2026-07-05"), "2026-07-03", "Sunday moves to Friday");

/* Every two weeks: 26 Fridays in 2026 from January 9; Christmas moves to the 24th. */
const biweekly = generatePaySchedule("biweekly", { firstPayDate: "2026-01-09", payLagDays: 6, shiftNonBusinessDays: true }, 2026);
assert.equal(biweekly.length, 26);
assert.equal(biweekly[0].payDate, "2026-01-09");
assert.equal(biweekly[0].periodEnd, "2026-01-03", "the period ends six days before pay day");
assert.equal(biweekly[0].periodStart, "2025-12-21", "and starts the day after the previous period ended");
for (let index = 1; index < biweekly.length; index += 1) assert.equal(biweekly[index].periodStart, `${new Date(Date.parse(`${biweekly[index - 1].periodEnd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)}`, "periods follow each other without gaps");
const christmas = biweekly.find((period) => period.scheduledDate === "2026-12-25")!;
assert.equal(christmas.payDate, "2026-12-24");
assert.equal(christmas.moved, "holiday");
const unshifted = generatePaySchedule("biweekly", { firstPayDate: "2026-01-09", payLagDays: 6, shiftNonBusinessDays: false }, 2026);
assert.equal(unshifted.at(-1)!.payDate, "2026-12-25", "moving dates can be turned off");
assert.equal(generatePaySchedule("biweekly", { firstPayDate: "2025-01-03", payLagDays: 0, shiftNonBusinessDays: false }, 2026)[0].payDate, "2026-01-02", "a first pay date in another year still sets the rhythm");

/* Weekly, twice a month, monthly, quarterly, annual. */
assert.ok([52, 53].includes(generatePaySchedule("weekly", { firstPayDate: "2026-01-02", payLagDays: 0, shiftNonBusinessDays: true }, 2026).length));
const semimonthly = generatePaySchedule("semimonthly", { firstPayDate: "2026-01-15", payLagDays: 0, shiftNonBusinessDays: true }, 2026);
assert.equal(semimonthly.length, 24);
assert.equal(semimonthly[1].scheduledDate, "2026-01-31");
assert.equal(semimonthly[1].payDate, "2026-01-30", "Saturday the 31st moves to Friday");
assert.equal(semimonthly[3].scheduledDate, "2026-02-28");
assert.equal(semimonthly[2].periodStart, "2026-02-01");
assert.equal(semimonthly[2].periodEnd, "2026-02-15");
const monthly = generatePaySchedule("monthly", { firstPayDate: "2026-01-31", payLagDays: 0, shiftNonBusinessDays: false }, 2026);
assert.equal(monthly.length, 12);
assert.equal(monthly[1].payDate, "2026-02-28", "the 31st becomes the last day of a shorter month");
const quarterly = generatePaySchedule("quarterly", { firstPayDate: "2026-03-31", payLagDays: 0, shiftNonBusinessDays: true }, 2026);
assert.deepEqual(quarterly.map((period) => period.scheduledDate), ["2026-03-31", "2026-06-30", "2026-09-30", "2026-12-31"]);
assert.equal(quarterly[2].payDate, "2026-09-29", "National Day for Truth and Reconciliation moves the honorarium back a day");
assert.equal(quarterly[0].periodStart, "2026-01-01");
const annual = generatePaySchedule("annual", { firstPayDate: "2025-06-15", payLagDays: 0, shiftNonBusinessDays: true }, 2026);
assert.equal(annual.length, 1);
assert.equal(annual[0].payDate, "2026-06-15");
assert.equal(annual[0].periodStart, "2025-06-16");

/* Override one date by hand. */
const overridden = generatePaySchedule("semimonthly", { firstPayDate: "2026-01-15", payLagDays: 0, shiftNonBusinessDays: true, overrides: [{ scheduled: "2026-12-31", actual: "2026-12-23" }] }, 2026);
assert.equal(overridden.at(-1)!.payDate, "2026-12-23");
assert.equal(overridden.at(-1)!.moved, "override");
assert.throws(() => generatePaySchedule("monthly", { firstPayDate: "2026-01-15", payLagDays: 40, shiftNonBusinessDays: true }, 2026), /0 to 31/);

/* Next pay date for the payroll home. */
assert.equal(nextPayPeriod(biweekly, "2026-12-20")!.payDate, "2026-12-24");
assert.equal(nextPayPeriod(biweekly, "2026-12-26"), null);

/* The employer year keeps generated dates only when they match the schedule. */
const paySchedule = { firstPayDate: "2026-01-15", payLagDays: 0, shiftNonBusinessDays: true };
const employer: EmployerSettingsFields = {
  year: 2026,
  payFrequency: "semimonthly",
  payDates: payScheduleDates(semimonthly),
  paySchedule,
  eiEmployerMultiplier: 1.4,
  ehtEmployerClass: "ordinary",
  ehtOpeningRemunerationCents: 0,
  ehtOpeningThroughDate: "2025-12-31",
  ehtOpeningConfirmed: true,
  ehtOpeningSourceReference: "Confirmed zero opening",
  ehtOpeningRepresentedPayRunIds: [],
  ehtAssociated: false,
  ehtPermanentEstablishmentDays: 365,
  workSafeRatePer100Dollars: 1.2,
  workSafeAssessableLimitCents: 12750000,
  workSafeClassificationCode: "reviewed",
  workSafeRateEvidence: "Actual reviewed annual net rate",
  employerBenefitsCentsPerPay: 0,
  employerPensionPercent: 0,
};
const cleaned = cleanPayrollEmployer(employer);
assert.deepEqual(cleaned.paySchedule, paySchedule, "the schedule settings are kept");
assert.deepEqual(cleaned.payDates, payScheduleDates(semimonthly));
assert.throws(() => cleanPayrollEmployer({ ...employer, payDates: [...employer.payDates.slice(0, -1), "2026-12-30"] }), /don't match the pay schedule/);
assert.equal(cleanPayrollEmployer({ ...employer, paySchedule: undefined }).paySchedule, undefined, "a typed calendar without a schedule still saves");
const quarterlyEmployer = cleanPayrollEmployer({ ...employer, payFrequency: "quarterly", payDates: payScheduleDates(quarterly), paySchedule: { firstPayDate: "2026-03-31", payLagDays: 0, shiftNonBusinessDays: true } });
assert.equal(quarterlyEmployer.payDates.length, 4, "a quarterly honoraria calendar has four dates");
assert.throws(() => cleanPayrollEmployer({ ...employer, payFrequency: "annual", payDates: ["2026-06-15", "2026-12-15"], paySchedule: undefined }), /1-date annual/);

console.log("payroll pay schedule: generation, holiday moves, overrides, honoraria frequencies and validation ok");
