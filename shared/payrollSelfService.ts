/**
 * Employee self-service for payroll: the rules both runtimes share.
 *
 * - Personal links: a long random token is shown or emailed once and stored
 *   only as a SHA-256 hash. A link belongs to one employee in one workspace,
 *   expires (90 days by default, renewable), can be revoked, and locks after
 *   five wrong answers to its second question (the employee's date of birth).
 * - A correct answer opens a 30-minute session, again stored only as a hash.
 *   Every read of personal pay data needs the link and the session together.
 * - Employee requests (TD1, address, bank account) change nothing until a
 *   payroll administrator approves them.
 * - T4 employee copies are built from the same slip data as the CRA XML.
 *   The full SIN is printed only on the official slip an administrator
 *   downloads; anything stored keeps the last three digits only.
 */

import type { BrandedReportData, BrandedReportSection } from "./brandedReportTypes";
import { bankingIssues, maskBanking, normalizeBanking } from "./cpa005";
import {
  prepareT4AnnualRecords,
  validatePayrollBusinessNumber,
  validatePayrollSin,
  type PayrollFilingAddress,
  type PayrollFilingPerson,
  type PayrollStatement,
  type PayrollT4AnnualRecord,
  type T4AnnualLimits,
} from "./payrollReporting";

/* ------------------------------------------------------------- links */

export const EMPLOYEE_PAY_LINK_DAYS = 90;
export const EMPLOYEE_PAY_MAX_ATTEMPTS = 5;
export const EMPLOYEE_PAY_SESSION_MINUTES = 30;
/** Route of the employee's page, under the app's base path. */
export const EMPLOYEE_PAY_ROUTE = "/my-pay";

const TOKEN_PATTERN = /^emp_[a-f0-9]{64}$/;
const SESSION_PATTERN = /^[a-f0-9]{64}$/;

function randomHex(bytes: number): string {
  const values = new Uint8Array(bytes);
  crypto.getRandomValues(values);
  return Array.from(values, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A personal link token: 256 random bits. */
export function newEmployeePayToken(): string {
  return `emp_${randomHex(32)}`;
}

/** A session secret returned once after a correct second answer. */
export function newEmployeePaySession(): string {
  return randomHex(32);
}

export function isEmployeePayToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

export function isEmployeePaySession(value: unknown): value is string {
  return typeof value === "string" && SESSION_PATTERN.test(value);
}

/** SHA-256 hex, the only form in which tokens and sessions are stored. */
export async function hashEmployeePaySecret(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function addDaysISO(fromISO: string, days: number): string {
  return new Date(Date.parse(fromISO) + days * 86_400_000).toISOString();
}

export type EmployeePayLinkState = "active" | "expired" | "revoked" | "locked";

export type EmployeePayLinkRow = {
  revokedAtISO?: string;
  lockedAtISO?: string;
  expiresAtISO: string;
};

export function employeePayLinkState(row: EmployeePayLinkRow, nowISO: string): EmployeePayLinkState {
  if (row.revokedAtISO) return "revoked";
  if (row.lockedAtISO) return "locked";
  if (!Number.isFinite(Date.parse(row.expiresAtISO)) || row.expiresAtISO <= nowISO) return "expired";
  return "active";
}

/** A date of birth as typed (YYYY-MM-DD), or null when it isn't a real date. */
export function cleanBirthDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) return null;
  return raw;
}

/** The second fact matches the record. Both sides must be real dates. */
export function birthDateMatches(stored: unknown, answer: unknown): boolean {
  const left = cleanBirthDate(stored);
  const right = cleanBirthDate(answer);
  return Boolean(left && right && left === right);
}

/** What an employee page may say about a SIN: the last three digits. */
export function maskedSin(last3?: string | null): string {
  return last3 && /^\d{3}$/.test(last3) ? `*** *** ${last3}` : "Not shown";
}

export function sinLastThree(sin: string): string {
  return validatePayrollSin(sin).slice(-3);
}

/* ------------------------------------------------------------ requests */

export type EmployeeRequestKind = "td1" | "address" | "bank";
export type EmployeeRequestStatus = "pending" | "approved" | "declined";

export const EMPLOYEE_REQUEST_LABELS: Record<EmployeeRequestKind, string> = {
  td1: "Tax form (TD1)",
  address: "Home address",
  bank: "Direct deposit account",
};

export type EmployeeAddressRequest = {
  line1: string;
  line2?: string;
  city: string;
  province: string;
  postalCode: string;
  country: string;
};

function boundedText(value: unknown, label: string, max: number, required = true): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    if (required) throw new Error(`Enter ${label}.`);
    return undefined;
  }
  if (text.length > max || /[\u0000-\u001F]/.test(text)) throw new Error(`${label[0].toUpperCase()}${label.slice(1)} is too long or has characters that can't be saved.`);
  return text;
}

export function cleanAddressRequest(input: Partial<EmployeeAddressRequest>): EmployeeAddressRequest {
  const typedCountry = boundedText(input.country, "the country", 60, false) ?? "CA";
  const country = ["CA", "CANADA"].includes(typedCountry.toUpperCase()) ? "CA" : typedCountry;
  const postalCode = boundedText(input.postalCode, "the postal code", 12)!.toUpperCase();
  if (country === "CA" && !/^[A-Z]\d[A-Z] ?\d[A-Z]\d$/.test(postalCode)) throw new Error("Enter a Canadian postal code such as V8V 1A1.");
  const line2 = boundedText(input.line2, "the unit", 120, false);
  return {
    line1: boundedText(input.line1, "the street address", 160)!,
    ...(line2 ? { line2 } : {}),
    city: boundedText(input.city, "the city", 80)!,
    province: boundedText(input.province, "the province", 40)!,
    postalCode: country === "CA" && postalCode.length === 6 ? `${postalCode.slice(0, 3)} ${postalCode.slice(3)}` : postalCode,
    country,
  };
}

export type EmployeeTd1FormRequest = {
  totalClaimCents: number;
  multipleEmployers: boolean;
  totalIncomeLessThanClaims: boolean;
};

export type EmployeeTd1Request = {
  year: number;
  federal?: EmployeeTd1FormRequest & { additionalTaxCents: number };
  bc?: EmployeeTd1FormRequest;
  residentOfCanada: true;
  /** The employee's full name, typed as their signature. */
  signedName: string;
};

function claimCents(value: unknown, label: string, max = 100_000_000): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) throw new Error(`${label} must be an amount of zero or more.`);
  return value;
}

function cleanTd1Form(raw: EmployeeTd1FormRequest | undefined, name: string): EmployeeTd1FormRequest | undefined {
  if (!raw) return undefined;
  const totalClaimCents = claimCents(raw.totalClaimCents, `The ${name} total claim`);
  if (typeof raw.multipleEmployers !== "boolean" || typeof raw.totalIncomeLessThanClaims !== "boolean") throw new Error(`Answer both ${name} questions.`);
  if (raw.multipleEmployers && totalClaimCents !== 0) throw new Error(`If you have more than one employer at the same time and claimed elsewhere, enter 0 as your ${name} total claim.`);
  if (raw.totalIncomeLessThanClaims && (raw.multipleEmployers || totalClaimCents === 0)) throw new Error(`The ${name} "income less than total claim" box needs a total claim above zero.`);
  return { totalClaimCents, multipleEmployers: raw.multipleEmployers, totalIncomeLessThanClaims: raw.totalIncomeLessThanClaims };
}

export function cleanTd1Request(raw: Partial<EmployeeTd1Request>, currentYear: number): EmployeeTd1Request {
  if (raw.year !== currentYear && raw.year !== currentYear + 1) throw new Error(`Choose the ${currentYear} or ${currentYear + 1} tax year.`);
  if (raw.residentOfCanada !== true) throw new Error("Confirm that you live in Canada. If you don't, ask your payroll administrator; your withholding needs a separate review.");
  const federal = raw.federal ? { ...cleanTd1Form(raw.federal, "federal")!, additionalTaxCents: claimCents(raw.federal.additionalTaxCents ?? 0, "Extra tax per pay", 10_000_000) } : undefined;
  const bc = cleanTd1Form(raw.bc, "B.C.");
  if (!federal && !bc) throw new Error("Fill in the federal form, the B.C. form, or both.");
  const signedName = boundedText(raw.signedName, "your full name as your signature", 120)!;
  return { year: raw.year, ...(federal ? { federal } : {}), ...(bc ? { bc } : {}), residentOfCanada: true, signedName };
}

export type EmployeeBankRequest = { institution: string; transit: string; account: string };

/** Validates bank details and returns them with the only summary that may be shown. */
export function checkedBankRequest(input: Partial<EmployeeBankRequest>) {
  const banking = normalizeBanking(input);
  const issue = bankingIssues(banking)[0];
  if (issue) throw new Error(issue.message);
  const { summary, ...masked } = maskBanking(banking);
  return { banking, masked, summary };
}

/* ---------------------------------------------------------- statements */

/** A pay statement as listed on the employee page: amounts only. */
export type EmployeeStatementSummary = {
  /** "native:<calculationId>" or "imported:<payStatementId>". */
  ref: string;
  payDate: string;
  periodStart: string;
  periodEnd: string;
  grossCents: number;
  deductionsCents: number;
  netCents: number;
  currency: string;
};

/** Employee deductions on one statement: CPP, CPP2, EI, income tax and other deductions. */
export function statementDeductionsCents(statement: Pick<PayrollStatement, "totals">): number {
  const t = statement.totals;
  return t.cppEmployeeCents + t.cpp2EmployeeCents + t.eiEmployeeCents + t.incomeTaxCents + t.otherDeductionsCents;
}

export function statementSummary(ref: string, statement: PayrollStatement): EmployeeStatementSummary {
  return {
    ref,
    payDate: statement.payDate,
    periodStart: statement.periodStart,
    periodEnd: statement.periodEnd,
    grossCents: statement.totals.grossCents,
    deductionsCents: statementDeductionsCents(statement),
    netCents: statement.totals.netCents,
    currency: statement.currency,
  };
}

export type EmployeeYearToDate = { year: number; grossCents: number; deductionsCents: number; netCents: number; asOfPayDate: string };

/** Year-to-date totals as printed on the newest statement of the year. */
export function statementYearToDate(statement: PayrollStatement): EmployeeYearToDate | null {
  const year = Number(statement.payDate.slice(0, 4));
  const ytd = statement.yearToDate;
  if (ytd && ytd.year === year) {
    return { year, grossCents: ytd.grossCents, deductionsCents: ytd.cppEmployeeCents + ytd.cpp2EmployeeCents + ytd.eiEmployeeCents + ytd.incomeTaxCents, netCents: ytd.netCents, asOfPayDate: statement.payDate };
  }
  const reported = statement.reportedYearToDate;
  if (reported && reported.year === year && reported.grossCents != null && reported.netCents != null) {
    const deductions = (reported.cppEmployeeCents ?? 0) + (reported.cpp2EmployeeCents ?? 0) + (reported.eiEmployeeCents ?? 0) + (reported.incomeTaxCents ?? 0) + (reported.otherDeductionsCents ?? 0);
    return { year, grossCents: reported.grossCents, deductionsCents: deductions, netCents: reported.netCents, asOfPayDate: statement.payDate };
  }
  return null;
}

function fileSafe(value: string): string {
  return value.replace(/[^\p{L}\p{N} _.-]+/gu, "").replace(/\s+/g, " ").trim().slice(0, 80) || "Employee";
}

/** "Lee, Ana - pay statement 2026-11-28.pdf": one file per employee and pay date. */
export function statementFileName(statement: Pick<PayrollStatement, "employee" | "payDate">): string {
  const parts = statement.employee.name.replace(/[^\p{L}\p{N} _.-]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  const name = parts.length > 1 ? `${parts.slice(-1)[0]}, ${parts.slice(0, -1).join(" ")}` : parts[0] ?? "Employee";
  return `${name} - pay statement ${statement.payDate}.pdf`;
}

/** Distinct names inside one ZIP, even for two people with the same name. */
export function uniqueFileNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : name.replace(/(\.[a-z]+)$/i, ` (${count})$1`);
  });
}

/* ------------------------------------------------- statement deliveries */

export type StatementDeliveryStatus = "queued" | "sent" | "not_sent" | "failed";

export const STATEMENT_NOT_SENT = {
  noEmail: "No email address on file. Add one on the Employees page.",
  noBirthDate: "No date of birth on file, which the pay page asks for. Add it on the Employees page.",
  ended: "Their employment has ended and their pay page link was revoked.",
  linkStopped: "Their pay page link was turned off or locked, so no new one was sent. Send them a new link from the Employees page if that's still right.",
} as const;

/* --------------------------------------------------- T4 employee copies */

export type T4EmployeeCopyAmounts = {
  employmentIncomeCents: number;
  cppEmployeeCents: number;
  cpp2EmployeeCents: number;
  eiEmployeeCents: number;
  incomeTaxCents: number;
  insurableEarningsCents: number;
  pensionableEarningsCents: number;
  rppContributionsCents?: number;
  unionDuesCents?: number;
  pensionAdjustmentCents?: number;
};

/** One T4 slip as the employee receives it, without the SIN. */
export type T4EmployeeCopySlip = {
  year: number;
  employerName: string;
  employerAddressLines: string[];
  /** Box 54: the employer's BN/RP payroll account. */
  payrollAccount: string;
  employeeName: string;
  employeeAddressLines: string[];
  provinceOfEmployment: string;
  amounts: T4EmployeeCopyAmounts;
  cppExempt: boolean;
  eiExempt: boolean;
  dentalBenefitsCode: string;
  rppRegistrationNumber?: string;
  otherInformation: Array<{ code: string; amountCents: number }>;
};

export type T4EmployeeCopy = { employeeId: string; slip: T4EmployeeCopySlip; sin: string };
export type T4EmployeeCopyProblem = { employeeId: string; message: string };

export function filingAddressLines(address: PayrollFilingAddress): string[] {
  return [address.line1, address.line2, [address.city, address.province, address.postalCode].filter(Boolean).join(" "), address.country]
    .map((line) => (line ?? "").trim())
    .filter(Boolean);
}

function personName(person: PayrollFilingPerson): string {
  return [person.givenName, person.initial, person.surname].map((part) => (part ?? "").trim()).filter(Boolean).join(" ");
}

/**
 * Employee copies from the reviewed slip data the T4 XML is built from: the
 * same annual caps (prepareT4AnnualRecords), the same identities. A record
 * missing what the official slip needs is reported, not guessed.
 */
export function buildT4EmployeeCopies(input: {
  year: number;
  records: PayrollT4AnnualRecord[];
  annualLimits?: T4AnnualLimits;
  identities: PayrollFilingPerson[];
  employer: { name: string; payrollAccount: string; address: PayrollFilingAddress };
}): { copies: T4EmployeeCopy[]; problems: T4EmployeeCopyProblem[] } {
  const problems: T4EmployeeCopyProblem[] = [];
  const employerName = input.employer.name.trim();
  if (!employerName) return { copies: [], problems: [{ employeeId: "", message: "Enter the legal employer name." }] };
  let payrollAccount: string;
  try {
    payrollAccount = validatePayrollBusinessNumber(input.employer.payrollAccount, true);
  } catch (error) {
    return { copies: [], problems: [{ employeeId: "", message: error instanceof Error ? error.message : "Enter the BN/RP payroll account." }] };
  }
  let records: PayrollT4AnnualRecord[];
  try {
    records = prepareT4AnnualRecords(input.records, input.year, input.annualLimits);
  } catch (error) {
    return { copies: [], problems: [{ employeeId: "", message: error instanceof Error ? error.message : "Review the annual earnings limits." }] };
  }
  const people = new Map(input.identities.map((person) => [person.employeeId, person]));
  const copies: T4EmployeeCopy[] = [];
  for (const row of records) {
    const person = people.get(row.employeeId);
    try {
      if (!person || !person.surname.trim() || !person.givenName.trim()) throw new Error("Enter the recipient's legal name and address above.");
      const sin = validatePayrollSin(person.sin);
      if (typeof row.cppExempt !== "boolean" || typeof row.eiExempt !== "boolean") throw new Error("Confirm the CPP and EI exempt status.");
      if (!["1", "2", "3", "4", "5"].includes(row.dentalBenefitsCode ?? "")) throw new Error("Choose the dental benefit code (box 45).");
      if (row.rppClassificationRequired && row.rppClassificationConfirmed !== true) throw new Error("Review the registered-plan classification (box 20).");
      copies.push({
        employeeId: row.employeeId,
        sin,
        slip: {
          year: input.year,
          employerName,
          employerAddressLines: filingAddressLines(input.employer.address),
          payrollAccount,
          employeeName: personName(person),
          employeeAddressLines: filingAddressLines(person.address),
          provinceOfEmployment: row.provinceOfEmployment,
          amounts: {
            employmentIncomeCents: row.employmentIncomeCents,
            cppEmployeeCents: row.cppEmployeeCents,
            cpp2EmployeeCents: row.cpp2EmployeeCents,
            eiEmployeeCents: row.eiEmployeeCents,
            incomeTaxCents: row.incomeTaxCents,
            insurableEarningsCents: row.insurableEarningsCents,
            pensionableEarningsCents: row.pensionableEarningsCents,
            ...(row.rppContributionsCents != null ? { rppContributionsCents: row.rppContributionsCents } : {}),
            ...(row.unionDuesCents != null ? { unionDuesCents: row.unionDuesCents } : {}),
            ...(row.pensionAdjustmentCents != null ? { pensionAdjustmentCents: row.pensionAdjustmentCents } : {}),
          },
          cppExempt: row.cppExempt,
          eiExempt: row.eiExempt,
          dentalBenefitsCode: row.dentalBenefitsCode!,
          ...(row.rppRegistrationNumber ? { rppRegistrationNumber: row.rppRegistrationNumber } : {}),
          otherInformation: (row.otherInformation ?? []).map((item) => ({ code: item.code, amountCents: item.amountCents })),
        },
      });
    } catch (error) {
      problems.push({ employeeId: row.employeeId, message: error instanceof Error ? error.message : "Complete this recipient's slip." });
    }
  }
  return { copies, problems };
}

const DENTAL_LABELS: Record<string, string> = {
  "1": "1 — Not eligible to access any dental care insurance or coverage",
  "2": "2 — Payee only",
  "3": "3 — Payee, spouse and dependent children",
  "4": "4 — Payee and their spouse",
  "5": "5 — Payee and their dependent children",
};

function cad(cents: number): string {
  return new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", minimumFractionDigits: 2 }).format(cents / 100);
}

/**
 * The employee copy as a branded report: box numbers and labels as on the
 * CRA T4 slip. `sinText` is the full SIN on the official copy an
 * administrator downloads, or the masked form everywhere else.
 */
export function t4EmployeeCopyReport(slip: T4EmployeeCopySlip, sinText: string): BrandedReportData {
  const a = slip.amounts;
  const amountRows: Array<[string, string, number | undefined]> = [
    ["14", "Employment income", a.employmentIncomeCents],
    ["16", "Employee's CPP contributions", a.cppEmployeeCents],
    ["16A", "Employee's second CPP contributions", a.cpp2EmployeeCents],
    ["18", "Employee's EI premiums", a.eiEmployeeCents],
    ["20", "RPP contributions", a.rppContributionsCents],
    ["22", "Income tax deducted", a.incomeTaxCents],
    ["24", "EI insurable earnings", a.insurableEarningsCents],
    ["26", "CPP/QPP pensionable earnings", a.pensionableEarningsCents],
    ["44", "Union dues", a.unionDuesCents],
    ["52", "Pension adjustment", a.pensionAdjustmentCents],
  ];
  const columns = [
    { key: "box", label: "Box", width: 0.6 },
    { key: "label", label: "Description", width: 3 },
    { key: "value", label: "Amount", align: "right" as const, width: 1.4 },
  ];
  const sections: BrandedReportSection[] = [
    {
      title: "Employer",
      columns,
      rows: [
        { key: "employer-name", cells: ["", "Employer's name", slip.employerName] },
        ...slip.employerAddressLines.map((line, index) => ({ key: `employer-address-${index}`, cells: ["", index === 0 ? "Address" : "", line] })),
        { key: "box-54", cells: ["54", "Employer's account number", slip.payrollAccount] },
      ],
    },
    {
      title: "Employee",
      columns,
      rows: [
        { key: "employee-name", cells: ["", "Employee's name", slip.employeeName] },
        ...slip.employeeAddressLines.map((line, index) => ({ key: `employee-address-${index}`, cells: ["", index === 0 ? "Address" : "", line] })),
        { key: "box-10", cells: ["10", "Province of employment", slip.provinceOfEmployment] },
        { key: "box-12", cells: ["12", "Social insurance number", sinText] },
        { key: "box-28", cells: ["28", "Exempt – CPP/QPP, EI", `CPP/QPP: ${slip.cppExempt ? "exempt" : "not exempt"} · EI: ${slip.eiExempt ? "exempt" : "not exempt"}`] },
        { key: "box-45", cells: ["45", "Employer-offered dental benefits", DENTAL_LABELS[slip.dentalBenefitsCode] ?? slip.dentalBenefitsCode] },
        ...(slip.rppRegistrationNumber ? [{ key: "box-50", cells: ["50", "RPP or DPSP registration number", slip.rppRegistrationNumber] }] : []),
      ],
    },
    {
      title: "Amounts",
      columns,
      rows: amountRows
        .filter(([box, , value]) => value != null || ["14", "16", "18", "22", "24", "26"].includes(box))
        .map(([box, label, value]) => ({ key: `box-${box}`, cells: [box, label, cad(value ?? 0)] })),
    },
  ];
  if (slip.otherInformation.length) {
    sections.push({
      title: "Other information",
      columns,
      rows: slip.otherInformation.map((item, index) => ({ key: `other-${index}`, cells: [item.code, "Other information", cad(item.amountCents)] })),
    });
  }
  return {
    title: `T4 ${slip.year} — Statement of Remuneration Paid`,
    subtitle: "Employee copy. Keep it with your tax records.",
    filterSummary: [`Year ${slip.year}`, slip.employeeName, `Province of employment ${slip.provinceOfEmployment}`],
    currency: "CAD",
    sections,
  };
}

export function t4CopyFileName(slip: Pick<T4EmployeeCopySlip, "employeeName" | "year" | "provinceOfEmployment">, multipleProvinces = false): string {
  const parts = slip.employeeName.trim().split(/\s+/);
  const name = parts.length > 1 ? `${parts.slice(-1)[0]} ${parts.slice(0, -1).join(" ")}` : parts[0] ?? "Employee";
  return `${fileSafe(name)} - T4 ${slip.year}${multipleProvinces ? ` ${slip.provinceOfEmployment}` : ""}.pdf`;
}

const NINE_DIGITS = /(?<!\d)\d{3}[ -]?\d{3}[ -]?\d{3}(?!\d)/;

/** A stored slip is checked again on the server: bounded, whole-cent and without a SIN. */
export function cleanStoredT4Slip(raw: T4EmployeeCopySlip, year: number): T4EmployeeCopySlip {
  if (!raw || raw.year !== year) throw new Error("Each slip must belong to the chosen year.");
  const text = (value: unknown, label: string, max = 160) => {
    if (typeof value !== "string" || value.length > max || /[\u0000-\u001F]/.test(value)) throw new Error(`${label} is missing or too long.`);
    if (NINE_DIGITS.test(value) && label !== "Employer account") throw new Error("A stored T4 copy can't include a SIN.");
    return value.trim();
  };
  const lines = (value: unknown, label: string) => {
    if (!Array.isArray(value) || value.length > 6) throw new Error(`${label} must be up to six lines.`);
    return value.map((line) => text(line, label));
  };
  const amount = (value: unknown, label: string) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || Math.abs(value) > 100_000_000_000) throw new Error(`${label} must be whole cents.`);
    return value;
  };
  const optionalAmount = (value: unknown, label: string) => (value == null ? undefined : amount(value, label));
  const a = raw.amounts;
  if (!a || typeof a !== "object") throw new Error("Slip amounts are missing.");
  const other = Array.isArray(raw.otherInformation) ? raw.otherInformation : [];
  if (other.length > 40) throw new Error("Too many other-information boxes.");
  const rpp = optionalAmount(a.rppContributionsCents, "Box 20");
  const union = optionalAmount(a.unionDuesCents, "Box 44");
  const pension = optionalAmount(a.pensionAdjustmentCents, "Box 52");
  return {
    year,
    employerName: text(raw.employerName, "Employer name"),
    employerAddressLines: lines(raw.employerAddressLines, "Employer address"),
    payrollAccount: validatePayrollBusinessNumber(text(raw.payrollAccount, "Employer account", 20), true),
    employeeName: text(raw.employeeName, "Employee name"),
    employeeAddressLines: lines(raw.employeeAddressLines, "Employee address"),
    provinceOfEmployment: text(raw.provinceOfEmployment, "Province of employment", 4),
    amounts: {
      employmentIncomeCents: amount(a.employmentIncomeCents, "Box 14"),
      cppEmployeeCents: amount(a.cppEmployeeCents, "Box 16"),
      cpp2EmployeeCents: amount(a.cpp2EmployeeCents, "Box 16A"),
      eiEmployeeCents: amount(a.eiEmployeeCents, "Box 18"),
      incomeTaxCents: amount(a.incomeTaxCents, "Box 22"),
      insurableEarningsCents: amount(a.insurableEarningsCents, "Box 24"),
      pensionableEarningsCents: amount(a.pensionableEarningsCents, "Box 26"),
      ...(rpp != null ? { rppContributionsCents: rpp } : {}),
      ...(union != null ? { unionDuesCents: union } : {}),
      ...(pension != null ? { pensionAdjustmentCents: pension } : {}),
    },
    cppExempt: raw.cppExempt === true,
    eiExempt: raw.eiExempt === true,
    dentalBenefitsCode: ["1", "2", "3", "4", "5"].includes(raw.dentalBenefitsCode) ? raw.dentalBenefitsCode : (() => { throw new Error("Box 45 needs a dental benefit code."); })(),
    ...(raw.rppRegistrationNumber ? { rppRegistrationNumber: text(raw.rppRegistrationNumber, "Box 50", 12) } : {}),
    otherInformation: other.map((item) => ({ code: text(item.code, "Other information code", 4), amountCents: amount(item.amountCents, "Other information amount") })),
  };
}
