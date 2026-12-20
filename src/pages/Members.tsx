import { recordSaveShortcut } from "@/lib/dialogForm";
import { useRegisterDraft } from "@/features/governance/useRegisterDraft";
import { useInterfaceMode } from "../hooks/useInterfaceMode";
import { MembershipEvidenceCard } from "../components/MembershipEvidenceCard";
import { MembersRepresentativesCard } from "../components/MembersRepresentativesCard";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../hooks/usePermissions";
import { useRevealOnFieldLeave } from "../hooks/useRevealOnFieldLeave";
import { useSociety } from "../hooks/useSociety";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import { useCurrentUserId } from "../hooks/useCurrentUser";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Drawer, Field, InspectorNote } from "../components/ui";
import { memberProblems } from "../../shared/registerValidation";
import { CustomFieldsPanel } from "../components/CustomFieldsPanel";
import { Select } from "../components/Select";
import { DatePicker } from "../components/DatePicker";
import { Checkbox } from "../components/Controls";
import { usePrompt } from "../components/Modal";
import { useToast } from "../components/Toast";
import { useUndoableAction } from "../hooks/useUndoableAction";
import { Plus, Users, Trash2, Pencil, GitMerge, Download, Building2, ScrollText } from "lucide-react";
import { formatDate } from "../lib/format";
import { patchInList } from "../lib/optimistic";
import { useRegisterCommand } from "../lib/commands";
import { rowsToCsv } from "../lib/csv";
import { BulkEditPanel } from "../components/BulkEditPanel";
import { MergeRecordsModal } from "../components/MergeRecordsModal";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { StructuredAddressTextFields } from "../components/StructuredAddressFields";
import { MarkdownEditor } from "../components/MarkdownEditor";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  RecordTableBulkBar,
  RecordTablePhoneCard,
  recordPersonName,
  recordText,
  useObjectRecordTableData,
  type RecordTableCardRenderer,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import { todayDateOnly } from "../../shared/dateOnly";

export function MembersPage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canManage = loaded && can("members:write");
  const navigate = useNavigate();
  const actingUserId = useCurrentUserId() ?? undefined;
  const members = useQuery(api.members.list, society ? { societyId: society._id } : "skip");
  const create = useMutation(api.members.create);
  const update = useMutation(api.members.update).withOptimisticUpdate(
    (store, args) => {
      patchInList(store, api.members.list, String(args.id), args.patch);
    },
  );
  const prompt = usePrompt();
  const toast = useToast();
  const undoable = useUndoableAction();
  const editor = useRegisterDraft<any>("member details");
  const { selected, setSelected, saving, setSaving, begin } = editor;
  const advanced = useInterfaceMode() === "advanced";
  // A new record's "Required before saving" note waits until a field has
  // been left or Save was pressed, so an empty form doesn't open in red.
  const [problemsRevealed, setProblemsRevealed] = useState(false);
  const revealProblemsOnLeave = useRevealOnFieldLeave(() => setProblemsRevealed(true));
  const [bulkRows, setBulkRows] = useState<any[] | null>(null);
  const [mergeRows, setMergeRows] = useState<any[] | null>(null);
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const [orgMemberRequest, setOrgMemberRequest] = useState(0);
  const [ruleRequest, setRuleRequest] = useState(0);
  const mergeMembers = useMutation(api.members.merge);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "member",
    viewId: currentViewId,
  });

  const confirmRemove = async (r: any) => {
    const reason = await prompt({
      title: "Archive member record",
      message: `${r.firstName} ${r.lastName} will stay in the register as inactive instead of being deleted.`,
      placeholder: "Reason (required)",
      confirmLabel: "Archive member",
      required: true,
    });
    if (!reason) return;
    const prev = {
      status: r.status,
      leftAt: r.leftAt,
      votingRights: r.votingRights,
      notes: r.notes,
    };
    await undoable({
      message: `Archived ${r.firstName} ${r.lastName}`,
      description: "The member record remains available for audit and retention.",
      errorMessage: "Couldn't archive member",
      dedupeKey: `member-archive-${r._id}`,
      run: () => update({
        id: r._id,
        patch: {
          status: "Inactive",
          leftAt: todayDateOnly(),
          votingRights: false,
          notes: [r.notes, `Archived: ${reason}`].filter(Boolean).join("\n\n"),
        },
      }),
      undo: () => update({ id: r._id, patch: prev }),
      undoneMessage: "Member restored",
    });
  };

  const exportMembersCsv = () => {
    const body = rowsToCsv([
      ["First", "Last", "Email", "Class", "Status", "Joined"],
      ...(members ?? []).map((m: any) => [
        m.firstName,
        m.lastName,
        m.email ?? "",
        m.membershipClass,
        m.status,
        m.joinedAt,
      ]),
    ]);
    const blob = new Blob([body], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `members-${todayDateOnly()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  useRegisterCommand(
    members && members.length > 0
      ? {
          id: "members-export-csv",
          label: "Export members to CSV",
          icon: Download,
          run: exportMembersCsv,
        }
      : null,
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openNew = () => {
    setProblemsRevealed(false);
    void begin({
      firstName: "", lastName: "", email: "",
      aliases: [],
      membershipClass: "Regular", status: "Active", votingRights: true,
      joinedAt: todayDateOnly(),
    });
  };

  const selectedProblems = selected ? memberProblems(selected) : [];
  const showSelectedProblems = selectedProblems.length > 0 && (Boolean(selected?._id) || problemsRevealed);
  const save = async () => {
    if (!selected || !canManage || saving) return;
    if (selectedProblems.length) {
      setProblemsRevealed(true);
      toast.error("Member not saved", selectedProblems[0]);
      return;
    }
    setSaving(true);
    try {
      if (selected._id) {
        const { _id, _creationTime, societyId, ...patch } = selected;
        patch.aliases = cleanAliases(patch.aliases);
        await update({ id: _id, patch });
      } else {
        await create({ societyId: society._id, ...selected, aliases: cleanAliases(selected.aliases) });
      }
      editor.finish();
    } catch (error) {
      toast.error("Member not saved", error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const records = (members ?? []) as any[];
  const metadataLoading = tableData.loading;
  const showMetadataWarning = !metadataLoading && !tableData.objectMetadata;

  return (
    <div className="page">
      <PageHeader
        title="Members"
        icon={<Users size={16} />}
        iconColor="blue"
        subtitle={members ? activeMemberSummary(records) : undefined}
        description={membersSubtitle(society)}
        actions={
          <>
            <MoreActionsMenu
              items={[
                { id: "export", label: "Export CSV", icon: <Download size={14} />, onSelect: exportMembersCsv },
                { id: "org-member", label: "Add organization member", icon: <Building2 size={14} />, disabled: !canManage, onSelect: () => setOrgMemberRequest((n) => n + 1) },
                { id: "rule", label: "New membership rule version", icon: <ScrollText size={14} />, disabled: !canManage, onSelect: () => setRuleRequest((n) => n + 1) },
              ]}
            />
            <button className="btn-action btn-action--primary" onClick={openNew} disabled={!canManage}>
              <Plus size={12} /> New member
            </button>
          </>
        }
      />

      <MembersRepresentativesCard societyId={society._id} createRequest={orgMemberRequest} />
      <MembershipEvidenceCard societyId={society._id} createRequest={ruleRequest} />
      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="member" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="members"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={records}
          onRecordClick={(_, record) => {
            void begin(record);
          }}
          onUpdate={canManage ? async ({ recordId, fieldName, value }) => {
            await update({
              id: recordId as Id<"members">,
              patch: { [fieldName]: value } as any,
            });
          } : undefined}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<Users size={14} />}
            label="All members"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />

          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />

          <RecordTable
            renderCell={({ field, record }) => field.name === "firstName" ? (
              <button type="button" className="record-table__identifier-button" onClick={() => { void begin(record); }}>
                {record.firstName || record.lastName || "Unnamed member"}
              </button>
            ) : field.name === "joinedAt" || field.name === "leftAt" ? (
              <span>{record[field.name] ? formatDate(record[field.name]) : ""}</span>
            ) : undefined}
            selectable={canManage}
            loading={metadataLoading || members === undefined}
            renderPhoneCard={memberPhoneCard}
          />

          <RecordTableBulkBar
            actions={canManage ? [
              {
                id: "bulk-edit",
                label: "Edit",
                icon: <Pencil size={12} />,
                keepSelection: true,
                onRun: (_ids, rows) => setBulkRows(rows),
              },
              {
                id: "bulk-merge",
                label: "Merge",
                icon: <GitMerge size={12} />,
                keepSelection: true,
                onRun: (_ids, rows) => {
                  if (rows.length < 2) {
                    toast.warn("Select at least 2 members to merge");
                    return;
                  }
                  setMergeRows(rows);
                },
              },
              {
                id: "bulk-archive",
                label: "Archive",
                icon: <Trash2 size={12} />,
                tone: "danger",
                onRun: async (_ids, rows) => {
                  for (const r of rows) await confirmRemove(r);
                },
              },
            ] : []}
          />
        </RecordTableScope>
      ) : (
        <div className="record-table__loading">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="record-table__loading-row" />
          ))}
        </div>
      )}

      <MergeRecordsModal
        open={!!mergeRows && mergeRows.length >= 2}
        onClose={() => setMergeRows(null)}
        rows={(mergeRows ?? []) as any[]}
        label="members"
        fields={[
          { id: "firstName", label: "First name" },
          { id: "lastName", label: "Last name" },
          { id: "email", label: "Email" },
          { id: "phone", label: "Phone" },
          { id: "membershipClass", label: "Class" },
          { id: "status", label: "Status" },
          { id: "joinedAt", label: "Joined" },
        ]}
        onMerge={async (keepId, dropIds, merged) => {
          await mergeMembers({
            keepId: keepId as any,
            dropIds: dropIds as any,
            patch: merged,
          });
          toast.success(`Merged ${dropIds.length + 1} members`);
          setMergeRows(null);
        }}
      />

      <BulkEditPanel
        open={!!bulkRows}
        onClose={() => setBulkRows(null)}
        selectedCount={bulkRows?.length ?? 0}
        fields={[
          { id: "status", label: "Status", type: "select", options: ["Active", "Inactive", "Suspended"] },
          { id: "membershipClass", label: "Class", type: "select", options: ["Regular", "Honorary", "Student", "Associate"] },
        ]}
        onCommit={async (fieldId, value) => {
          if (!bulkRows) return;
          for (const row of bulkRows) {
            await update({ id: row._id, patch: { [fieldId]: value } });
          }
        }}
      />

      <Drawer
        open={!!selected}
        onClose={editor.cancel}
        title={selected?._id ? (canManage ? "Edit member" : "View member") : "Add member"}
        footer={
          <>
            {selected?._id && (
              <Link
                  className="btn"
                  to={`/app/members/${selected._id}`}
                  style={{ marginRight: "auto" }}
                  onClick={async (event) => {
                    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                    if (saving || editor.dirty) {
                      event.preventDefault();
                      if (!saving && await editor.discard()) navigate(`/app/members/${selected._id}`);
                    }
                  }}
                >
                Open full profile →
              </Link>
            )}
            <button className="btn" onClick={editor.cancel} disabled={saving}>Cancel</button>
            <button className="btn btn--accent" {...recordSaveShortcut} onClick={save} disabled={!canManage || saving || showSelectedProblems}>{saving ? "Saving…" : "Save"}</button>
          </>
        }
      >
        {selected && (
          <fieldset disabled={!canManage || saving} {...revealProblemsOnLeave} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            {showSelectedProblems && (
              <InspectorNote tone="danger" title="Required before saving">{selectedProblems.join(" ")}</InspectorNote>
            )}
            <div className="row mobile-pair" style={{ gap: 12 }}>
              <Field label="First name"><input className="input" value={selected.firstName} onChange={(e) => setSelected({ ...selected, firstName: e.target.value })} /></Field>
              <Field label="Last name"><input className="input" value={selected.lastName} onChange={(e) => setSelected({ ...selected, lastName: e.target.value })} /></Field>
            </div>
            <Field label="Email"><input className="input" type="email" autoComplete="off" value={selected.email ?? ""} onChange={(e) => setSelected({ ...selected, email: e.target.value })} /></Field>
            <div className="row mobile-pair" style={{ gap: 12 }}>
              <Field label="Class">
                <Select
                  value={selected.membershipClass}
                  onChange={(v) => setSelected({ ...selected, membershipClass: v })}
                  options={["Regular", "Honorary", "Student", "Associate"].map((c) => ({ value: c, label: c }))}
                />
              </Field>
              <Field label="Status">
                <Select
                  value={selected.status}
                  onChange={(v) => setSelected({ ...selected, status: v })}
                  options={["Active", "Inactive", "Suspended"].map((s) => ({ value: s, label: s }))}
                />
              </Field>
              <Field label="Joined">
                <DatePicker value={selected.joinedAt} onChange={(v) => setSelected({ ...selected, joinedAt: v })} />
              </Field>
              <Checkbox
                checked={!!selected.votingRights}
                onChange={(v) => setSelected({ ...selected, votingRights: v })}
                label="Voting rights"
              />
            </div>
            <Field label="Phone"><input className="input" type="tel" autoComplete="off" value={selected.phone ?? ""} onChange={(e) => setSelected({ ...selected, phone: e.target.value })} /></Field>
            <StructuredAddressTextFields value={selected.address ?? ""} onChange={(address) => setSelected({ ...selected, address })} />
            <details className="form-details" open={advanced || !!editor.original?.aliases?.length || !!editor.original?.notes}>
              <summary>Aliases and notes</summary>
              <Field label="Aliases">
                <input
                  className="input"
                  value={Array.isArray(selected.aliases) ? selected.aliases.join(", ") : selected.aliases ?? ""}
                  onChange={(e) => setSelected({ ...selected, aliases: e.target.value })}
                  placeholder="Alternate names, separated by commas"
                />
              </Field>
              <Field label="Notes"><MarkdownEditor readOnly={!canManage || saving} rows={4} value={selected.notes ?? ""} onChange={(markdown) => setSelected({ ...selected, notes: markdown })} /></Field>
            </details>
            {selected._id && (
              <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px dashed var(--border)" }}>
                <CustomFieldsPanel
                  societyId={society._id}
                  entityType="members"
                  entityId={selected._id}
                />
              </div>
            )}
          </fieldset>
        )}
      </Drawer>
    </div>
  );
}

function cleanAliases(value: unknown) {
  const items = Array.isArray(value) ? value : String(value ?? "").split(",");
  return Array.from(new Set(items.map((item) => String(item).trim()).filter(Boolean)));
}

/** Says what the sidebar Members badge counts (active members) beside the register total. */
function activeMemberSummary(records: { status?: string }[]): string {
  const active = records.filter((member) => member.status === "Active").length;
  return `${active.toLocaleString()} active of ${records.length.toLocaleString()} ${records.length === 1 ? "member" : "members"}.`;
}

function membersSubtitle(society: any): string {
  const vocab = organizationVocabulary(society);
  if (vocab.societyLaw) return "Register of members as required under s.20 of the Societies Act.";
  if (vocab.isCorporation) {
    return "Member and contact records for this corporation. Shareholders, directors and officers are recorded in Role holders and the share register.";
  }
  return "Register of members for this organization. Confirm membership requirements against its governing documents.";
}

/** Phones: name, status, and class · joined date; the card opens the member. */
const memberPhoneCard: RecordTableCardRenderer = (record, { open, field, selecting }) => {
  const joinedAt = recordText(record.joinedAt);
  return (
    <RecordTablePhoneCard
      title={recordPersonName(record) ?? "Unnamed member"}
      badge={field("status")}
      meta={[recordText(record.membershipClass), joinedAt ? `Joined ${formatDate(joinedAt)}` : ""]}
      onOpen={open}
      selecting={selecting}
    />
  );
};
