/**
 * Payroll records (pay stubs print the SIN) open only with payroll access:
 * `employees:write`, held by Owners and Admins. A Director can read every
 * other document as before, but no payroll document reaches them through a
 * list, catalog, queue, search, single read, version, file URL or export, and
 * restricted source evidence comes back without its raw excerpt.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableQueryCtx } from "../shared/portable/ctx";
import {
  getManyPortable,
  getPortable as getDocument,
  listPortable,
  listSummariesPortable,
  requireDocumentAccess,
  reviewQueuesPortable,
} from "../shared/functions/documents";
import { browsePortable, categoryCountsPortable, evidenceForPortable } from "../shared/functions/documentCatalog";
import { getPortable as getVersion, listForDocumentPortable as listVersions } from "../shared/functions/documentVersions";
import { getUrlPortable } from "../shared/functions/files";
import { exportAttachmentPagePortable, exportTablePagePortable } from "../shared/functions/exports";
import { overviewPortable as libraryOverview } from "../shared/functions/library";
import { searchPortable as firmSearch } from "../shared/functions/firm";
import { overviewPortable as minuteBookOverview } from "../shared/functions/minuteBook";
import { overviewPortable as evidenceRegisterOverview } from "../shared/functions/evidenceRegisters";
import { isPayrollDocument, isRestrictedSourceEvidence, PAYROLL_RECORD_PERMISSION } from "../shared/functions/payrollRecordAccess";
import { hasPermission } from "../shared/functions/permissions";
import { EMPLOYEE_PERSONAL_FIELDS, employeesList } from "../shared/functions/employees";

const SIN_JSON = JSON.stringify({ employee: { firstName: "Sam", lastName: "Payee", sin: "046454286" } });
const user = (id: string, role: string) => ({ _id: id, societyId: "society", role, status: "Active", displayName: id, authIssuer: "https://issuer.test", authSubject: `sub-${id}` });
const doc = (id: string, title: string, category: string, extra: Record<string, unknown> = {}) => ({ _id: id, societyId: "society", title, category, tags: [], createdAtISO: "2026-03-01T00:00:00.000Z", ...extra });
const evidence = (id: string, extra: Record<string, unknown>) => ({ _id: id, societyId: "society", externalSystem: "wave", sourceTitle: id, evidenceKind: "import_support", status: "Linked", summary: `${id} summary`, createdAtISO: "2026-03-01T00:00:00.000Z", ...extra });

const db = new MemoryDb({ seed: {
  societies: [{ _id: "society", name: "Payroll access test" }],
  users: [user("owner", "Owner"), user("admin", "Admin"), user("director", "Director")],
  employees: [{ _id: "sam", societyId: "society", firstName: "Sam", lastName: "Payee", birthDate: "1990-04-02", addressLine1: "1 Test St", addressLine2: "Unit 2", city: "Victoria", province: "BC", postalCode: "V8V 1A1", country: "CA", role: "Staff", startDate: "2025-01-01", employmentType: "FullTime", cppExempt: false, eiExempt: false }],
  documents: [
    doc("stub", "Pay stub March 2026 Sam Payee", "Payroll", { tags: ["payroll", "pay-stub", "wave"], storageId: "stub-blob", fileName: "stub.pdf", content: SIN_JSON }),
    doc("stub-alias", "Pay stub alias spelling", "pay stubs", { storageId: "alias-blob" }),
    doc("stub-tag", "Pay stub tagged only", "Other", { tags: ["Pay-Statement"] }),
    // A public tag and a meeting link cannot open a payroll document either.
    doc("stub-public", "Pay stub public tag", "payroll", { tags: ["public"], meetingId: "meeting" }),
    doc("board", "Board resolution", "Other", { storageId: "board-blob", fileName: "board.pdf" }),
    doc("policy", "Privacy policy", "Policy"),
  ],
  meetingMaterials: [{ _id: "material", societyId: "society", meetingId: "meeting", documentId: "stub-public", accessLevel: "board", availabilityStatus: "available", accessGrants: [{ subjectType: "user", subjectId: "director", subjectLabel: "director", access: "view" }] }],
  documentVersions: [
    { _id: "stub-v1", societyId: "society", documentId: "stub", version: 1, storageProvider: "demo", storageKey: "stub-key", fileName: "stub.pdf", isCurrent: true },
    { _id: "board-v1", societyId: "society", documentId: "board", version: 1, storageProvider: "demo", storageKey: "board-key", fileName: "board.pdf", isCurrent: true },
  ],
  storageOwnership: [
    { _id: "own-stub", societyId: "society", storageId: "stub-blob" },
    { _id: "own-board", societyId: "society", storageId: "board-blob" },
  ],
  sourceEvidence: [
    evidence("wave-employee", { sensitivity: "restricted", accessLevel: "restricted", excerpt: SIN_JSON }),
    evidence("wave-run", { sensitivity: "restricted", accessLevel: "internal", excerpt: "{\"payRun\":1}" }),
    evidence("board-restricted", { sourceDocumentId: "board", sensitivity: "standard", accessLevel: "restricted", excerpt: "board raw" }),
    evidence("board-standard", { sourceDocumentId: "board", sensitivity: "standard", accessLevel: "internal", excerpt: "board excerpt" }),
    evidence("stub-evidence", { sourceDocumentId: "stub", sensitivity: "restricted", accessLevel: "restricted", excerpt: SIN_JSON }),
  ],
} });

let signed = 0;
const ctxFor = (userId: string): PortableQueryCtx => ({
  db,
  principal: { kind: "user", runtime: "test", assurance: "verified-jwt", subject: `sub-${userId}`, issuer: "https://issuer.test", userId, societyId: "society" },
  capabilities: makeCapabilities({ storage: { createUploadUrl: async () => ({ uploadUrl: "unused", storageKey: "unused" }), delete: async () => undefined, getDownloadUrl: async ({ storageKey }: { storageKey: string }) => { signed++; return { url: `https://blob.test/${storageKey}` }; } } }),
  runQuery: async () => { throw new Error("Unexpected nested query"); },
});

const PAYROLL_IDS = ["stub", "stub-alias", "stub-tag", "stub-public"];
const ids = (rows: ReadonlyArray<Readonly<Record<string, unknown>>>) => rows.map((row) => String(row._id)).sort();
const mentionsPayroll = (value: unknown) => {
  const text = JSON.stringify(value);
  return PAYROLL_IDS.some((id) => text.includes(`"${id}"`)) || text.includes("Pay stub") || text.includes("046454286");
};
const page = { numItems: 100, cursor: null };
const excerpts = (rows: ReadonlyArray<Readonly<Record<string, unknown>>>) => Object.fromEntries(rows.map((row) => [String(row._id), row.excerpt]));

/* ------------------------------------------------------------ the rule */
assert.equal(PAYROLL_RECORD_PERMISSION, "employees:write", "payroll records reuse the employee-administration permission");
assert.deepEqual(["Owner", "Admin", "Director", "Member", "Viewer"].map((role) => hasPermission(role, PAYROLL_RECORD_PERMISSION)), [true, true, false, false, false]);
for (const id of PAYROLL_IDS) assert.equal(isPayrollDocument(await db.get(id)), true, `${id} is a payroll document`);
for (const id of ["board", "policy"]) assert.equal(isPayrollDocument(await db.get(id)), false, `${id} is not a payroll document`);
assert.equal(isRestrictedSourceEvidence({ sensitivity: "restricted", accessLevel: "internal" }), true);
assert.equal(isRestrictedSourceEvidence({ sensitivity: "standard", accessLevel: "restricted" }), true);
assert.equal(isRestrictedSourceEvidence({ sensitivity: "standard", accessLevel: "internal" }), false);

/* ------------------------------------------------- Director: no payroll */
const director = ctxFor("director");
assert.deepEqual(ids(await listPortable(director, { societyId: "society" })), ["board", "policy"], "documents:list hides payroll documents");
assert.deepEqual(ids(await listSummariesPortable(director, { societyId: "society" })), ["board", "policy"], "documents:listSummaries hides payroll documents");
assert.deepEqual(ids((await browsePortable(director, { societyId: "society" })).rows), ["board", "policy"], "the document catalog hides payroll documents");
assert.equal((await categoryCountsPortable(director, { societyId: "society" })).Payroll, undefined, "category counts do not reveal payroll documents");
assert.equal(mentionsPayroll(await reviewQueuesPortable(director, { societyId: "society" })), false, "review queues hide payroll documents");
assert.equal(mentionsPayroll(await libraryOverview(director, { societyId: "society" })), false, "the library hides payroll documents");
assert.deepEqual(await firmSearch(director, { query: "Pay stub" }), [], "search titles hide payroll documents");
for (const id of PAYROLL_IDS) {
  assert.equal(await getDocument(director, { id }), null, `documents:get withholds ${id}`);
  await assert.rejects(() => requireDocumentAccess(director, id), /not found/, `requireDocumentAccess denies ${id}`);
}
assert.deepEqual(ids(await getManyPortable(director, { ids: ["stub", "board"] })), ["board"], "documents:getMany hides payroll documents");
await assert.rejects(() => getVersion(director, { id: "stub-v1" }), /not found/, "version download denied");
await assert.rejects(() => listVersions(director, { documentId: "stub" }), /not found/, "version list denied");
await assert.rejects(() => evidenceForPortable(director, { id: "stub" }), /not found/, "evidence for a pay stub denied");
await assert.rejects(() => getUrlPortable(director, { storageId: "stub-blob" }), /not found/, "file URL denied");
assert.equal(signed, 0, "no download URL is signed for a denied pay stub");
assert.ok((await getUrlPortable(director, { storageId: "board-blob" }))?.includes("board-blob"), "non-payroll file URLs still resolve");
assert.deepEqual(ids((await exportTablePagePortable(director, { societyId: "society", table: "documents", paginationOpts: page })).page), ["board", "policy"], "document export hides payroll documents");
assert.deepEqual((await exportTablePagePortable(director, { societyId: "society", table: "documentVersions", paginationOpts: page })).page.map((row: any) => row.documentId), ["board"], "version export hides payroll documents");
assert.deepEqual((await exportAttachmentPagePortable(director, { societyId: "society", source: "documents", paginationOpts: page })).page.map((row: any) => row.documentId), ["board"], "attachment export hides payroll documents");
assert.deepEqual((await exportAttachmentPagePortable(director, { societyId: "society", source: "documentVersions", paginationOpts: page })).page.map((row: any) => row.documentId), ["board"], "version attachment export hides payroll documents");

// Restricted evidence keeps its row but never its excerpt; evidence citing a pay stub is not listed at all.
const directorExportEvidence = (await exportTablePagePortable(director, { societyId: "society", table: "sourceEvidence", paginationOpts: page })).page;
assert.deepEqual(excerpts(directorExportEvidence), { "wave-employee": undefined, "wave-run": undefined, "board-restricted": undefined, "board-standard": "board excerpt" }, "export withholds restricted excerpts");
assert.ok(!JSON.stringify(directorExportEvidence).includes("046454286"), "no SIN in the evidence export");
const directorRegister = await evidenceRegisterOverview(director, { societyId: "society" });
assert.deepEqual(excerpts(directorRegister.sourceEvidence), { "wave-employee": undefined, "wave-run": undefined, "board-restricted": undefined, "board-standard": "board excerpt" }, "evidence registers withhold restricted excerpts");
assert.ok(directorRegister.sourceEvidence.find((row: any) => row._id === "wave-employee")?.excerptWithheld, "the row says its excerpt was withheld");
const directorBinder = await minuteBookOverview(director, { societyId: "society" });
assert.ok(!JSON.stringify(directorBinder).includes("046454286") && !JSON.stringify(directorBinder).includes("board raw"), "the minute book withholds restricted excerpts");
assert.deepEqual(excerpts((await evidenceForPortable(director, { id: "board" })).evidence), { "board-restricted": undefined, "board-standard": "board excerpt" }, "document evidence withholds restricted excerpts");

/* --------------------------------------- Owner / Admin: payroll access */
for (const userId of ["owner", "admin"]) {
  const reader = ctxFor(userId);
  assert.deepEqual(ids(await listPortable(reader, { societyId: "society" })), ["board", "policy", ...PAYROLL_IDS].sort(), `${userId} lists payroll documents`);
  assert.deepEqual(ids((await browsePortable(reader, { societyId: "society" })).rows), ["board", "policy", ...PAYROLL_IDS].sort(), `${userId} sees payroll documents in the catalog`);
  assert.equal((await getDocument(reader, { id: "stub" }))?._id, "stub", `${userId} opens the pay stub`);
  assert.equal((await getVersion(reader, { id: "stub-v1" }))._id, "stub-v1", `${userId} opens the pay stub version`);
  assert.ok((await getUrlPortable(reader, { storageId: "stub-blob" }))?.includes("stub-blob"), `${userId} downloads the pay stub`);
  assert.ok((await exportTablePagePortable(reader, { societyId: "society", table: "documents", paginationOpts: page })).page.some((row: any) => row._id === "stub"), `${userId} exports the pay stub`);
  const register = await evidenceRegisterOverview(reader, { societyId: "society" });
  assert.equal(register.sourceEvidence.find((row: any) => row._id === "wave-employee")?.excerpt, SIN_JSON, `${userId} reads the restricted excerpt`);
  assert.equal(excerpts((await evidenceForPortable(reader, { id: "stub" })).evidence)["stub-evidence"], SIN_JSON, `${userId} reads restricted evidence on the pay stub`);
}

/* ------------------------- employee birth date and home address: payroll only */
const directorEmployees = (await employeesList(director, { societyId: "society" })) as Array<Record<string, unknown>>;
assert.equal(directorEmployees[0]?.firstName, "Sam", "a Director still lists employees");
const directorExport = (await exportTablePagePortable(director, { societyId: "society", table: "employees", paginationOpts: page })).page as Array<Record<string, unknown>>;
for (const field of EMPLOYEE_PERSONAL_FIELDS) {
  assert.equal(directorEmployees[0]?.[field], undefined, `a Director doesn't receive the employee's ${field}`);
  assert.equal(directorExport[0]?.[field], undefined, `a Director's export leaves out the employee's ${field}`);
}
for (const userId of ["owner", "admin"]) {
  const row = ((await employeesList(ctxFor(userId), { societyId: "society" })) as Array<Record<string, unknown>>)[0];
  assert.equal(row?.birthDate, "1990-04-02", `${userId} reads the birth date`);
  assert.equal(row?.addressLine1, "1 Test St", `${userId} reads the home address`);
  const exported = (await exportTablePagePortable(ctxFor(userId), { societyId: "society", table: "employees", paginationOpts: page })).page as Array<Record<string, unknown>>;
  assert.equal(exported[0]?.birthDate, "1990-04-02", `${userId} exports the birth date`);
}

console.log("Payroll document access checks passed: Directors cannot list, open, download or export payroll documents or read restricted evidence excerpts; Owners and Admins (employees:write) can; other documents are unchanged.");
