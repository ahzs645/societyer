/**
 * Wave pay stub → Societyer pay statement.
 *
 * Pure and deterministic: the input is the JSON Societyer keeps on each
 * imported Wave pay stub document (`documents.sourcePayloadJson`), the output
 * is a `PayrollStatement` that passes `validatePayrollStatement` exactly.
 *
 * Wave prints amounts as display strings ("$1,234.56", "($3.41)" for amounts
 * taken off). Everything here is converted to integer cents and reconciled:
 * earnings to gross, tax lines to the stub's amounts, gross less deductions to
 * the printed net pay. A disagreement throws rather than producing a statement
 * that doesn't add up.
 *
 * Wave doesn't print per-line pensionable / insurable / vacationable / EHT /
 * WorkSafe amounts or employer contributions. The per-line bases are derived
 * from each earning's type (and the statement says so in a warning); employer
 * contributions are taken from the caller (the pay run line) when known.
 *
 * Only the fields named below are read, so personal identifiers on the stub
 * (SIN, birth date, bank details) never reach the statement.
 */
import {
  validatePayrollStatement,
  type PayrollStatement,
  type PayrollStatementEarning,
  type PayrollStatementReportedYearToDate,
} from "../payrollReporting";

export type WaveStatementLine = {
  label: string;
  rate?: string | null;
  amount?: string | null;
  ytd?: string | null;
};

export type WaveStubSection = { amount?: string | null; ytd?: string | null };

export type WaveStubStatement = {
  employer?: { name?: string | null; address?: string | null } | null;
  employee?: { name?: string | null; address?: string | null } | null;
  payTotal?: string | null;
  paidBy?: string | null;
  earnings?: WaveStatementLine[] | null;
  taxes?: WaveStatementLine[] | null;
  deductions?: WaveStatementLine[] | null;
  nonTaxable?: WaveStatementLine[] | null;
  nonCashTaxable?: WaveStatementLine[] | null;
  nonCashNonTaxable?: WaveStatementLine[] | null;
  sections?: Record<string, WaveStubSection | null | undefined> | null;
  regularHours?: number | null;
  availableVacationHours?: number | null;
  availableSickHours?: number | null;
};

export type WaveStubAmounts = {
  grossCents?: number;
  cppCents?: number;
  cpp2Cents?: number;
  eiCents?: number;
  federalTaxCents?: number;
  provincialTaxCents?: number;
  netCents?: number;
};

export type WaveStubPayload = WaveStubAmounts & {
  provider?: string;
  runId: string;
  statementNumber: string | number;
  waveEmployeeId: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  amounts?: WaveStubAmounts | null;
  statement: WaveStubStatement;
};

export type WaveStatementContext = {
  /** Used when the stub doesn't print the employer's name. */
  employerName?: string;
  /** Used when the stub doesn't print the employee's name. */
  employeeName?: string;
  /** Two-letter code; otherwise read from the employer (then employee) address. */
  provinceOfEmployment?: string;
  currency?: string;
  /** Employer contributions from the pay run line; Wave stubs don't print them. */
  employerContributions?: {
    cppCents?: number;
    cpp2Cents?: number;
    eiCents?: number;
  };
};

export const WAVE_PROVIDER = "Wave";

export const WAVE_DERIVED_BASES_WARNING =
  "Pensionable, insurable, vacationable, EHT and WorkSafe amounts for each earning were derived from the earning type at import; Wave does not print them.";
export const WAVE_EMPLOYER_CONTRIBUTIONS_WARNING =
  "Wave pay stubs don't print employer CPP, CPP2 or EI, and none were supplied with this import.";

/** `wave:<run>:<statementNumber>`: stable across re-imports of the same stub. */
export function waveStatementKey(
  payload: Pick<WaveStubPayload, "runId" | "statementNumber">,
): string {
  const run = requiredText(payload.runId, "Wave run ID");
  const number = requiredText(
    payload.statementNumber == null ? "" : String(payload.statementNumber),
    "Wave statement number",
  );
  return `wave:${run}:${number}`;
}

/**
 * Parse a Wave display amount into integer cents. Parentheses or a leading
 * minus mean a negative amount. Blank / null / "—" read as `null`.
 */
export function parseWaveMoney(value: string | null | undefined): number | null {
  if (value == null) return null;
  const raw = value.trim();
  if (!raw || raw === "-" || raw === "—" || raw === "–") return null;
  const match = /^(\()?\s*(-)?\s*(?:CA)?\$?\s*(-)?\s*(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?\s*(\))?$/.exec(
    raw,
  );
  if (!match || Boolean(match[1]) !== Boolean(match[6]))
    throw new Error(`Unrecognized Wave amount "${raw}".`);
  const whole = Number(match[4].replaceAll(",", ""));
  const fraction = Number((match[5] ?? "0").padEnd(2, "0"));
  const cents = whole * 100 + fraction;
  if (!Number.isSafeInteger(cents))
    throw new Error(`Wave amount "${raw}" is too large.`);
  const negative = Boolean(match[1]) || Boolean(match[2]) || Boolean(match[3]);
  return negative ? negate(cents) : cents;
}

/** "$20.00/hour" → 2000. Other units (per year, per period) aren't hourly rates. */
export function parseWaveHourlyRate(value: string | null | undefined): number | null {
  if (value == null || !value.trim()) return null;
  const match = /^(.*?)\s*\/\s*(?:hr|hour)s?$/i.exec(value.trim());
  if (!match) return null;
  const cents = parseWaveMoney(match[1]);
  return cents != null && cents >= 0 ? cents : null;
}

type EarningKind = "REG" | "VAC" | "HOL" | "SICK" | "OT" | "OTHER";

export function waveEarningCode(label: string): EarningKind {
  const text = label.toLowerCase();
  if (/overtime|\bot\b/.test(text)) return "OT";
  if (/vacation/.test(text)) return "VAC";
  if (/holiday|\bstat\b/.test(text)) return "HOL";
  if (/sick/.test(text)) return "SICK";
  if (/regular|salary|wage/.test(text)) return "REG";
  return "OTHER";
}

type TaxKind = "cpp" | "cpp2" | "ei" | "federal" | "provincial";

function waveTaxKind(label: string): TaxKind {
  const text = label.toLowerCase();
  if (/quebec|qpp|qpip/.test(text))
    throw new Error(
      `Wave tax line "${label}" is a Quebec deduction; Quebec statements aren't supported by this import.`,
    );
  if (/second additional cpp|\bcpp2\b|cpp 2/.test(text)) return "cpp2";
  if (/canada pension plan|^cpp\b/.test(text)) return "cpp";
  if (/employment insurance|^ei\b/.test(text)) return "ei";
  if (/federal/.test(text)) return "federal";
  if (/provincial|province/.test(text)) return "provincial";
  throw new Error(`Unrecognized Wave tax line "${label}".`);
}

const PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"];

function provinceFromAddress(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const found = [...address.matchAll(/\b([A-Z]{2})\b/g)]
    .map((match) => match[1])
    .filter((code) => PROVINCES.includes(code));
  return found[found.length - 1];
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${label} is missing from the Wave pay stub.`);
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function lineAmount(line: WaveStatementLine, label: string): number {
  return parseWaveMoney(line.amount) ?? (() => {
    throw new Error(`${label} "${line.label}" has no amount.`);
  })();
}

/** Negate without producing -0, which strict equality checks treat as distinct. */
function negate(value: number): number {
  return value === 0 ? 0 : -value;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Per-line bases by earning type. All are cash, taxable and in gross. */
function earningLine(
  key: string,
  line: WaveStatementLine,
  code: EarningKind,
  hours: number | undefined,
): PayrollStatementEarning {
  const amountCents = lineAmount(line, "Earning");
  const rateCents = parseWaveHourlyRate(line.rate);
  const ytd = parseWaveMoney(line.ytd);
  // Vacation pay isn't itself vacationable; an unrecognized earning isn't
  // assumed to be. Everything else Wave prints under earnings is wages.
  const vacationable = code === "VAC" || code === "OTHER" ? 0 : amountCents;
  return {
    key,
    label: requiredText(line.label, "Earning label"),
    code,
    ...(hours == null ? {} : { hours }),
    ...(rateCents == null ? {} : { rateCents }),
    amountCents,
    cashCents: amountCents,
    taxableCents: amountCents,
    pensionableCents: amountCents,
    insurableCents: amountCents,
    vacationableCents: vacationable,
    ehtCents: amountCents,
    workSafeCents: amountCents,
    ...(ytd == null ? {} : { yearToDateCents: ytd }),
  };
}

function benefitLine(
  key: string,
  line: WaveStatementLine,
  code: "NONTAX" | "BEN" | "NCNT",
): PayrollStatementEarning {
  const amountCents = lineAmount(line, "Benefit");
  const ytd = parseWaveMoney(line.ytd);
  // Nontaxable cash (reimbursements) is paid but not remuneration; taxable
  // noncash benefits are taxable, pensionable and EHT-assessable but neither
  // cash nor insurable; nontaxable noncash benefits are informational only.
  const cash = code === "NONTAX" ? amountCents : 0;
  const taxable = code === "BEN" ? amountCents : 0;
  return {
    key,
    label: requiredText(line.label, "Benefit label"),
    code,
    amountCents,
    cashCents: cash,
    taxableCents: taxable,
    pensionableCents: taxable,
    insurableCents: 0,
    vacationableCents: 0,
    ehtCents: taxable,
    workSafeCents: 0,
    ...(ytd == null ? {} : { yearToDateCents: ytd }),
  };
}

function amountsOf(payload: WaveStubPayload): WaveStubAmounts {
  return payload.amounts ?? {
    grossCents: payload.grossCents,
    cppCents: payload.cppCents,
    cpp2Cents: payload.cpp2Cents,
    eiCents: payload.eiCents,
    federalTaxCents: payload.federalTaxCents,
    provincialTaxCents: payload.provincialTaxCents,
    netCents: payload.netCents,
  };
}

function section(
  statement: WaveStubStatement,
  name: string,
): WaveStubSection | undefined {
  const sections = statement.sections ?? {};
  const key = Object.keys(sections).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  return key ? (sections[key] ?? undefined) : undefined;
}

/** Convert one Wave pay stub payload into a validated, finalized pay statement. */
export function waveStubToPayrollStatement(
  payload: WaveStubPayload,
  context: WaveStatementContext = {},
): PayrollStatement {
  if (payload.provider != null && payload.provider.toLowerCase() !== "wave")
    throw new Error(`Expected a Wave pay stub, not "${payload.provider}".`);
  const stub = payload.statement;
  if (!stub || typeof stub !== "object")
    throw new Error("The Wave pay stub has no parsed statement.");
  const key = waveStatementKey(payload);
  const statementNumber = String(payload.statementNumber).trim();
  const warnings: string[] = [WAVE_DERIVED_BASES_WARNING];

  // Earnings. Hours go on the regular line, where Wave prints its rate.
  const regularHours =
    typeof stub.regularHours === "number" && Number.isFinite(stub.regularHours) && stub.regularHours >= 0
      ? stub.regularHours
      : undefined;
  let hoursPlaced = false;
  const earnings: PayrollStatementEarning[] = (stub.earnings ?? []).map((line, index) => {
    const code = waveEarningCode(line.label ?? "");
    const hours = code === "REG" && !hoursPlaced ? regularHours : undefined;
    if (hours != null) hoursPlaced = true;
    if (code === "OTHER")
      warnings.push(
        `"${line.label}" isn't a recognized Wave earning; it was recorded as taxable wages that don't earn vacation pay.`,
      );
    return earningLine(`earning-${index + 1}`, line, code, hours);
  });
  (stub.nonTaxable ?? []).forEach((line, index) =>
    earnings.push(benefitLine(`nontaxable-${index + 1}`, line, "NONTAX")),
  );
  (stub.nonCashTaxable ?? []).forEach((line, index) =>
    earnings.push(benefitLine(`noncash-taxable-${index + 1}`, line, "BEN")),
  );
  (stub.nonCashNonTaxable ?? []).forEach((line, index) =>
    earnings.push(benefitLine(`noncash-nontaxable-${index + 1}`, line, "NCNT")),
  );

  const wages = earnings.filter((line) => !["NONTAX", "BEN", "NCNT"].includes(line.code));
  const wagesCents = sum(wages.map((line) => line.amountCents));
  const taxableCents = sum(earnings.map((line) => line.taxableCents));
  const cashCents = sum(earnings.map((line) => line.cashCents));
  const nonCashTaxableCents = sum(earnings.filter((line) => line.code === "BEN").map((line) => line.amountCents));
  const nonTaxableCashCents = sum(earnings.filter((line) => line.code === "NONTAX").map((line) => line.amountCents));

  const amounts = amountsOf(payload);
  const printedGross = parseWaveMoney(section(stub, "Gross income")?.amount);
  for (const [label, expected] of [
    ["printed gross income", printedGross],
    ["stub gross amount", amounts.grossCents ?? null],
  ] as const)
    if (expected != null && expected !== wagesCents)
      throw new Error(
        `Wave earnings total ${wagesCents} cents but the ${label} is ${expected} cents.`,
      );

  // Taxes: printed as amounts taken off, so negate.
  const deductions: Record<TaxKind, number> = { cpp: 0, cpp2: 0, ei: 0, federal: 0, provincial: 0 };
  const deductionYtd: Partial<Record<TaxKind, number>> = {};
  for (const line of stub.taxes ?? []) {
    const kind = waveTaxKind(requiredText(line.label, "Tax label"));
    deductions[kind] += negate(lineAmount(line, "Tax"));
    const ytd = parseWaveMoney(line.ytd);
    if (ytd != null) deductionYtd[kind] = (deductionYtd[kind] ?? 0) + negate(ytd);
  }
  for (const [kind, expected] of [
    ["cpp", amounts.cppCents],
    ["cpp2", amounts.cpp2Cents],
    ["ei", amounts.eiCents],
    ["federal", amounts.federalTaxCents],
    ["provincial", amounts.provincialTaxCents],
  ] as const)
    if (expected != null && expected !== deductions[kind])
      throw new Error(
        `Wave ${kind} withholding on the stub (${deductions[kind]} cents) doesn't match the imported amount (${expected} cents).`,
      );

  const otherDeductions = (stub.deductions ?? []).map((line) => ({
    label: requiredText(line.label, "Deduction label"),
    amountCents: negate(lineAmount(line, "Deduction")),
  }));
  const otherDeductionsCents = sum(otherDeductions.map((row) => row.amountCents));
  const incomeTaxCents = deductions.federal + deductions.provincial;
  const netCents =
    cashCents - deductions.cpp - deductions.cpp2 - deductions.ei - incomeTaxCents - otherDeductionsCents;
  for (const [label, expected] of [
    ["printed pay total", parseWaveMoney(stub.payTotal)],
    ["printed net income", parseWaveMoney(section(stub, "Net income")?.amount)],
    ["stub net amount", amounts.netCents ?? null],
  ] as const)
    if (expected != null && expected !== netCents)
      throw new Error(
        `Wave net pay works out to ${netCents} cents but the ${label} is ${expected} cents.`,
      );

  const employer = context.employerContributions;
  const cppEmployerCents = employer?.cppCents ?? 0;
  const cpp2EmployerCents = employer?.cpp2Cents ?? 0;
  const eiEmployerCents = employer?.eiCents ?? 0;
  if (!employer) warnings.push(WAVE_EMPLOYER_CONTRIBUTIONS_WARNING);

  const employerAddress = optionalText(stub.employer?.address);
  const employeeAddress = optionalText(stub.employee?.address);
  const province =
    optionalText(context.provinceOfEmployment)?.toUpperCase() ??
    provinceFromAddress(employerAddress) ??
    provinceFromAddress(employeeAddress);
  if (!province)
    throw new Error(
      "The province of employment isn't printed on this Wave pay stub; supply it with the import.",
    );

  const year = Number(String(payload.payDate).slice(0, 4));
  const reportedYearToDate: PayrollStatementReportedYearToDate = { year };
  const ytdOf = (name: string) => parseWaveMoney(section(stub, name)?.ytd);
  const ytdFields: Array<[keyof Omit<PayrollStatementReportedYearToDate, "year">, number | null | undefined]> = [
    ["grossCents", ytdOf("Gross income")],
    ["nonTaxableCashCents", ytdOf("Non-taxable items")],
    ["nonCashTaxableCents", ytdOf("Taxable non-cash benefits")],
    ["cppEmployeeCents", deductionYtd.cpp],
    ["cpp2EmployeeCents", deductionYtd.cpp2],
    ["eiEmployeeCents", deductionYtd.ei],
    ["federalTaxCents", deductionYtd.federal],
    ["provincialTaxCents", deductionYtd.provincial],
    [
      "incomeTaxCents",
      deductionYtd.federal != null && deductionYtd.provincial != null
        ? deductionYtd.federal + deductionYtd.provincial
        : undefined,
    ],
    ["netCents", ytdOf("Net income")],
  ];
  for (const [field, value] of ytdFields) if (value != null) reportedYearToDate[field] = value;

  const vacationHours = stub.availableVacationHours;
  const sickHours = stub.availableSickHours;
  const leaveBalances = {
    ...(typeof vacationHours === "number" && Number.isFinite(vacationHours) ? { vacationHours } : {}),
    ...(typeof sickHours === "number" && Number.isFinite(sickHours) ? { sickHours } : {}),
  };
  const paidBy = optionalText(stub.paidBy);

  return validatePayrollStatement({
    schemaVersion: 1,
    calculationId: key,
    calculationVersion: 1,
    statementNumber: `${payload.payDate}-${statementNumber}`,
    status: "finalized",
    employer: {
      name: optionalText(stub.employer?.name) ?? requiredText(context.employerName, "Employer name"),
      ...(employerAddress ? { address: employerAddress } : {}),
    },
    employee: {
      employeeId: `wave:${requiredText(payload.waveEmployeeId, "Wave employee ID")}`,
      name: optionalText(stub.employee?.name) ?? requiredText(context.employeeName, "Employee name"),
      provinceOfEmployment: province,
      ...(employeeAddress ? { address: employeeAddress } : {}),
    },
    currency: (optionalText(context.currency) ?? "CAD").toUpperCase(),
    periodStart: payload.periodStart,
    periodEnd: payload.periodEnd,
    payDate: payload.payDate,
    runType: "regular",
    earnings,
    totals: {
      grossCents: taxableCents,
      taxableCents,
      cashCents,
      nonCashTaxableCents,
      nonTaxableCashCents,
      cppEmployeeCents: deductions.cpp,
      cpp2EmployeeCents: deductions.cpp2,
      eiEmployeeCents: deductions.ei,
      federalTaxCents: deductions.federal,
      provincialTaxCents: deductions.provincial,
      incomeTaxCents,
      otherDeductionsCents,
      netCents,
      cppEmployerCents,
      cpp2EmployerCents,
      eiEmployerCents,
      employerCostCents: cashCents + cppEmployerCents + cpp2EmployerCents + eiEmployerCents,
    },
    otherDeductions,
    employerCosts: [],
    rules: {
      edition: "Wave pay stub",
      method: "Provider import",
      sources: [],
      explanations: [],
    },
    warnings,
    source: { kind: "provider_import", provider: WAVE_PROVIDER, reference: key },
    ...(paidBy ? { paidBy } : {}),
    ...(regularHours == null ? {} : { hoursWorked: regularHours }),
    ...(Object.keys(leaveBalances).length ? { leaveBalances } : {}),
    ...(Object.keys(reportedYearToDate).length > 1 ? { reportedYearToDate } : {}),
  });
}
