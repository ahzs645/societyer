/**
 * readWorkspaceDocuments reads around Societyer's bookkeeping categories, so a
 * large import session no longer makes every document list read (and time out
 * on) its candidate rows. It must return exactly what the old "read
 * by_society, filter isInternalDocumentRecord" scan returned.
 */
import assert from "node:assert/strict";
import { isInternalDocumentRecord } from "../shared/documentCategories";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableDoc, PortableQueryCtx } from "../shared/portable/ctx";
import { readWorkspaceDocuments } from "../shared/functions/workspaceDocuments";

const S = "society_a";
const doc = (id: string, category: string, extra: Record<string, unknown> = {}): PortableDoc =>
  ({ _id: id, societyId: S, title: id, category, tags: [], createdAtISO: "2026-01-01", content: `body ${id}`, ...extra });

const documents: PortableDoc[] = [
  doc("bylaws", "Bylaws"),
  doc("agm", "AGM"),
  doc("policy", "Policy"),
  doc("lowercase", "meetings"),
  doc("records", "records_and_archive"),
  doc("between_import_kinds", "Import Notes"),
  doc("between_org_kinds", "Org History Index"),
  doc("after_all", "Zeta"),
  doc("tagged_internal", "Other", { tags: ["import-session"] }),
  doc("tagged_history", "Filing", { tags: ["org-history"] }),
  doc("spelled_internal", "import candidate"),
  ...Array.from({ length: 50 }, (_, index) => doc(`candidate_${index}`, "Import Candidate", { tags: ["import-session", "import-session-record"] })),
  doc("session", "Import Session", { tags: ["import-session"] }),
  doc("history_source", "Org History Source", { tags: ["org-history", "org-history-source"] }),
  doc("history_item", "Org History Item", { tags: ["org-history", "org-history-item"] }),
  { ...doc("other_workspace", "Bylaws"), societyId: "society_b" },
];

const db = new MemoryDb({ seed: { documents: JSON.parse(JSON.stringify(documents)) } });
const ctx = {
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: "sub", issuer: "https://issuer.test", userId: "user", societyId: S },
  capabilities: makeCapabilities({}),
} as unknown as PortableQueryCtx;

const expected = documents.filter((row) => row.societyId === S && !isInternalDocumentRecord(row)).map((row) => row._id).sort();
const rows = await readWorkspaceDocuments(ctx, S);
assert.deepEqual(rows.map((row) => row._id).sort(), expected, "same rows as scanning by_society and filtering");
assert.equal(new Set(rows.map((row) => row._id)).size, rows.length, "no row is returned twice");
assert.ok(rows.some((row) => row._id === "between_import_kinds") && rows.some((row) => row._id === "between_org_kinds"), "categories between the skipped ones are kept");
assert.ok(!rows.some((row) => row._id === "tagged_internal" || row._id === "spelled_internal"), "tags and other spellings are still filtered");

const trimmed = await readWorkspaceDocuments(ctx, S, ["content"]);
assert.ok(trimmed.every((row) => row.content === undefined), "omitted fields are projected away");

console.log(`Workspace documents: ${expected.length} of ${documents.length - 1} rows returned, matching the by_society scan and filter.`);
