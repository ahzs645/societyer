/** Additional tools available only on the explicit Full OAuth connection.
 * Keep responses to a small set of fields. Never spread raw register rows.
 */
import { z } from "zod";
import { defineAgentTool, READ_ANNOTATIONS } from "../types";
import { asRows, dateOnly, idOf, limitInput, matchesQuery, page, UNTRUSTED_NOTICE, untrustedLabel, untrustedTextSchema, untrustedTitle } from "../output";

const read = { kind: "read", annotations: READ_ANNOTATIONS, surfaces: ["remote"] } as const;
const write = {
  kind: "write", surfaces: ["remote"],
  writeMode: { remote: "draft", device: "approve", browser: "approve" },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, untrustedContentHint: true },
  output: z.object({ id: z.string() }),
} as const;
const text = z.string().trim().min(1).max(160);
const recordId = z.string().trim().min(1).max(100);
const filter = z.strictObject({
  query: z.string().trim().max(160).optional(),
  dueThrough: z.iso.date().optional().describe("Only dated items due on or before this day."),
  limit: limitInput(10, 30),
});
const fields = {
  id: z.string(), title: untrustedTextSchema, dueDate: z.string().optional(),
  status: untrustedTextSchema.optional(), grantId: z.string().optional(), organization: untrustedTextSchema.optional(),
};
const output = z.object({ notice: z.string(), items: z.array(z.object(fields)), total: z.number(), truncated: z.boolean() });
function summarize(items: z.infer<typeof output>["items"], { query, dueThrough, limit }: z.output<typeof filter>) {
  const rows = items
    .filter(row => !dueThrough || (row.dueDate && row.dueDate <= dueThrough))
    .filter(row => matchesQuery(query, [row.title.untrusted, row.organization?.untrusted, row.status?.untrusted]))
    .sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));
  return { notice: UNTRUSTED_NOTICE, ...page(rows, limit) };
}

export const operationsTools = [
  defineAgentTool({
    ...read, name: "list_grants", title: "List grants",
    description: "Read active grant register entries, their funders, status and application due dates. Use the returned IDs to schedule reporting.",
    calls: [{ name: "grants:list", kind: "query" }], requires: ["grants:read"], input: filter, output,
    async handler(input, adapter) {
      const rows = asRows(await adapter.query("grants:list", { societyId: adapter.context.workspace.id }));
      return summarize(rows.filter(row => !row.archivedAtISO).map(row => ({
        id: idOf(row), title: untrustedTitle(row.title, "Grant"), organization: untrustedLabel(row.funder),
        status: untrustedLabel(row.status), dueDate: dateOnly(row.applicationDueDate) || undefined,
      })), input);
    },
  }),
  defineAgentTool({
    ...read, name: "list_grant_reports", title: "List grant reports",
    description: "Check grant report titles, due dates and submission status. Filter by grantId or include submitted reports when requested.",
    calls: [{ name: "grants:reports", kind: "query" }], requires: ["grants:read"],
    input: filter.extend({ grantId: recordId.optional(), includeSubmitted: z.boolean().default(false) }), output,
    async handler(input, adapter) {
      const rows = asRows(await adapter.query("grants:reports", { societyId: adapter.context.workspace.id }));
      return summarize(rows.filter(row => (!input.grantId || row.grantId === input.grantId)
        && (input.includeSubmitted || (!row.submittedAtISO && row.status !== "Submitted"))).map(row => ({
        id: idOf(row), title: untrustedTitle(row.title, "Grant report"), grantId: String(row.grantId),
        status: untrustedLabel(row.status), dueDate: dateOnly(row.dueAtISO) || undefined,
      })), input);
    },
  }),
  defineAgentTool({
    ...read, name: "list_insurance_policies", title: "List insurance renewals",
    description: "Find insurance coverage types, insurers and renewal dates. Policy numbers, premiums and attachments are omitted.",
    calls: [{ name: "insurance:list", kind: "query" }], requires: ["financials:read"], input: filter, output,
    async handler(input, adapter) {
      const rows = asRows(await adapter.query("insurance:list", { societyId: adapter.context.workspace.id }));
      return summarize(rows.map(row => ({
        id: idOf(row), title: untrustedTitle(row.kind, "Insurance"), organization: untrustedLabel(row.insurer),
        dueDate: dateOnly(row.renewalDate ?? row.endDate) || undefined,
      })), input);
    },
  }),
  defineAgentTool({
    ...write, name: "create_deadline", title: "Propose a deadline",
    description: "Propose one open compliance deadline as a draft for approval in Societyer. Confirm the due date with the user.",
    calls: [{ name: "deadlines:create", kind: "mutation" }], requires: ["deadlines:write"],
    input: z.strictObject({ title: text, dueDate: z.iso.date(), category: text, description: z.string().trim().max(1500).optional() }),
    draftTitle: ({ title }) => "Add deadline · " + title,
    async handler(input, adapter) {
      const id = await adapter.mutation("deadlines:create", { ...input, societyId: adapter.context.workspace.id, status: "open" });
      return { id: String(id) };
    },
  }),
  defineAgentTool({
    ...write, name: "create_document", title: "Propose a text document",
    description: "Propose a new workspace text document as a draft for approval in Societyer. It will be marked for review. No file upload or publication.",
    calls: [{ name: "documents:create", kind: "mutation" }], requires: ["documents:write"],
    input: z.strictObject({ title: text, content: z.string().trim().min(1).max(8000) }),
    draftTitle: ({ title }) => "Add document · " + title,
    async handler(input, adapter) {
      const id = await adapter.mutation("documents:create", {
        ...input, societyId: adapter.context.workspace.id, category: "Other", tags: ["ai-draft"], reviewStatus: "needs_review",
      });
      return { id: String(id) };
    },
  }),
  defineAgentTool({
    ...write, name: "create_grant_report", title: "Propose a grant report deadline",
    description: "Propose a new upcoming report for an existing grant as a draft for approval in Societyer. Never submits a report to a funder.",
    calls: [{ name: "grants:upsertReport", kind: "mutation" }], requires: ["grants:write"],
    input: z.strictObject({ grantId: recordId, title: text, dueDate: z.iso.date() }),
    draftTitle: ({ title }) => "Schedule grant report · " + title,
    async handler({ grantId, title, dueDate }, adapter) {
      const id = await adapter.mutation("grants:upsertReport", {
        societyId: adapter.context.workspace.id, grantId, title, dueAtISO: dueDate, status: "Upcoming",
      });
      return { id: String(id) };
    },
  }),
  defineAgentTool({
    ...write, name: "create_insurance_renewal", title: "Propose an insurance renewal record",
    description: "Propose a new term on a selected insurance record as a draft for approval in Societyer. Use a confirmed policy number. No insurance is purchased or bound.",
    calls: [{ name: "insurance:createRenewal", kind: "mutation" }], requires: ["financials:write"],
    input: z.strictObject({ policyId: recordId, policyNumber: text, startDate: z.iso.date(), endDate: z.iso.date() })
      .refine(value => value.endDate > value.startDate, "End date must follow start date."),
    draftTitle: ({ startDate }) => "Record insurance renewal · " + startDate,
    async handler({ policyId, ...args }, adapter) {
      const id = await adapter.mutation("insurance:createRenewal", { id: policyId, ...args });
      return { id: String(id) };
    },
  }),
];
