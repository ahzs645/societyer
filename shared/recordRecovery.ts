/** Only these record families participate. No client-supplied table names. */
export const recoveryTypes = {
  meetingRecordings: ["Meeting recording", "meetings:write"],
  motions: ["Draft motion", "motions:write"],
  writtenResolutions: ["Unsigned resolution", "motions:write"],
  employees: ["Employee", "employees:write"],
  volunteers: ["Volunteer", "volunteers:write"],
  volunteerScreenings: ["Screening request", "volunteers:write"],
  filings: ["Filing", "filings:write"],
  policies: ["Draft policy", "documents:write"],
  workflows: ["Workflow", "tasks:write"],
  agreements: ["Draft agreement", "agreements:write"],
  inventoryItems: ["Inventory item", "financials:write"],
  meetings: ["Meeting", "meetings:write"],
  tasks: ["Task", "tasks:write"],
  notes: ["Note", "tasks:write"],
  documents: ["Document", "documents:write"],
  meetingTemplates: ["Meeting template", "meetings:write"],
  motionTemplates: ["Motion template", "motions:write"],
  deadlines: ["Deadline", "deadlines:write"],
  goals: ["Goal", "commitments:write"],
  invoices: ["Draft invoice", "financials:write"],
  spendBudgets: ["Spend budget", "financials:write"],
  grants: ["Grant", "grants:write"],
} as const;
export type RecoveryKind = keyof typeof recoveryTypes;
export const recoveryTables = new Set([
  ...Object.keys(recoveryTypes),
  "minutes",
  "agendas",
  "agendaItems",
  "meetingAttendanceRecords",
  "meetingPersonalNotes",
  "inventoryBalances",
  "inventoryLots",
  "transcripts",
  "transcriptionJobs",
  "meetingMaterials",
  "meetingSources",
  "taskAttachments",
  "documentComments",
  "documentVersions",
  "externalDocumentReferences",
  "grantReports",
  "grantEmployeeLinks",
]);
export const recoveryPeriods = [7, 30, 60, 90] as const;
export const defaultRecoveryPolicy = {
  days: 30,
  automatic: true,
  managersOnly: [] as RecoveryKind[],
  purgeAdmins: [] as string[],
  emptyAdmins: [] as string[],
};
export type RecoveryPolicy = typeof defaultRecoveryPolicy;
export const recoveryBatchLimit = 50;
// Legacy single-record operations also plan groups. Reading only active
// children here could leave a separately recycled child without its parent.
const recoveryGroupActions = new Set([
  "meetings:remove",
  "tasks:remove",
  "goals:remove",
  "volunteers:removeVolunteer",
  "agreements:remove",
  "documents:remove",
  "grants:removeGrant",
]);
export const needsRecoveryRows = (name: string) =>
  name.startsWith("recycleBin:") || recoveryGroupActions.has(name);
