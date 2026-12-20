import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { FIELD_TYPES } from "../src/platform/record-engine/types/FieldType";
import { isFieldEditable } from "../src/platform/record-engine/record-field/components/FieldInput";
import type { RecordField } from "../src/platform/record-engine/types";
import { foldedColumns } from "../src/platform/record-engine/record-table/hooks/useRecordTableColumns";
import {
  LAB_EDIT_VALUES,
  LAB_FIELDS,
  applyLabEdit,
  initialLabRecord,
} from "../src/platform/record-engine/record-table/testing/fieldLabFixture";

const ROOT = join(process.cwd(), "src");

const recordTableContextSource = readFileSync(
  join(ROOT, "platform/record-engine/record-table/contexts/RecordTableContext.ts"),
  "utf8",
);
const recordTableScopeSource = readFileSync(
  join(ROOT, "platform/record-engine/record-table/components/RecordTableScope.tsx"),
  "utf8",
);
const recordTableSidePanelSource = readFileSync(
  join(ROOT, "platform/record-engine/record-table/components/RecordTableSidePanel.tsx"),
  "utf8",
);
const meetingsSource = readFileSync(join(ROOT, "pages/Meetings.tsx"), "utf8");

const REVIEWED_RECORD_TABLE_FILES: Record<string, number> = {
  "src/features/financials/pages/WavePages.tsx": 2,
  // A code-defined read-only table (staticRecordTable) over the whole procurement list, loaded in batches.
  "src/features/procurementReview/reader/NoticeTable.tsx": 1,
  "src/pages/Agreements.tsx": 1,
  "src/pages/ApiKeysPage.tsx": 2,
  "src/pages/Attestations.tsx": 1,
  "src/pages/AuditLog.tsx": 1,
  "src/pages/Auditors.tsx": 1,
  "src/pages/Commitments.tsx": 1,
  "src/pages/Committees.tsx": 1,
  "src/pages/Communications.tsx": 3,
  "src/pages/Conflicts.tsx": 1,
  "src/pages/CourtOrders.tsx": 1,
  "src/pages/CustomFields.tsx": 1,
  "src/pages/Deadlines.tsx": 1,
  "src/pages/Directors.tsx": 1,
  "src/pages/Documents.tsx": 1,
  "src/pages/Employees.tsx": 1,
  "src/pages/Filings.tsx": 1,
  "src/pages/Financials.tsx": 1,
  "src/pages/Grants.tsx": 4,
  "src/pages/Inspections.tsx": 1,
  "src/pages/Insurance.tsx": 1,
  "src/pages/LegalOperations.tsx": 1,
  "src/pages/MeetingTemplates.tsx": 1,
  "src/pages/Meetings.tsx": 1,
  "src/pages/MemberProposals.tsx": 1,
  "src/pages/Members.tsx": 1,
  "src/pages/MinuteBook.tsx": 1,
  "src/pages/Minutes.tsx": 1,
  "src/pages/Motions.tsx": 1,
  "src/pages/OrganizationHistory.tsx": 1,
  "src/pages/Outbox.tsx": 1,
  "src/pages/PipaTraining.tsx": 1,
  "src/pages/Proxies.tsx": 1,
  "src/pages/Receipts.tsx": 1,
  "src/pages/Reconciliation.tsx": 1,
  "src/pages/RecordTableFieldLab.tsx": 1,
  "src/pages/Retention.tsx": 1,
  "src/pages/Secrets.tsx": 1,
  "src/pages/ServiceProviders.tsx": 1,
  "src/pages/Tasks.tsx": 2,
  "src/pages/Transparency.tsx": 1,
  "src/pages/Volunteers.tsx": 3,
  "src/pages/WorkflowRuns.tsx": 1,
  "src/pages/Workflows.tsx": 1,
  "src/pages/WrittenResolutions.tsx": 1,
  "src/platform/record-engine/record-table/components/ObjectRecordTable.tsx": 1,
  // Code-defined lists (staticRecordTable) render their one RecordTable here.
  "src/platform/record-engine/record-table/components/RecordListTable.tsx": 1,
};

// Metadata-driven registers rendered through the shared ObjectRecordTable
// (toolbar, saved views, filters, preview sidebar around one RecordTable).
const REVIEWED_OBJECT_RECORD_TABLE_FILES: Record<string, number> = {
  "src/features/financials/components/WaveCacheExplorer.tsx": 1,
  "src/features/financials/pages/ChartOfAccountsPage.tsx": 1,
  "src/features/financials/pages/JournalEntriesPage.tsx": 1,
  "src/features/financials/pages/WavePages.tsx": 1,
  "src/features/grants/components/GrantSourceLibrary.tsx": 1,
  "src/pages/Assets.tsx": 4,
  "src/pages/BillVendors.tsx": 1,
  "src/pages/Bills.tsx": 1,
  "src/pages/CommitteeDetail.tsx": 2,
  "src/pages/Communications.tsx": 2,
  "src/pages/CorporateCards.tsx": 2,
  "src/pages/Investments.tsx": 1,
  "src/pages/OrganizationHistory.tsx": 1,
  "src/pages/Payroll.tsx": 4,
  "src/pages/inventory/tabs.tsx": 6,
};

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

function countPattern(source: string, pattern: RegExp): number {
  return source.match(pattern)?.length ?? 0;
}

function collectOccurrences(pattern: RegExp) {
  return Object.fromEntries(
    sourceFiles(ROOT)
      .map((file) => {
        const count = countPattern(readFileSync(file, "utf8"), pattern);
        return [relative(process.cwd(), file), count] as const;
      })
      .filter(([, count]) => count > 0),
  );
}

assert.deepEqual(
  collectOccurrences(/<RecordTable\b/g),
  REVIEWED_RECORD_TABLE_FILES,
  "RecordTable inventory changed; review the new/removed instance and update the acceptance manifest",
);
assert.deepEqual(
  collectOccurrences(/<ObjectRecordTable\b/g),
  REVIEWED_OBJECT_RECORD_TABLE_FILES,
  "ObjectRecordTable inventory changed; review the new/removed register and update the acceptance manifest",
);
// The legacy DataTable was retired: every register is metadata-driven now.
assert.deepEqual(
  collectOccurrences(/<DataTable(?:<|\s)|from ["'][^"']*components\/DataTable["']/g),
  {},
  "The legacy DataTable was removed; render registers through RecordTable / ObjectRecordTable",
);

assert.match(
  recordTableContextSource,
  /options:\s*RecordTableOpenOptions/,
  "record-open callbacks receive the current view's opening mode",
);
assert.match(
  recordTableScopeSource,
  /openRecordIn === "drawer"[\s\S]*setSidePanelRecord/,
  "normal record opens are intercepted by the shared preview sidebar",
);
assert.match(
  recordTableScopeSource,
  /onOpenRecord[\s\S]*openRecordIn: "page"/,
  "the preview sidebar delegates its Open action to the full record surface",
);
assert.match(
  recordTableSidePanelSource,
  /Record sidebar tabs[\s\S]*Home[\s\S]*Timeline[\s\S]*Notes/,
  "the preview sidebar provides the Researcher-style tab structure",
);
assert.match(
  recordTableSidePanelSource,
  /resolveFieldIcon\(field\)/,
  "the preview sidebar resolves the same metadata-aware icon as the table header",
);
assert.doesNotMatch(
  recordTableSidePanelSource,
  /<FileText size=\{16\}/,
  "the preview sidebar must not replace every field icon with a generic document icon",
);
assert.match(
  recordTableSidePanelSource,
  /<RecordTableFloatingCellEditor\b[\s\S]*?onCommit=\{commitEdit\}/,
  "the preview sidebar uses the table's floating editor on desktop",
);
assert.match(
  recordTableSidePanelSource,
  /<FieldInput\b[\s\S]*?onCommit=\{commitEdit\}/,
  "the phone editor commits through the same handler",
);
assert.match(
  recordTableSidePanelSource,
  /const save = useRecordTableUpdate\(\)[\s\S]*const commitEdit =[\s\S]*await save\(\{ recordId, fieldName: field\.name, value: nextValue \}, \{ fieldLabel: field\.label, commit: onUpdate \}\)/,
  "the preview sidebar shares the table's pending and error handling and saves through the owning page",
);
assert.match(
  meetingsSource,
  /onRecordClick=\{\(recordId\) => navigate\(`\/app\/meetings\//,
  "the sidebar Open action routes Meetings to its full record page",
);

// Folding beside any side panel: the identifier and every column marked
// always-kept (panelPriority "high") stay, the rest fold; it applies whenever
// a drawer is open in the inspector, not only the generic preview.
{
  const recordField = (name: string, fieldType: (typeof FIELD_TYPES)[keyof typeof FIELD_TYPES], config: Record<string, unknown> = {}): RecordField => ({
    viewFieldId: `vf-${name}`,
    fieldMetadataId: `f-${name}`,
    position: 0,
    size: 160,
    isVisible: true,
    field: { _id: `f-${name}`, objectMetadataId: "o", name, label: name, fieldType, config, defaultValue: undefined, isSystem: false, isHidden: false, isNullable: true, isReadOnly: true, position: 0 },
  });
  const kept = { panelPriority: "high" };
  const invoiceColumns = [
    recordField("number", FIELD_TYPES.TEXT, kept),
    recordField("customer", FIELD_TYPES.TEXT, kept),
    recordField("issueDate", FIELD_TYPES.DATE),
    recordField("dueDate", FIELD_TYPES.DATE, kept),
    recordField("totalCents", FIELD_TYPES.CURRENCY),
    recordField("balanceCents", FIELD_TYPES.CURRENCY, kept),
    recordField("status", FIELD_TYPES.SELECT, kept),
  ];
  const folded = foldedColumns(invoiceColumns, "number");
  assert.deepEqual(
    invoiceColumns.filter((column) => !folded.has(column.viewFieldId)).map((column) => column.field.name),
    ["number", "customer", "dueDate", "balanceCents", "status"],
    "beside an open panel a finance list keeps its identifier, date, amount and status",
  );
  const columnsSource = readFileSync(join(ROOT, "platform/record-engine/record-table/hooks/useRecordTableColumns.ts"), "utf8");
  assert.match(columnsSource, /inspector\?\.activePanelId/, "folding applies whenever a drawer is open beside the table, not only the generic preview");
  // A page with its own record panel (openRecordId) gets row clicks straight away.
  assert.match(recordTableScopeSource, /const pageOwnsPanel = openRecordId !== undefined/, "a page's own record panel opens from the row, not the generic preview");
}

const expectedTypes = new Set(Object.values(FIELD_TYPES));
assert.equal(LAB_FIELDS.length, expectedTypes.size, "field lab has exactly one column per field type");
assert.deepEqual(
  new Set(LAB_FIELDS.map((field) => field.fieldType)),
  expectedTypes,
  "field lab covers every canonical field type",
);
for (const field of LAB_FIELDS) {
  assert.equal(isFieldEditable(field), true, `${field.fieldType} is editable in the demo lab`);
  assert.ok(field.name in LAB_EDIT_VALUES, `${field.fieldType} has an acceptance edit value`);
}

const relationLabels = new Map([
  ["member-avery", "Avery Chen"],
  ["member-morgan", "Morgan Patel"],
]);
let editedRecord = initialLabRecord();
for (const field of LAB_FIELDS) {
  const initialValue = editedRecord[field.name];
  const editValue = LAB_EDIT_VALUES[field.name];
  assert.notDeepEqual(editValue, initialValue, `${field.fieldType} acceptance edit changes the value`);
  editedRecord = applyLabEdit(editedRecord, field.name, editValue, relationLabels);
  assert.deepEqual(editedRecord[field.name], editValue, `${field.fieldType} edit is retained`);
}
assert.equal(editedRecord.relationLabel, "Morgan Patel", "relation edit refreshes its display label");

const recordTableCount = Object.values(REVIEWED_RECORD_TABLE_FILES).reduce((sum, count) => sum + count, 0);
const objectTableCount = Object.values(REVIEWED_OBJECT_RECORD_TABLE_FILES).reduce((sum, count) => sum + count, 0);
// Every table gets the whole toolbar: no mode where the page owns the
// query and the table's search, filters, sort or grouping stop applying.
const engineSources = sourceFiles(join(ROOT, "platform/record-engine")).map((file) => readFileSync(file, "utf8")).join("\n");
assert.doesNotMatch(engineSources, /serverQuery|RecordTableServerQuery|serverDriven/, "the server-query mode is gone; tables filter and sort every record in memory");
const filteredRecordsSource = readFileSync(join(ROOT, "platform/record-engine/record-table/hooks/useFilteredRecords.ts"), "utf8");
assert.match(filteredRecordsSource, /filterAndSortRecords\(\{ records: applyPendingEdits\(records, pendingEdits\)/, "every table searches, filters and sorts its records");
// Continuous scroll or pages, per view, from the desktop Options menu and the phone sheet.
const toolbarSource = readFileSync(join(ROOT, "platform/record-engine/record-table/components/RecordTableToolbar.tsx"), "utf8");
const sheetSource = readFileSync(join(ROOT, "platform/record-engine/record-table/components/RecordTableViewOptionsSheet.tsx"), "utf8");
const recordTableSource = readFileSync(join(ROOT, "platform/record-engine/record-table/components/RecordTable.tsx"), "utf8");
assert.match(toolbarSource, /<RecordTableDisplayOptions variant="menu" \/>/, "the desktop Options menu offers continuous scroll or pages");
assert.match(sheetSource, /<RecordTableDisplayOptions variant="sheet" \/>/, "the phone View options sheet offers continuous scroll or pages");
assert.match(recordTableSource, /<RecordTablePager page=\{page\} \/>/, "a table shown in pages draws its pager");
assert.match(recordTableScopeSource, /defaultDisplayMode = "continuous"/, "tables scroll continuously unless the page says otherwise");
assert.match(recordTableScopeSource, /loadingProgress\?: \{ loaded: number; total: number \} \| null/, "the scope takes batch loading progress");
// Free-text filters offer the values in the records.
const filterPopoverSource = readFileSync(join(ROOT, "platform/record-engine/record-table/components/RecordTableFilterPopover.tsx"), "utf8");
assert.match(filterPopoverSource, /useFilterValuePicker\(/, "free-text filter conditions offer the values found in the records");

console.log(
  `record table acceptance checks passed: ${recordTableCount} RecordTable instances, ${objectTableCount} ObjectRecordTable registers, no legacy DataTable, ${LAB_FIELDS.length} field types`,
);
