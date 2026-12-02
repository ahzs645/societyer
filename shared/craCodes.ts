/**
 * CRA codes for the chart of accounts and the line maps the year-end
 * worksheets use. Sources (read December 2026, see docs/finance/year-end-close.md):
 *
 * - RC4088, General Index of Financial Information (GIFI):
 *   https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/rc4088/general-index-financial-information-gifi.html
 *   Balance sheet items are 1000–3849 (Schedule 100), income statement items
 *   7000–9970 (Schedule 125), extraordinary items and taxes 9975–9999.
 *   Appendix C (non-profit organizations): members' equity, fund balances and
 *   net assets map to shareholder equity; "general surplus" to retained
 *   earnings (3600); "excess of revenues over expenses" to 9369; government
 *   grants to 8242; NPO amounts received to 8220–8224; interfund transfers
 *   to 3745 / 9286.
 * - T4117, Income Tax Guide to the Non-Profit Organization (NPO) Information
 *   Return (T1044):
 *   https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/t4117/income-tax-guide-non-profit-organization-information-return.html
 *   Part 2 amounts received (lines 100–106), Part 3 assets and liabilities
 *   (108–118), Part 4 remuneration (120–122).
 * - T4033, Completing the Registered Charity Information Return (T3010):
 *   https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/t4033/t4033-completing-registered-charity-information-return.html
 *   Schedule 6 assets 4100–4200, liabilities 4300–4350, revenue 4500–4700,
 *   expenditures 4800–5100.
 *
 * Suggestions are a starting point for the treasurer and accountant to
 * confirm; an account's own `gifiCode` / `t3010Line` always wins.
 */

export type CraCode = { code: string; label: string; section: "assets" | "liabilities" | "equity" | "revenue" | "expenses" | "net-income" };

/** RC4088 codes this app suggests or totals. Labels are CRA's own. */
export const GIFI_CODES: readonly CraCode[] = [
  { code: "1001", label: "Cash", section: "assets" },
  { code: "1002", label: "Deposits in Canadian banks and institutions – Canadian currency", section: "assets" },
  { code: "1060", label: "Accounts receivable", section: "assets" },
  { code: "1061", label: "Allowance for doubtful accounts", section: "assets" },
  { code: "1073", label: "Amounts receivable from members of NPOs", section: "assets" },
  { code: "1120", label: "Inventories", section: "assets" },
  { code: "1180", label: "Short-term investments", section: "assets" },
  { code: "1484", label: "Prepaid expenses", section: "assets" },
  { code: "1600", label: "Land", section: "assets" },
  { code: "1680", label: "Buildings", section: "assets" },
  { code: "1681", label: "Accumulated amortization of buildings", section: "assets" },
  { code: "1740", label: "Machinery, equipment, furniture, and fixtures", section: "assets" },
  { code: "1741", label: "Accumulated amortization of machinery, equipment, furniture, and fixtures", section: "assets" },
  { code: "1774", label: "Computer equipment/software", section: "assets" },
  { code: "1775", label: "Accumulated amortization of computer equipment/software", section: "assets" },
  { code: "1900", label: "Other tangible capital assets", section: "assets" },
  { code: "1901", label: "Accumulated amortization of other tangible capital assets", section: "assets" },
  { code: "2300", label: "Long-term investments", section: "assets" },
  { code: "2620", label: "Amounts payable and accrued liabilities", section: "liabilities" },
  { code: "2630", label: "Amounts payable to members of NPOs", section: "liabilities" },
  { code: "2770", label: "Deferred income", section: "liabilities" },
  { code: "2780", label: "Due to shareholder(s)/director(s)", section: "liabilities" },
  { code: "2860", label: "Due to related parties", section: "liabilities" },
  { code: "3540", label: "Contributed and other surplus", section: "equity" },
  { code: "3600", label: "Retained earnings/deficit", section: "equity" },
  { code: "8000", label: "Trade sales of goods and services", section: "revenue" },
  { code: "8090", label: "Investment revenue", section: "revenue" },
  { code: "8095", label: "Dividend income", section: "revenue" },
  { code: "8140", label: "Rental revenue", section: "revenue" },
  { code: "8210", label: "Realized gains/losses on disposal of assets", section: "revenue" },
  { code: "8221", label: "Membership fees", section: "revenue" },
  { code: "8222", label: "Assessments", section: "revenue" },
  { code: "8223", label: "Gifts", section: "revenue" },
  { code: "8224", label: "Gross sales and revenues from organizational activities", section: "revenue" },
  { code: "8230", label: "Other revenue", section: "revenue" },
  { code: "8237", label: "Royalty income other than resource", section: "revenue" },
  { code: "8242", label: "Subsidies and grants", section: "revenue" },
  { code: "8520", label: "Advertising and promotion", section: "expenses" },
  { code: "8522", label: "Donations", section: "expenses" },
  { code: "8590", label: "Bad debt expense", section: "expenses" },
  { code: "8620", label: "Employee benefits", section: "expenses" },
  { code: "8670", label: "Amortization of tangible assets", section: "expenses" },
  { code: "8690", label: "Insurance", section: "expenses" },
  { code: "8710", label: "Interest and bank charges", section: "expenses" },
  { code: "8760", label: "Business taxes, licences, and memberships", section: "expenses" },
  { code: "8810", label: "Office expenses", section: "expenses" },
  { code: "8860", label: "Professional fees", section: "expenses" },
  { code: "8910", label: "Rental", section: "expenses" },
  { code: "8960", label: "Repairs and maintenance", section: "expenses" },
  { code: "9060", label: "Salaries and wages", section: "expenses" },
  { code: "9130", label: "Supplies", section: "expenses" },
  { code: "9150", label: "Computer-related expenses", section: "expenses" },
  { code: "9180", label: "Property taxes", section: "expenses" },
  { code: "9200", label: "Travel expenses", section: "expenses" },
  { code: "9220", label: "Utilities", section: "expenses" },
  { code: "9225", label: "Telephone and telecommunications", section: "expenses" },
  { code: "9270", label: "Other expenses", section: "expenses" },
];

/** RC4088 total lines on Schedules 100 and 125, computed from the coded lines. */
export const GIFI_TOTALS = {
  totalAssets: { code: "2599", label: "Total assets" },
  totalLiabilities: { code: "3499", label: "Total liabilities" },
  totalEquity: { code: "3620", label: "Total shareholder equity" },
  totalLiabilitiesAndEquity: { code: "3640", label: "Total liabilities and shareholder equity" },
  totalRevenue: { code: "8299", label: "Total revenue" },
  totalExpenses: { code: "9368", label: "Total expenses" },
  netIncome: { code: "9369", label: "Net non-farming income" },
  netIncomeAfterTax: { code: "9999", label: "Net income/loss after taxes and extraordinary items" },
} as const;

/** T4033 Schedule 6 lines the worksheet fills. */
export const T3010_LINES: readonly CraCode[] = [
  { code: "4100", label: "Cash and short-term investments", section: "assets" },
  { code: "4110", label: "Amounts owed by founders, directors, employees, members or non-arm's-length persons", section: "assets" },
  { code: "4120", label: "Amounts receivable from others", section: "assets" },
  { code: "4140", label: "Long-term investments", section: "assets" },
  { code: "4150", label: "Inventories", section: "assets" },
  { code: "4155", label: "Land and buildings in Canada", section: "assets" },
  { code: "4160", label: "Other capital assets in Canada", section: "assets" },
  { code: "4166", label: "Accumulated amortization", section: "assets" },
  { code: "4170", label: "Other assets", section: "assets" },
  { code: "4300", label: "Accounts payable and accrued liabilities", section: "liabilities" },
  { code: "4310", label: "Deferred revenue", section: "liabilities" },
  { code: "4320", label: "Amounts owing to non-arm's-length persons", section: "liabilities" },
  { code: "4330", label: "Other liabilities", section: "liabilities" },
  { code: "4500", label: "Receipted gifts", section: "revenue" },
  { code: "4510", label: "Gifts from other registered charities", section: "revenue" },
  { code: "4530", label: "Non-receipted gifts", section: "revenue" },
  { code: "4540", label: "Federal government revenue", section: "revenue" },
  { code: "4550", label: "Provincial or territorial government revenue", section: "revenue" },
  { code: "4560", label: "Municipal or regional government revenue", section: "revenue" },
  { code: "4575", label: "Non-receipted revenue from outside Canada", section: "revenue" },
  { code: "4580", label: "Interest and other investment income", section: "revenue" },
  { code: "4600", label: "Net gain or loss on disposition of assets", section: "revenue" },
  { code: "4610", label: "Gross rental income", section: "revenue" },
  { code: "4620", label: "Memberships, dues and association fees", section: "revenue" },
  { code: "4630", label: "Gross fundraising revenue", section: "revenue" },
  { code: "4640", label: "Sales of goods and services", section: "revenue" },
  { code: "4650", label: "Other revenue", section: "revenue" },
  { code: "4800", label: "Advertising and promotion", section: "expenses" },
  { code: "4810", label: "Travel and vehicle", section: "expenses" },
  { code: "4820", label: "Interest and bank charges", section: "expenses" },
  { code: "4830", label: "Licences, memberships and dues", section: "expenses" },
  { code: "4840", label: "Office supplies and expenses", section: "expenses" },
  { code: "4850", label: "Occupancy costs", section: "expenses" },
  { code: "4860", label: "Professional and consulting fees", section: "expenses" },
  { code: "4870", label: "Education and training of staff and volunteers", section: "expenses" },
  { code: "4880", label: "Compensation to employees", section: "expenses" },
  { code: "4891", label: "Purchased supplies and assets", section: "expenses" },
  { code: "4900", label: "Amortization", section: "expenses" },
  { code: "4920", label: "Other expenditures", section: "expenses" },
  { code: "5045", label: "Grants to non-qualified donees", section: "expenses" },
  { code: "5050", label: "Gifts to qualified donees", section: "expenses" },
];

export const T3010_TOTALS = {
  totalAssets: { code: "4200", label: "Total assets" },
  totalLiabilities: { code: "4350", label: "Total liabilities" },
  totalRevenue: { code: "4700", label: "Total revenue" },
  totalExpendituresBeforeGifts: { code: "4950", label: "Total expenditures (before gifts to qualified donees)" },
  totalExpenditures: { code: "5100", label: "Total expenditures" },
} as const;

/** T4117 lines on the T1044. Lines 121 and 122 need member detail the ledger doesn't hold. */
export const T1044_LINES: readonly CraCode[] = [
  { code: "100", label: "Membership dues, fees, and assessments", section: "revenue" },
  { code: "101", label: "Federal, provincial, and municipal grants and payments", section: "revenue" },
  { code: "102", label: "Interest, taxable dividends, rentals, and royalties", section: "revenue" },
  { code: "103", label: "Proceeds of disposition of capital property", section: "revenue" },
  { code: "104", label: "Gross sales and revenues from organizational activities", section: "revenue" },
  { code: "105", label: "Gifts", section: "revenue" },
  { code: "106", label: "Other receipts", section: "revenue" },
  { code: "108", label: "Cash and short-term investments", section: "assets" },
  { code: "109", label: "Amounts receivable from members", section: "assets" },
  { code: "110", label: "Amounts receivable from all others", section: "assets" },
  { code: "111", label: "Prepaid expenses", section: "assets" },
  { code: "112", label: "Inventory", section: "assets" },
  { code: "113", label: "Long-term investments", section: "assets" },
  { code: "114", label: "Fixed assets (book value)", section: "assets" },
  { code: "115", label: "Other assets", section: "assets" },
  { code: "117", label: "Amounts owing to members", section: "liabilities" },
  { code: "118", label: "Amounts owing to all others", section: "liabilities" },
  { code: "120", label: "Total remuneration and benefits paid to all employees and officers", section: "expenses" },
];

const GIFI_BY_CODE = new Map(GIFI_CODES.map((item) => [item.code, item]));
const T3010_BY_CODE = new Map(T3010_LINES.map((item) => [item.code, item]));

export function gifiLabel(code: string | null | undefined): string | null {
  return code ? GIFI_BY_CODE.get(code)?.label ?? null : null;
}

export function t3010Label(code: string | null | undefined): string | null {
  return code ? T3010_BY_CODE.get(code)?.label ?? null : null;
}

/** A GIFI code is four digits inside RC4088's ranges (1000–3849, 7000–9999). */
export function isValidGifiCode(code: string): boolean {
  if (!/^\d{4}$/.test(code)) return false;
  const n = Number(code);
  return (n >= 1000 && n <= 3849) || (n >= 7000 && n <= 9999);
}

export function isValidT3010Line(code: string): boolean {
  return T3010_BY_CODE.has(code);
}

export type CodedAccount = { accountType: string; subtype?: string | null; name: string; gifiCode?: string | null; t3010Line?: string | null };

const has = (name: string, pattern: RegExp) => pattern.test(name.toLowerCase());

/** A suggested GIFI code from the account's type, subtype and name; null when there is no safe guess. */
export function suggestGifiCode(account: CodedAccount): string | null {
  const subtype = String(account.subtype ?? "").toLowerCase();
  const name = account.name;
  switch (account.accountType) {
    case "Bank":
      return "1001";
    case "Credit":
      return "2620";
    case "Asset":
      if (subtype === "cash" || has(name, /\b(cash|chequing|checking|savings)\b/)) return "1001";
      if (subtype === "receivable" || has(name, /receivable/)) return has(name, /member/) ? "1073" : "1060";
      if (subtype === "prepaid" || has(name, /prepaid/)) return "1484";
      if (has(name, /inventor/)) return "1120";
      if (has(name, /accumulated (amortization|depreciation)/)) return has(name, /building/) ? "1681" : has(name, /computer|software/) ? "1775" : has(name, /equipment|furniture|fixture/) ? "1741" : "1901";
      if (has(name, /\bland\b/)) return "1600";
      if (has(name, /building/)) return "1680";
      if (has(name, /computer|software/)) return "1774";
      if (has(name, /equipment|furniture|fixture/)) return "1740";
      if (subtype === "fixed_asset" || has(name, /capital asset/)) return "1900";
      if (has(name, /short[- ]term investment|gic/)) return "1180";
      if (has(name, /investment/)) return "2300";
      return null;
    case "Liability":
      if (subtype === "deferred_revenue" || subtype === "restricted_fund" || has(name, /deferred/)) return "2770";
      if (has(name, /due to (director|shareholder)/)) return "2780";
      if (has(name, /related part/)) return "2860";
      if (has(name, /member/)) return "2630";
      return "2620";
    case "Equity":
      return "3600";
    case "Income":
      if (subtype === "donations" || has(name, /donation|gift/)) return "8223";
      if (subtype === "grants" || has(name, /grant|subsid|gaming/)) return "8242";
      if (subtype === "dues" || has(name, /membership|dues/)) return "8221";
      if (subtype === "program_revenue" || has(name, /program fee|registration|admission/)) return "8224";
      if (has(name, /interest|investment/)) return "8090";
      if (has(name, /dividend/)) return "8095";
      if (has(name, /rent/)) return "8140";
      if (has(name, /sales|merchandise/)) return "8000";
      return "8230";
    case "Expense":
      if (subtype === "payroll" || has(name, /wage|salar|payroll/)) return "9060";
      if (has(name, /benefit|cpp|ei premium/)) return "8620";
      if (subtype === "insurance" || has(name, /insurance/)) return "8690";
      if (subtype === "professional_fees" || has(name, /professional|legal|accounting|audit|bookkeep|consult/)) return "8860";
      if (has(name, /advertis|promotion|marketing/)) return "8520";
      if (has(name, /bank (charge|fee)|interest|merchant fee/)) return "8710";
      if (has(name, /licen|membership|dues|filing fee/)) return "8760";
      if (has(name, /telephone|phone|internet|telecom/)) return "9225";
      if (has(name, /utilit|hydro|heat/)) return "9220";
      if (has(name, /\brent|lease|facilit/) || subtype === "facilities") return "8910";
      if (has(name, /repair|maintenance/)) return "8960";
      if (has(name, /travel|mileage|vehicle/)) return "9200";
      if (has(name, /amortiz|depreci/)) return "8670";
      if (has(name, /donation|gift/)) return "8522";
      if (has(name, /computer|software|subscription/)) return "9150";
      if (has(name, /office|postage|stationery/)) return "8810";
      if (subtype === "program" || has(name, /suppl/)) return "9130";
      return "9270";
    default:
      return null;
  }
}

/** The GIFI code in force: the account's own, else the suggestion. */
export function effectiveGifiCode(account: CodedAccount): string | null {
  return account.gifiCode?.trim() || suggestGifiCode(account);
}

/** A T3010 Schedule 6 line from the account's own line, else from its GIFI code and name. */
export function effectiveT3010Line(account: CodedAccount): string | null {
  if (account.t3010Line?.trim()) return account.t3010Line.trim();
  const gifi = effectiveGifiCode(account);
  const name = account.name;
  if (!gifi) return account.accountType === "Asset" ? "4170" : null;
  const n = Number(gifi);
  if (["1001", "1002", "1180"].includes(gifi)) return "4100";
  if (gifi === "1073") return "4110";
  if (gifi === "1060" || gifi === "1061") return "4120";
  if (gifi === "2300") return "4140";
  if (gifi === "1120") return "4150";
  if (gifi === "1600" || gifi === "1680") return "4155";
  if (["1681", "1741", "1775", "1901", "2009"].includes(gifi)) return "4166";
  if (n >= 1600 && n <= 2008) return "4160";
  if (n >= 1000 && n <= 2599) return "4170";
  if (gifi === "2620" || gifi === "2630") return "4300";
  if (gifi === "2770") return "4310";
  if (["2780", "2781", "2860"].includes(gifi)) return "4320";
  if (n >= 2600 && n <= 3499) return "4330";
  if (n >= 3500 && n <= 3849) return null;
  // Gift and grant accounts can mix sources that belong on different lines.
  // Use a confirmed account code or report the account as unmapped.
  if (gifi === "8223" || gifi === "8242") return null;
  if (n >= 8090 && n <= 8100) return "4580";
  if (gifi === "8210") return "4600";
  if (gifi === "8140") return "4610";
  if (gifi === "8221" || gifi === "8222") return "4620";
  if (has(name, /fundrais|gala|raffle|event/) && n >= 8000 && n <= 8299) return "4630";
  if (["8000", "8089", "8224"].includes(gifi)) return "4640";
  if (n >= 8000 && n <= 8299) return "4650";
  if (gifi === "8520") return "4800";
  if (gifi === "9200") return "4810";
  if (gifi === "8710") return "4820";
  if (gifi === "8760") return "4830";
  if (["8810", "9150", "9225"].includes(gifi)) return "4840";
  if (["8910", "9220", "9180", "8960"].includes(gifi)) return "4850";
  if (gifi === "8860") return "4860";
  if (has(name, /training|education/)) return "4870";
  if (gifi === "9060" || gifi === "8620") return "4880";
  if (gifi === "9130") return "4891";
  if (gifi === "8670") return "4900";
  if (gifi === "8522") return null;
  if (n >= 8300 && n <= 9368) return "4920";
  return null;
}

/** The T1044 line for an account, from its GIFI code. Equity and most expenses have none. */
export function t1044LineFor(account: CodedAccount): string | null {
  const gifi = effectiveGifiCode(account);
  if (!gifi) return account.accountType === "Asset" ? "115" : null;
  const n = Number(gifi);
  if (gifi === "8221" || gifi === "8222") return "100";
  if (gifi === "8242") return "101";
  if ((n >= 8090 && n <= 8100) || gifi === "8140" || gifi === "8237") return "102";
  if (gifi === "8210") return null;
  if (["8000", "8089", "8224"].includes(gifi)) return "104";
  if (gifi === "8223") return "105";
  if (n >= 8000 && n <= 8299) return "106";
  if (["1001", "1002", "1180"].includes(gifi)) return "108";
  if (gifi === "1073") return "109";
  if (gifi === "1060" || gifi === "1061") return "110";
  if (gifi === "1484") return "111";
  if (gifi === "1120") return "112";
  if (gifi === "2300") return "113";
  if (n >= 1600 && n <= 2009) return "114";
  if (n >= 1000 && n <= 2599) return "115";
  if (gifi === "2630") return "117";
  if (n >= 2600 && n <= 3499) return "118";
  return null;
}
