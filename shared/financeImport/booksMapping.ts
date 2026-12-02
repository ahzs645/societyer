/**
 * The mapping step of the books import: each account in the export goes to
 * an account in Societyer's chart, or becomes a new one. Suggestions come
 * from (in order) a mapping saved by an earlier import from the same system,
 * the same account code, the same name, then a new account of the type the
 * export (or the name) points to.
 */
import { normalizeDescription } from "./tabular";
import { CHART_SECTIONS, type ChartSection, type SourceAccount } from "./ledgerFile";

export type ChartAccountOption = { _id: string; code?: string; name: string; accountType: string; currency?: string };
export type SavedAccountMapping = { externalAccountName: string; externalAccountCode?: string; financialAccountId: string };

export type AccountMappingChoice =
  | { kind: "existing"; accountId: string; reason: "saved" | "code" | "name" | "chosen" }
  | { kind: "create"; name: string; code?: string; section: ChartSection | null };

export type AccountMappingRow = { source: SourceAccount; choice: AccountMappingChoice };

const nameKey = (value: string) => normalizeDescription(value.replace(/^[0-9][0-9.-]*\s+/, ""));

/** The chart section an existing account's type puts it in. */
export function sectionOfAccountType(accountType: string): ChartSection | undefined {
  const match = CHART_SECTIONS.find((section) => section.toLowerCase() === String(accountType).toLowerCase());
  if (match) return match;
  if (/^cash$/i.test(accountType)) return "Bank";
  return undefined;
}

export function suggestAccountMappings(sources: SourceAccount[], chart: ChartAccountOption[], saved: SavedAccountMapping[] = []): AccountMappingRow[] {
  const chartIds = new Set(chart.map((account) => account._id));
  const byCode = new Map(chart.filter((account) => account.code).map((account) => [String(account.code).toLowerCase(), account]));
  const byName = new Map<string, ChartAccountOption>();
  for (const account of chart) if (!byName.has(nameKey(account.name))) byName.set(nameKey(account.name), account);
  const savedByName = new Map(saved.filter((row) => chartIds.has(row.financialAccountId)).map((row) => [nameKey(row.externalAccountName), row]));
  const savedByCode = new Map(saved.filter((row) => row.externalAccountCode && chartIds.has(row.financialAccountId)).map((row) => [String(row.externalAccountCode).toLowerCase(), row]));
  const usedCodes = new Set(chart.map((account) => String(account.code ?? "").toLowerCase()).filter(Boolean));
  return sources.map((source) => {
    const savedMatch = savedByName.get(nameKey(source.key)) ?? savedByName.get(nameKey(source.name)) ?? (source.code ? savedByCode.get(source.code.toLowerCase()) : undefined);
    if (savedMatch) return { source, choice: { kind: "existing", accountId: savedMatch.financialAccountId, reason: "saved" } };
    const codeMatch = source.code ? byCode.get(source.code.toLowerCase()) : undefined;
    if (codeMatch && nameKey(codeMatch.name) === nameKey(source.name)) return { source, choice: { kind: "existing", accountId: codeMatch._id, reason: "code" } };
    const nameMatch = byName.get(nameKey(source.name));
    if (nameMatch) return { source, choice: { kind: "existing", accountId: nameMatch._id, reason: "name" } };
    if (codeMatch && (!source.section || sectionOfAccountType(codeMatch.accountType) === source.section)) return { source, choice: { kind: "existing", accountId: codeMatch._id, reason: "code" } };
    const code = source.code && !usedCodes.has(source.code.toLowerCase()) && /^[A-Za-z0-9.\-]{1,12}$/.test(source.code) ? source.code : undefined;
    if (code) usedCodes.add(code.toLowerCase());
    return { source, choice: { kind: "create", name: source.name.slice(0, 120), ...(code ? { code } : {}), section: source.section ?? null } };
  });
}

/** Problems that stop the import, in plain words. */
export function mappingProblems(rows: AccountMappingRow[], chart: ChartAccountOption[]): string[] {
  const problems: string[] = [];
  const ids = new Set(chart.map((account) => account._id));
  const codes = new Set(chart.map((account) => String(account.code ?? "").toLowerCase()).filter(Boolean));
  const newCodes = new Set<string>();
  for (const row of rows) {
    const choice = row.choice;
    if (choice.kind === "existing") {
      if (!ids.has(choice.accountId)) problems.push(`Choose an account for “${row.source.name}”.`);
      continue;
    }
    if (!choice.section) problems.push(`Choose the type of the new account “${choice.name || row.source.name}”.`);
    if (!choice.name.trim()) problems.push(`Name the new account for “${row.source.name}”.`);
    if (choice.code) {
      const key = choice.code.toLowerCase();
      if (!/^[A-Za-z0-9.\-]{1,12}$/.test(choice.code)) problems.push(`Use up to 12 letters, digits, dots or dashes for the code of “${choice.name}”.`);
      else if (codes.has(key) || newCodes.has(key)) problems.push(`Account code ${choice.code} is already used.`);
      newCodes.add(key);
    }
  }
  return [...new Set(problems)];
}

/** Each source account's section once mapped: the existing account's type, or the new account's. */
export function mappedSections(rows: AccountMappingRow[], chart: ChartAccountOption[]): Map<string, ChartSection | undefined> {
  const byId = new Map(chart.map((account) => [account._id, account]));
  return new Map(
    rows.map((row) => [
      row.source.key,
      row.choice.kind === "existing" ? sectionOfAccountType(byId.get(row.choice.accountId)?.accountType ?? "") : row.choice.section ?? undefined,
    ]),
  );
}
