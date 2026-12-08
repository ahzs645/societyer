/** Grants publication v1. Pure, shared byte-for-byte with zoer-plugin-grants. */
export const GRANT_PROTOCOL = 1 as const;
export const GRANT_LIMITS = Object.freeze({ recordsPerBatch: 50, batches: 10, records: 500, recordBytes: 4_000, publicationBytes: 2_000_000, requestBytes: 256 * 1024, sources: 64 });
export const FUNDING_TYPES = ["grant", "repayable_contribution", "loan", "tax_credit", "scholarship", "subsidy", "support", "unknown"] as const;
export const OPPORTUNITY_STATUSES = ["open", "closed", "upcoming", "rolling", "unknown"] as const;
export type GrantEvidence = { url: string; kind: "page" | "document"; title?: string; quote?: string; sha256?: string };
export type GrantOpportunity = {
  sourceId: string; programId: string; intakeId: string; title: string; opportunityUrl: string;
  fundingType: typeof FUNDING_TYPES[number]; opportunityStatus: typeof OPPORTUNITY_STATUSES[number]; observedAtISO: string;
  funder?: string; program?: string; applicationDueDate?: string; registrationDueDate?: string;
  applicationDeadlineText?: string; registrationDeadlineText?: string; amountText?: string;
  amountMinCents?: number; amountMaxCents?: number; currency?: string; eligibilityText?: string; description?: string;
  evidence: GrantEvidence[];
};
export type GrantSourceReceipt = {
  sourceId: string; runId: string; status: "complete" | "partial" | "failed" | "unsupported";
  observedAtISO: string; recordsFound: number; detailsProcessed: number; documentsProcessed: number; warnings: string[];
};
export type GrantBegin = { protocol: 1; publicationId: string; sources: GrantSourceReceipt[]; expectedPreviousPublicationId?: string | null };
export type GrantBatch = { publicationId: string; batchIndex: number; records: GrantOpportunity[]; sha256: string };
export type GrantCommit = { publicationId: string; batchCount: number; recordCount: number; sha256: string };
export const HEX_SHA256 = /^[a-f0-9]{64}$/;
export const SOURCE_ID = /^[a-z][a-z0-9-]{0,63}$/;

export function stableStringify(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).filter(key => (value as Record<string, unknown>)[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(",")}}`;
  throw new Error("Publication values must be JSON data.");
}
export async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
export function jsonBytes(value: unknown) { return new TextEncoder().encode(stableStringify(value)).byteLength; }
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
  return value as Record<string, unknown>;
}
export function onlyKeys(value: Record<string, unknown>, keys: readonly string[]) {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error("Unexpected publication fields.");
}
function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error(`Invalid ${field}.`);
  return value;
}
export function publicationId(value: unknown): string {
  const id = text(value, "publication ID", 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) throw new Error("Invalid publication ID.");
  return id;
}
export function sourceId(value: unknown): string {
  const id = text(value, "source ID", 64);
  if (!SOURCE_ID.test(id)) throw new Error("Invalid source ID.");
  return id;
}
export function boundedInteger(value: unknown, name: string, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) throw new Error(`Invalid ${name}.`);
  return value;
}
export function publicHttpsUrl(value: unknown): string {
  const raw = text(value, "source URL", 1200); let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Invalid source URL."); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || !url.hostname.includes(".") || url.hostname.endsWith(".localhost") || /^[\d.]+$/.test(url.hostname) || url.hostname.startsWith("[") || /[\\\r\n]/.test(raw)) throw new Error("Use a public HTTPS source URL.");
  return raw;
}
function isCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
/** Date.parse normalizes impossible days and 24:00; source facts must not. */
function isCalendarTimestamp(value: string): boolean {
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  return Boolean(parts && isCalendarDate(parts[1]) && Number(parts[2]) < 24 && Number(parts[3]) < 60
    && (parts[4] === undefined || Number(parts[4]) < 60)
    && (parts[6] === undefined || Number(parts[6]) < 24 && Number(parts[7]) < 60)
    && Number.isFinite(Date.parse(value)));
}
function instant(value: unknown): string {
  const raw = text(value, "observation timestamp", 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw) || !isCalendarTimestamp(raw)) throw new Error("Use a UTC observation timestamp.");
  return raw;
}
function deadline(value: unknown): string {
  const raw = text(value, "deadline", 40);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    if (!isCalendarDate(raw)) throw new Error("Invalid calendar deadline.");
  } else if (!isCalendarTimestamp(raw)) throw new Error("Keep uncertain deadline wording in the text field.");
  return raw;
}
export function opportunityKey(value: Pick<GrantOpportunity, "sourceId" | "programId" | "intakeId">): string {
  return [value.sourceId, value.programId, value.intakeId].map(encodeURIComponent).join(":");
}
export function parseOpportunity(value: unknown): GrantOpportunity {
  const row = object(value);
  onlyKeys(row, ["sourceId", "programId", "intakeId", "title", "opportunityUrl", "fundingType", "opportunityStatus", "observedAtISO", "funder", "program", "applicationDueDate", "registrationDueDate", "applicationDeadlineText", "registrationDeadlineText", "amountText", "amountMinCents", "amountMaxCents", "currency", "eligibilityText", "description", "evidence"]);
  const result: GrantOpportunity = { sourceId: sourceId(row.sourceId), programId: text(row.programId, "program ID", 240), intakeId: text(row.intakeId, "intake ID", 120), title: text(row.title, "opportunity title", 400), opportunityUrl: publicHttpsUrl(row.opportunityUrl), fundingType: row.fundingType as GrantOpportunity["fundingType"], opportunityStatus: row.opportunityStatus as GrantOpportunity["opportunityStatus"], observedAtISO: instant(row.observedAtISO), evidence: [] };
  if (!(FUNDING_TYPES as readonly unknown[]).includes(row.fundingType) || !(OPPORTUNITY_STATUSES as readonly unknown[]).includes(row.opportunityStatus)) throw new Error("Invalid funding type or opportunity status.");
  for (const [key, max] of [["funder", 240], ["program", 300], ["applicationDeadlineText", 300], ["registrationDeadlineText", 300], ["amountText", 400], ["eligibilityText", 1400], ["description", 1400]] as const) if (row[key] !== undefined) result[key] = text(row[key], key, max);
  for (const key of ["applicationDueDate", "registrationDueDate"] as const) if (row[key] !== undefined) result[key] = deadline(row[key]);
  for (const key of ["amountMinCents", "amountMaxCents"] as const) if (row[key] !== undefined) result[key] = boundedInteger(row[key], key, 1_000_000_000_000_000);
  if (result.amountMinCents !== undefined && result.amountMaxCents !== undefined && result.amountMinCents > result.amountMaxCents) throw new Error("Minimum funding exceeds maximum.");
  if (row.currency !== undefined) { result.currency = text(row.currency, "currency", 3); if (!/^[A-Z]{3}$/.test(result.currency)) throw new Error("Use a three-letter currency code."); }
  if (!Array.isArray(row.evidence) || row.evidence.length < 1 || row.evidence.length > 8) throw new Error("Include one to eight source references.");
  result.evidence = row.evidence.map(value => {
    const evidence = object(value); onlyKeys(evidence, ["url", "kind", "title", "quote", "sha256"]);
    if (evidence.kind !== "page" && evidence.kind !== "document") throw new Error("Invalid evidence kind.");
    const item: GrantEvidence = { url: publicHttpsUrl(evidence.url), kind: evidence.kind };
    if (evidence.title !== undefined) item.title = text(evidence.title, "evidence title", 160);
    if (evidence.quote !== undefined) item.quote = text(evidence.quote, "evidence quote", 512);
    if (evidence.sha256 !== undefined) { if (typeof evidence.sha256 !== "string" || !HEX_SHA256.test(evidence.sha256)) throw new Error("Invalid evidence hash."); item.sha256 = evidence.sha256; }
    return item;
  });
  if (jsonBytes(result) > GRANT_LIMITS.recordBytes) throw new Error("Opportunity exceeds the compact publication limit; keep full source text in the collector archive.");
  return result;
}
export function parseSourceReceipt(value: unknown): GrantSourceReceipt {
  const row = object(value); onlyKeys(row, ["sourceId", "runId", "status", "observedAtISO", "recordsFound", "detailsProcessed", "documentsProcessed", "warnings"]);
  if (!["complete", "partial", "failed", "unsupported"].includes(String(row.status))) throw new Error("Invalid source coverage status.");
  if (!Array.isArray(row.warnings) || row.warnings.length > 20) throw new Error("Invalid source warnings.");
  return { sourceId: sourceId(row.sourceId), runId: publicationId(row.runId), status: row.status as GrantSourceReceipt["status"], observedAtISO: instant(row.observedAtISO), recordsFound: boundedInteger(row.recordsFound, "source count", 1_000_000), detailsProcessed: boundedInteger(row.detailsProcessed, "detail count", 1_000_000), documentsProcessed: boundedInteger(row.documentsProcessed, "document count", 1_000_000), warnings: row.warnings.map(warning => text(warning, "source warning", 300)) };
}
/** Poll times and capture hashes are provenance, not changes to extracted facts. */
export async function opportunityRevision(row: GrantOpportunity): Promise<string> {
  const { observedAtISO: _observed, evidence, ...facts } = row;
  return sha256(stableStringify({ ...facts, evidence: evidence.map(({ sha256: _captureHash, ...reference }) => reference) }));
}
