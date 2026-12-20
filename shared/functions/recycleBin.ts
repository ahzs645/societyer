import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import {
  defaultRecoveryPolicy,
  recoveryBatchLimit,
  recoveryPeriods,
  recoveryTables,
  recoveryTypes,
  type RecoveryKind,
  type RecoveryPolicy,
} from "../recordRecovery";
import { employeeHistoryKinds } from "./employees";
import { requireSocietyMembership } from "./access";
import { principalHasPermission } from "./permissions";
import { sessionIsFresh } from "./accountLinks";
import { inCameraFacts } from "../minutesPrivacy";
import { assertReceiptEvidenceDocumentMayBeDeleted } from "./receiptRetention";
import { storageHasRetainedDocumentReference } from "./receiptRetention";
import { readerInCameraIndex } from "./minutesPrivacy";
import { isInCameraTask } from "../minutesPrivacy";
import { financeRecordCitesDocument, documentAccessPredicate } from "./documents";
import { isDeletionPending } from "../workspaceDeletionLock";

type Read = PortableQueryCtx;
type Write = PortableMutationCtx;
type Scope = { societyId: string };
type Selection = Scope & { ids: string[] };
type Ref = { table: string; id: string };
type Link = {
  id: string;
  field: "meetingId" | "goalId" | "convertedInvoiceId" | "grantId" | "linkedGrantId";
  agendaItemId?: string;
  changedAt?: string;
};
type Entry = PortableDoc &
  Scope & {
    refs: Ref[];
    links: Link[];
    removedAt: number;
    removedBy: string;
    removedByName: string;
    expiresAt: number;
    dueAt?: number;
    hold?: string;
  };
const day = 86_400_000;
const maxRows = 300;
const isKind = (v: string): v is RecoveryKind => Object.hasOwn(recoveryTypes, v);
const invalid = "This item is unavailable or your access has changed.";
const entries = (ctx: Read) => ctx.db.query<Entry>("recycleEntries");
const settingsRow = (ctx: Read, id: string) =>
  ctx.db
    .query("recyclePolicies")
    .withIndex("by_society", (q) => q.eq("societyId", id))
    .unique();

async function access(ctx: Read, societyId: string) {
  if (ctx.principal.kind !== "user" || ctx.principal.gatewayService)
    throw new Error("Sign in to manage deleted records.");
  const user = await requireSocietyMembership(ctx, societyId);
  const policy: RecoveryPolicy = { ...defaultRecoveryPolicy, ...(await settingsRow(ctx, societyId)) };
  const owner = user.role === "Owner";
  const admin = user.role === "Admin";
  return {
    user,
    policy,
    owner,
    manager: owner || admin,
    purge: owner || (admin && policy.purgeAdmins.includes(user._id)),
    empty: owner || (admin && policy.emptyAdmins.includes(user._id)),
    canMove: (kind: RecoveryKind) =>
      principalHasPermission(ctx, user, recoveryTypes[kind][1]) &&
      (owner || admin || !policy.managersOnly.includes(kind)),
  };
}

async function audit(ctx: Write, societyId: string, actor: string, action: string, summary: string, id?: string) {
  await ctx.db.insert("activity", {
    societyId,
    actor,
    entityType: "recycleBin",
    subjectId: id,
    entityId: id,
    action,
    summary,
    createdAtISO: new Date().toISOString(),
  });
}

export async function policy(ctx: Read, { societyId }: Scope) {
  const a = await access(ctx, societyId);
  const admins = a.owner
    ? (
        await ctx.db
          .query("users")
          .withIndex("by_society", (q) => q.eq("societyId", societyId))
          .filter((row) => row.role === "Admin" && (!row.status || row.status === "Active"))
          .take(100)
      ).map((row) => ({ id: row._id, name: row.displayName || row.email || "Admin" }))
    : [];
  const { days, automatic, managersOnly, purgeAdmins, emptyAdmins } = a.policy;
  return {
    days,
    automatic,
    managersOnly,
    purgeAdmins: a.owner ? purgeAdmins : [],
    emptyAdmins: a.owner ? emptyAdmins : [],
    admins,
  };
}

export async function configure(
  ctx: Write,
  args: Scope & Omit<RecoveryPolicy, "managersOnly"> & { managersOnly: string[] },
) {
  const { societyId, days, automatic, managersOnly, purgeAdmins, emptyAdmins } = args;
  const a = await access(ctx, societyId);
  if (!a.owner) throw new Error("Only an Owner can change recovery settings.");
  if (
    !recoveryPeriods.some((d) => d === days) ||
    typeof automatic !== "boolean" ||
    !Array.isArray(managersOnly) ||
    managersOnly.some((k) => !isKind(k)) ||
    !Array.isArray(purgeAdmins) ||
    !Array.isArray(emptyAdmins)
  )
    throw new Error("Invalid recovery settings.");
  const delegates = new Set([...purgeAdmins, ...emptyAdmins]);
  if (delegates.size > 100) throw new Error("Too many delegates.");
  for (const id of delegates) {
    const member = await ctx.db.get(id, "users");
    if (
      member?.societyId !== societyId ||
      member.role !== "Admin" ||
      (member.status && member.status !== "Active")
    ) {
      throw new Error("Choose an active Admin in this workspace.");
    }
  }
  const values = { societyId, days, automatic, managersOnly, purgeAdmins, emptyAdmins };
  const row = await settingsRow(ctx, societyId);
  if (row) await ctx.db.patch(row._id, values);
  else await ctx.db.insert("recyclePolicies", values);
  await audit(
    ctx,
    societyId,
    a.user.displayName || a.user.role,
    "recovery-settings",
    `Changed recovery settings to ${days} days. Automatic expiry ${automatic ? "on" : "off"}. Individual delegates ${purgeAdmins.length}, bulk delegates ${emptyAdmins.length}.`,
  );
}

async function related(ctx: Read, table: string, index: string, field: string, id: string) {
  const rows = await ctx.db
    .query(table)
    .withIndex(index, (q) => q.eq(field, id))
    .take(maxRows + 1);
  if (rows.length > maxRows) throw new Error("This record has too many linked items. Archive it instead.");
  return rows;
}

function approved(row: PortableDoc) {
  return !!(row.approvedAt || row.adoptedSnapshot || Array.isArray(row.motionSnapshots));
}

// Scheduling a meeting materializes Pending agenda motions as "Moved" and
// can supply a default decision method. Only the original, untouched entries
// belong to this group. Later considerations and actual decisions must stay.
function isMeetingScaffold(row: PortableDoc, meeting: PortableDoc) {
  const first = row.history?.[0];
  return (
    meeting.status === "Scheduled" &&
    row.source === "minutes" &&
    row.primaryMeetingId === meeting._id &&
    row.minutesId &&
    row.createdAtISO === row.updatedAtISO &&
    row.history?.length === 1 &&
    first?.meetingId === meeting._id &&
    first.minutesId === row.minutesId &&
    first.status === "Moved" &&
    !first.outcome &&
    !first.note &&
    first.votesFor == null &&
    first.votesAgainst == null &&
    first.abstentions == null &&
    row.status === "Moved" &&
    !row.statusIsManual &&
    !row.outcome &&
    (!row.decidedBy || (row.proceduralKind && row.decidedBy === "consent")) &&
    row.votesFor == null &&
    row.votesAgainst == null &&
    row.abstentions == null &&
    !row.abstainedBy?.length &&
    !row.opposedBy?.length &&
    !row.movedBy &&
    !row.movedByPersonId &&
    !row.movedByMemberId &&
    !row.movedByDirectorId &&
    !row.secondedBy &&
    !row.secondedByPersonId &&
    !row.secondedByMemberId &&
    !row.secondedByDirectorId &&
    !row.targetMeetingId &&
    !row.agendaId &&
    !row.agendaItemId &&
    !row.dissentDocumentId &&
    !row.sourceMinutesId &&
    !row.sourceMotionEvidenceId &&
    !row.sourceExternalIds?.length &&
    !row.sourceDocumentIds?.length &&
    !row.transcriptRef &&
    !row.sourceOutcomeText &&
    !row.outcomeOverrideNote
  );
}

async function inventoryUsed(ctx: Read, id: string) {
  return !!(
    (await ctx.db
      .query("stockMovements")
      .withIndex("by_item_date", (q) => q.eq("inventoryItemId", id))
      .first()) ||
    (await ctx.db
      .query("inventoryCountLines")
      .withIndex("by_item", (q) => q.eq("inventoryItemId", id))
      .first())
  );
}

/** Build the entire group from trusted rows. A child of another workspace or
 * a previously deleted child cannot be claimed by changing a parent ID. */
async function plan(ctx: Read, kind: RecoveryKind, root: PortableDoc) {
  const id = root._id,
    societyId = String(root.societyId);
  const refs: Ref[] = [];
  const links: Link[] = [];
  const add = (table: string, rows: PortableDoc[]) => {
    for (const row of rows) {
      if (String(row.societyId) !== societyId || !recoveryTables.has(table)) throw new Error(invalid);
      if (row.recycleEntryId) {
        if (row._id === id) throw new Error(invalid);
        throw new Error("A linked record is already in the Recycle Bin. Restore it before moving this group.");
      }
      if (refs.length >= maxRows) throw new Error("Too many related records. Archive this item instead.");
      refs.push({ table, id: row._id });
    }
  };
  add(kind, [root]);
  if (kind === "meetings") {
    const linked = (table: string) => related(ctx, table, "by_meeting", "meetingId", id);
    const minutes = await linked("minutes");
    if (minutes.some(approved)) throw new Error("This meeting has approved minutes. Use the amendment process.");
    if (minutes.some((m) => inCameraFacts(m).hasInCamera))
      throw new Error("Archive meetings with confidential minutes to preserve their access rules.");
    const motions = await related(ctx, "motions", "by_meeting", "primaryMeetingId", id);
    const formal = "This meeting has formal records. Archive it instead.";
    if (
      (await ctx.db
        .query("motions")
        .withIndex("by_target_meeting", (q) => q.eq("targetMeetingId", id))
        .first()) ||
      root.packageReviewStatus === "released" ||
      (await linked("motionEvidence")).length ||
      motions.some(
        (row) =>
          !isMeetingScaffold(row, root) ||
          !minutes.some((m) => m._id === row.minutesId && m.motionIds?.includes(row._id)),
      )
    )
      throw new Error(formal);
    const motionIds = new Set(motions.map((row) => row._id));
    for (const m of minutes) {
      if (
        m.motionIds?.some((motionId: string) => !motionIds.has(motionId)) ||
        (await related(ctx, "motions", "by_minutes", "minutesId", m._id)).some((row) => !motionIds.has(row._id))
      )
        throw new Error(formal);
    }
    for (const row of motions) {
      if (
        await ctx.db
          .query("agendaItems")
          .withIndex("by_motion", (q) => q.eq("motionId", row._id))
          .first()
      )
        throw new Error(formal);
    }
    add("motions", motions);
    for (const table of [
      "proxies",
      "elections",
      "agmRuns",
      "noticeDeliveries",
      "commitmentEvents",
      "conflicts",
      "communicationCampaigns",
      "communicationDeliveries",
      "microsoftMeetingImports",
      "memberProposals",
      "minuteBookItems",
      "continuityPeriodMarks",
      "boardRoleChanges",
      "directorConsents",
    ]) {
      if (
        await ctx.db
          .query(table)
          .withIndex("by_meeting", (q) => q.eq("meetingId", id))
          .first()
      ) {
        throw new Error("This meeting has linked history. Archive it instead.");
      }
    }
    if (
      (await ctx.db
        .query("meetings")
        .withIndex("by_follow_up_source", (q) => q.eq("followUpSourceMeetingId", id))
        .first()) ||
      (await ctx.db
        .query("minutes")
        .withIndex("by_approval_meeting", (q) => q.eq("approvedInMeetingId", id))
        .first())
    ) {
      throw new Error("This meeting is part of another meeting’s record. Archive it instead.");
    }
    if (
      (await linked("meetingTranscriptionJobs")).length ||
      (await linked("transcriptionJobs")).some((row) => ["queued", "running"].includes(row.status))
    ) {
      throw new Error("A transcription job is linked. Keep this meeting or archive it.");
    }
    add("minutes", minutes);
    const agendas = await linked("agendas");
    if (agendas.some((agenda) => ["Published", "Finalized"].includes(agenda.status)))
      throw new Error("Archive meetings with published agendas.");
    add("agendas", agendas);
    for (const agenda of agendas)
      add("agendaItems", await related(ctx, "agendaItems", "by_agenda", "agendaId", agenda._id));
    for (const table of [
      "meetingAttendanceRecords",
      "meetingPersonalNotes",
      "meetingRecordings",
      "transcripts",
      "meetingMaterials",
      "meetingSources",
      "transcriptionJobs",
    ]) {
      const rows = await linked(table);
      if (table === "meetingSources" && rows.some((r) => r.textChunks || r.lease || r.uploadUrl))
        throw new Error("Keep meetings with active or multipart source files. Use Archive.");
      add(table, rows);
    }
    // Assigned work and library files have a life of their own.
    for (const table of ["tasks", "documents"]) {
      for (const row of await linked(table)) {
        if (row.societyId !== societyId || row.recycleEntryId) throw new Error(invalid);
        links.push({ id: row._id, field: "meetingId", agendaItemId: row.agendaItemId });
      }
    }
  } else if (kind === "inventoryItems") {
    if (await inventoryUsed(ctx, id))
      throw new Error("This item has stock movement history. Archive it instead of deleting.");
    const balances = await related(ctx, "inventoryBalances", "by_item", "inventoryItemId", id);
    const lots = await related(ctx, "inventoryLots", "by_item", "inventoryItemId", id);
    if (
      root.assetId ||
      balances.some(
        (row) =>
          row.quantityOnHand ||
          row.quantityReserved ||
          row.quantityAvailable ||
          row.lastMovementId ||
          row.lastCountedAtISO,
      ) ||
      lots.some((row) => row.assetId)
    )
      throw new Error("Archive inventory with stock, assets or count history.");
    add("inventoryBalances", balances);
    add("inventoryLots", lots);
  } else if (kind === "workflows") {
    if (
      (await ctx.db
        .query("workflowRuns")
        .withIndex("by_workflow", (q) => q.eq("workflowId", id))
        .first()) ||
      (await ctx.db
        .query("workflowPackages")
        .withIndex("by_workflow", (q) => q.eq("workflowId", id))
        .first())
    ) {
      throw new Error("Pause or archive a workflow with runs or packages to keep its history.");
    }
  } else if (kind === "policies") {
    if (
      root.status !== "Draft" ||
      root.adoptedAtMeetingId ||
      root.adoptedInMinutesId ||
      root.adoptingMotionEvidenceId
    ) {
      throw new Error("Keep the policy history. Mark the policy as superseded or ceased.");
    }
  } else if (kind === "filings") {
    if (
      root.status === "Filed" ||
      root.filedAt ||
      root.confirmationNumber ||
      root.receiptDocumentId ||
      root.submittedByUserId ||
      root.attestedAtISO ||
      root.attestedByUserId ||
      root.feePaidCents
    )
      throw new Error("Keep submitted filings and their evidence. Record a correction instead.");
  } else if (kind === "agreements") {
    if (
      !["draft", "negotiating"].includes(root.status) ||
      root.terminatedAtISO ||
      root.signedDate ||
      root.signedDocumentId ||
      root.renewalOfId ||
      root.supersededById ||
      root.supersedesId ||
      root.representationGapIds?.length ||
      [...(root.ourSignatories ?? []), ...(root.counterpartySignatories ?? [])].some(
        (person) => person.signedAtISO,
      ) ||
      (await ctx.db
        .query("agreements")
        .withIndex("by_renewal_of", (q) => q.eq("renewalOfId", id))
        .first())
    ) {
      throw new Error(
        "Keep agreements with history or linked records. Terminate or supersede an agreement that was in force.",
      );
    }
    const deadlines = await related(ctx, "deadlines", "by_agreement", "agreementId", id);
    if (deadlines.some((row) => !row.sourceKey || row.done || (row.status && row.status !== "open")))
      throw new Error("Keep agreements with deadline history.");
    add("deadlines", deadlines);
  } else if (kind === "volunteers") {
    if (
      root.publicApplicationId ||
      root.approvedAtISO ||
      root.orientationCompletedAtISO ||
      root.status !== "Prospect" ||
      (await ctx.db
        .query("volunteerScreenings")
        .withIndex("by_volunteer", (q) => q.eq("volunteerId", id))
        .first())
    ) {
      throw new Error("Set this volunteer to Inactive to keep application and screening history.");
    }
  } else if (kind === "volunteerScreenings") {
    if (
      root.status !== "needed" ||
      root.requestedAtISO ||
      root.completedAtISO ||
      root.referenceNumber ||
      root.verifiedByUserId ||
      root.resultDocumentId ||
      root.consentDocumentId
    )
      throw new Error("Keep requested and completed screenings with their evidence.");
  } else if (kind === "motions") {
    if (
      !["Draft", "Backlog"].includes(root.status) ||
      root.outcome ||
      root.decidedBy ||
      root.votesFor != null ||
      root.votesAgainst != null ||
      root.abstentions != null ||
      root.primaryMeetingId ||
      root.targetMeetingId ||
      root.agendaId ||
      root.agendaItemId ||
      root.history?.length ||
      root.adoptsMinutesId ||
      root.sourceMinutesId ||
      root.sourceMotionEvidenceId ||
      (await ctx.db
        .query("agendaItems")
        .withIndex("by_motion", (q) => q.eq("motionId", id))
        .first())
    ) {
      throw new Error("Keep linked motions, decisions and voting history. Archive or correct this motion.");
    }
  } else if (kind === "writtenResolutions") {
    if (
      !["Draft", "Review required", "Circulating"].includes(root.status) ||
      root.signatures?.length ||
      root.completedAtISO ||
      root.nonSignerNotices?.length ||
      root.completionHistory?.length ||
      (await ctx.db
        .query("agendaItems")
        .withIndex("by_resolution", (q) => q.eq("resolutionId", id))
        .first())
    ) {
      throw new Error("Keep linked resolutions and consent evidence in the minute book.");
    }
  } else if (kind === "tasks") {
    const children = await related(ctx, "tasks", "by_parent", "parentTaskId", id);
    const privacy = await readerInCameraIndex(ctx, societyId);
    if (privacy && [root, ...children].some((task) => isInCameraTask(task, privacy))) throw new Error(invalid);
    add("tasks", children);
    for (const task of [root, ...children])
      add("taskAttachments", await related(ctx, "taskAttachments", "by_task", "taskId", task._id));
  } else if (kind === "documents") {
    await assertReceiptEvidenceDocumentMayBeDeleted(ctx, root);
    if (
      await ctx.db
        .query("publications")
        .withIndex("by_document", (q) => q.eq("documentId", id))
        .first()
    ) {
      throw new Error("This document supports a publication. Review that link or archive the document.");
    }
    if (
      (await financeRecordCitesDocument(ctx, societyId, id)) ||
      (await ctx.db
        .query("meetingMaterials")
        .withIndex("by_document", (q) => q.eq("documentId", id))
        .first())
    ) {
      throw new Error("This document supports a meeting or financial record. Archive it instead.");
    }
    if (root.reviewStatus === "approved" || ["signed", "approved"].includes(root.sourceVersionStatus))
      throw new Error("Archive approved documents to keep their evidence.");
    for (const table of ["documentComments", "documentVersions", "externalDocumentReferences"]) {
      add(table, await related(ctx, table, "by_document", "documentId", id));
    }
    add(
      "taskAttachments",
      await ctx.db
        .query("taskAttachments")
        .withIndex("by_society", (q) => q.eq("societyId", societyId).eq("kind", "document").eq("refKey", id))
        .take(maxRows + 1),
    );
  } else if (kind === "goals") {
    for (const row of await related(ctx, "tasks", "by_goal", "goalId", id)) {
      if (row.societyId !== societyId || row.recycleEntryId) throw new Error(invalid);
      links.push({ id: row._id, field: "goalId" });
    }
  } else if (kind === "invoices") {
    for (const quote of await related(ctx, "billingQuotes", "by_converted_invoice", "convertedInvoiceId", id)) {
      if (quote.societyId !== societyId) throw new Error(invalid);
      links.push({ id: quote._id, field: "convertedInvoiceId", changedAt: new Date().toISOString() });
    }
  } else if (kind === "grants") {
    for (const field of ["grantId", "linkedGrantId"] as const) {
      const index = field === "grantId" ? "by_grant" : "by_linked_grant";
      for (const app of await related(ctx, "grantApplications", index, field, id)) {
        if (app.societyId !== societyId) throw new Error(invalid);
        links.push({ id: app._id, field });
      }
    }
    for (const table of ["grantReports", "grantEmployeeLinks"])
      add(table, await related(ctx, table, "by_grant", "grantId", id));
  }
  if (links.length + refs.length > maxRows)
    throw new Error("Too many related records. Archive this item instead.");
  return { refs, links };
}

export async function recycle(ctx: Write, kind: RecoveryKind, root: PortableDoc) {
  const societyId = String(root.societyId);
  const a = await access(ctx, societyId);
  if (!a.canMove(kind)) throw new Error("You cannot move this record to the Recycle Bin.");
  const { refs, links } = await plan(ctx, kind, root);
  const removedAt = Date.now(),
    expiresAt = removedAt + a.policy.days * day;
  const removedByName = a.user.displayName || a.user.role;
  const entryId = await ctx.db.insert("recycleEntries", {
    societyId,
    refs,
    links,
    removedAt,
    expiresAt,
    dueAt: a.policy.automatic ? expiresAt : undefined,
    removedBy: a.user._id,
    removedByName,
    invoiceSequence: kind === "invoices" ? root.sequence : undefined,
  });
  for (const link of links) {
    if (link.field === "convertedInvoiceId") {
      const quote = await ctx.db.get(link.id, "billingQuotes");
      await ctx.db.patch(link.id, {
        convertedInvoiceId: undefined,
        updatedAtISO: link.changedAt,
        timeline: [
          ...(quote?.timeline ?? []),
          {
            atISO: link.changedAt,
            actorUserId: a.user._id,
            action: "Converted draft invoice moved to Recycle Bin",
          },
        ],
      });
    } else if (link.field === "meetingId") {
      await ctx.db.patch(link.id, { meetingId: undefined, agendaItemId: undefined });
    } else {
      await ctx.db.patch(link.id, { [link.field]: undefined });
    }
  }
  for (const ref of refs) await ctx.db.patch(ref.id, { recycleEntryId: entryId });
  await audit(
    ctx,
    societyId,
    removedByName,
    "recycled",
    `Moved ${recoveryTypes[kind][0].toLowerCase()} to Recycle Bin.`,
    entryId,
  );
  return entryId;
}

type Authority = Awaited<ReturnType<typeof access>>;
async function visible(ctx: Read, societyId: string, a: Authority) {
  // Compute document ACL once, only if the page actually contains documents.
  let privacy: Awaited<ReturnType<typeof readerInCameraIndex>> | undefined;
  let allows: Awaited<ReturnType<typeof documentAccessPredicate>> | undefined;
  return async (entry: Entry | null) => {
    if (!entry || entry.societyId !== societyId || (!a.manager && a.user._id !== entry.removedBy)) return null;
    const ref = entry.refs[0];
    if (!ref || !isKind(ref.table) || !a.canMove(ref.table)) return null;
    const row = await ctx.db.get(ref.id, ref.table);
    if (!row || row.societyId !== societyId || row.recycleEntryId !== entry._id) return null;
    if (ref.table === "tasks") {
      if (privacy === undefined) privacy = await readerInCameraIndex(ctx, societyId);
      if (privacy && isInCameraTask(row, privacy)) return null;
    }
    if (ref.table === "documents") {
      allows ??= await documentAccessPredicate(ctx, societyId);
      if (!allows(row, "manage")) return null;
    }
    const label = recoveryTypes[ref.table][0];
    const privateTitle =
      ref.table === "notes" || (ref.table === "tasks" && (row.inCamera || row.minutesSectionIndex != null));
    const title = privateTitle
      ? label
      : String(
          row.title ||
            row.name ||
            row.policyName ||
            row.fileName ||
            row.number ||
            row.invoiceNumber ||
            (ref.table === "filings" ? row.kind : null) ||
            (["employees", "volunteers"].includes(ref.table)
              ? [row.firstName, row.lastName].filter(Boolean).join(" ")
              : null) ||
            label,
        );
    return {
      id: entry._id,
      title,
      kind: ref.table,
      label,
      removedBy: entry.removedByName,
      removedAt: entry.removedAt,
      expiresAt: a.policy.automatic && entry.dueAt ? entry.dueAt : null,
      review: entry.refs.some((ref) =>
        ["meetings", "filings", "deadlines", "tasks", "grantReports"].includes(ref.table),
      ),
      related: entry.refs.slice(1).filter((ref) => !["meetingPersonalNotes", "transcripts"].includes(ref.table))
        .length,
      held: !!entry.hold,
      holdReason: a.owner ? entry.hold : undefined,
    };
  };
}

export async function list(ctx: Read, { societyId, cursor }: Scope & { cursor?: string }) {
  const a = await access(ctx, societyId);
  const source = a.manager
    ? entries(ctx).withIndex("by_society", (q) => q.eq("societyId", societyId))
    : entries(ctx).withIndex("by_actor", (q) => q.eq("societyId", societyId).eq("removedBy", a.user._id));
  const page = await source.order("desc").paginate({ numItems: 50, cursor: cursor || null });
  const summarize = await visible(ctx, societyId, a);
  const items: NonNullable<Awaited<ReturnType<typeof summarize>>>[] = [];
  for (const row of page.page) {
    const summary = await summarize(row);
    if (summary) items.push(summary);
  }
  return { items, next: page.isDone ? null : page.continueCursor, owner: a.owner, purge: a.purge, empty: a.empty };
}

function selection(ids: string[]) {
  if (!Array.isArray(ids) || !ids.length || ids.length > recoveryBatchLimit || new Set(ids).size !== ids.length) {
    throw new Error(`Choose between 1 and ${recoveryBatchLimit} distinct records.`);
  }
  return ids;
}

async function selected(ctx: Read, { societyId, ids }: Selection, a: Authority) {
  const summarize = await visible(ctx, societyId, a);
  const rows: Entry[] = [];
  for (const id of selection(ids)) {
    const entry = await ctx.db.get<Entry>(id, "recycleEntries");
    if (!entry || !(await summarize(entry))) throw new Error(invalid);
    rows.push(entry);
  }
  return rows;
}

async function checkedRows(ctx: Read, entry: Entry) {
  const rows: PortableDoc[] = [];
  for (const ref of entry.refs) {
    if (!recoveryTables.has(ref.table)) throw new Error(invalid);
    const row = await ctx.db.get(ref.id, ref.table);
    if (!row || row.societyId !== entry.societyId || row.recycleEntryId !== entry._id) {
      throw new Error("The linked records changed. Review the group before continuing.");
    }
    rows.push(row);
  }
  return rows;
}

export async function restore(ctx: Write, args: Selection) {
  const a = await access(ctx, args.societyId);
  const batch = await selected(ctx, args, a);
  const restoring = new Set(args.ids);
  let skippedLinks = 0;
  for (const entry of batch) {
    if (entry.hold) throw new Error("Release the hold before restoring this record.");
    const rows = await checkedRows(ctx, entry);
    const root = rows[0],
      kind = entry.refs[0].table;
    if (kind === "meetingRecordings" || kind === "volunteerScreenings") {
      const parent =
        kind === "meetingRecordings"
          ? await ctx.db.get(root.meetingId, "meetings")
          : await ctx.db.get(root.volunteerId, "volunteers");
      if (
        !parent ||
        parent.societyId !== entry.societyId ||
        (parent.recycleEntryId && !restoring.has(parent.recycleEntryId))
      ) {
        throw new Error("Restore the parent record first.");
      }
    }
    if (kind === "inventoryItems") {
      if (await inventoryUsed(ctx, root._id))
        throw new Error("Review the stock history before restoring this item.");
      if (
        root.sku &&
        (await ctx.db
          .query("inventoryItems")
          .withIndex("by_society_sku", (q) => q.eq("societyId", entry.societyId).eq("sku", root.sku))
          .filter((row) => !row.recycleEntryId)
          .first())
      )
        throw new Error("The SKU is already in use.");
    }
    if (kind === "tasks" && root.parentTaskId) {
      const parent = await ctx.db.get(root.parentTaskId, "tasks");
      if (
        !parent ||
        parent.societyId !== entry.societyId ||
        (parent.recycleEntryId && !restoring.has(parent.recycleEntryId))
      ) {
        throw new Error("Restore the parent task first.");
      }
    }
    if (kind === "meetingTemplates" && root.isDefault) {
      const existing = await ctx.db
        .query("meetingTemplates")
        .withIndex("by_society_default", (q) => q.eq("societyId", entry.societyId).eq("isDefault", true))
        .filter((row) => !row.recycleEntryId)
        .first();
      if (existing) await ctx.db.patch(root._id, { isDefault: false });
    }
    if (kind === "invoices") {
      const duplicates = await ctx.db
        .query("invoices")
        .withIndex("by_society", (q) => q.eq("societyId", entry.societyId))
        .filter((r) => r._id !== root._id && !r.recycleEntryId && r.number === root.number)
        .first();
      if (duplicates) throw new Error("The invoice number is in use. Resolve the conflict first.");
    }
    for (const [index, row] of rows.entries()) {
      // Restoring data alone never opts a person back into calendar sharing or alerts.
      const needsReview = ["meetings", "filings", "deadlines", "tasks", "grantReports"].includes(
        entry.refs[index].table,
      );
      await ctx.db.patch(row._id, {
        recycleEntryId: undefined,
        ...(needsReview ? { recoveryReviewPending: true } : {}),
      });
    }
    for (const link of entry.links) {
      const row = await ctx.db.get(link.id);
      if (
        !row ||
        row.societyId !== entry.societyId ||
        row[link.field] ||
        row.recycleEntryId ||
        (link.field === "meetingId" && row.agendaItemId) ||
        (link.field === "convertedInvoiceId" && row.updatedAtISO !== link.changedAt) ||
        (link.field === "grantId" && row.linkedGrantId && row.linkedGrantId !== root._id) ||
        (link.field === "linkedGrantId" && row.grantId && row.grantId !== root._id)
      ) {
        skippedLinks++;
        continue;
      }
      if (link.field === "meetingId")
        await ctx.db.patch(link.id, { meetingId: root._id, agendaItemId: link.agendaItemId });
      else if (link.field === "convertedInvoiceId") {
        const atISO = new Date().toISOString();
        await ctx.db.patch(link.id, {
          convertedInvoiceId: root._id,
          updatedAtISO: atISO,
          timeline: [
            ...(row.timeline ?? []),
            { atISO, actorUserId: a.user._id, action: "Converted draft invoice restored" },
          ],
        });
      } else await ctx.db.patch(link.id, { [link.field]: root._id });
    }
    await ctx.db.delete(entry._id);
    await audit(
      ctx,
      entry.societyId,
      a.user.displayName || a.user.role,
      "restored",
      "Restored a record from the Recycle Bin.",
      entry._id,
    );
  }
  return {
    count: batch.length,
    skippedLinks,
    review: batch.some((entry) =>
      entry.refs.some((ref) => ["meetings", "filings", "deadlines", "tasks", "grantReports"].includes(ref.table)),
    ),
  };
}

export async function hold(ctx: Write, args: Selection & { reason: string; held: boolean }) {
  const a = await access(ctx, args.societyId);
  const reason = args.reason.trim();
  if (!a.owner || !reason || reason.length > 250) throw new Error("An Owner and a short reason are required.");
  for (const entry of await selected(ctx, args, a)) {
    await ctx.db.patch(entry._id, {
      hold: args.held ? reason : undefined,
      dueAt: args.held || !a.policy.automatic ? undefined : Math.max(entry.expiresAt, Date.now() + day),
    });
    await audit(
      ctx,
      entry.societyId,
      a.user.displayName || "Owner",
      args.held ? "recovery-hold" : "recovery-release",
      reason,
      entry._id,
    );
  }
}

async function purgeBlock(ctx: Read, entry: Entry, rows: PortableDoc[]) {
  if (entry.hold) return "This record is on hold.";
  const root = rows[0];
  for (const [i, ref] of entry.refs.entries()) {
    const row = rows[i];
    if (ref.table === "motions" && entry.refs[0].table === "meetings" && !isMeetingScaffold(row, root))
      return "Keep recorded motions and votes.";
    if (ref.table === "minutes" && approved(row)) return "Approved minutes are retained.";
    if (ref.table === "documents") {
      await assertReceiptEvidenceDocumentMayBeDeleted(ctx, row);
      if (
        (await ctx.db
          .query("publications")
          .withIndex("by_document", (q) => q.eq("documentId", row._id))
          .first()) ||
        (await financeRecordCitesDocument(ctx, entry.societyId, row._id)) ||
        (await ctx.db
          .query("meetingMaterials")
          .withIndex("by_document", (q) => q.eq("documentId", row._id))
          .first())
      )
        return "Document is still in use.";
      if (row.reviewStatus === "approved" || ["signed", "approved"].includes(row.sourceVersionStatus))
        return "Approved documents are retained.";
      if (
        row.retentionYears &&
        (!Number.isFinite(Date.parse(row.createdAtISO)) ||
          row.retentionYears >= 99 ||
          Date.parse(row.createdAtISO) + row.retentionYears * 365.25 * day > Date.now())
      ) {
        return "The document retention period has not ended.";
      }
    }
    if (
      ref.table === "invoices" &&
      (row.status !== "draft" ||
        row.payments?.length ||
        row.issuerSnapshot ||
        row.issuerTaxRegistrationsSnapshot ||
        row.reopenedAtISO ||
        (await ctx.db
          .query("invoiceDocumentRevisions")
          .withIndex("by_invoice", (q) => q.eq("invoiceId", row._id))
          .first()))
    )
      return "Use the invoice void process.";
    if (ref.table === "employees" && (await employeeHistoryKinds(ctx, entry.societyId, row._id)).length)
      return "Keep payroll and employment history.";
    if (ref.table === "inventoryItems" && (await inventoryUsed(ctx, row._id)))
      return "Keep stock and count history.";
    if (ref.table === "writtenResolutions" && (row.signatures?.length || row.completedAtISO))
      return "Keep the signed resolution.";
    if (ref.table === "filings" && (row.status === "Filed" || row.filedAt || row.confirmationNumber))
      return "Keep the filed record.";
    if (ref.table === "grantReports" && (row.submittedAtISO || row.status === "Submitted"))
      return "Submitted grant reports are retained.";
  }
  if (entry.refs[0].table === "spendBudgets") {
    for (const table of ["expenseReports", "financialTransactions"]) {
      const charged = await ctx.db
        .query(table)
        .withIndex("by_society", (q) => q.eq("societyId", entry.societyId))
        .filter((row) => row.spendBudgetId === root._id)
        .first();
      if (charged) return "Keep budgets linked to claims or transactions.";
    }
  }
  if (entry.refs[0].table === "grants") {
    for (const table of ["grantTransactions", "journalLines", "fundRestrictions"]) {
      if (
        await ctx.db
          .query(table)
          .withIndex("by_grant", (q) => q.eq(table === "fundRestrictions" ? "linkedGrantId" : "grantId", root._id))
          .first()
      ) {
        return "This grant is linked to the ledger.";
      }
    }
  }
  return null;
}

async function fileInUse(ctx: Read, societyId: string, key: string) {
  const workspace = await ctx.db.get(societyId, "societies");
  if (
    !workspace ||
    [workspace.logoStorageId, workspace.logoDarkStorageId, workspace.letterheadStorageId].includes(key)
  )
    return true;
  for (const [table, index, field] of [
    ["assets", "by_imageStorageId", "imageStorageId"],
    ["inventoryItems", "by_imageStorageId", "imageStorageId"],
    ["offlineMeetingAggregates", "by_fileStorageId", "fileStorageId"],
    ["pendingEmails", "by_automationPdfStorageId", "automationPdfStorageId"],
    ["billingAutomationRuns", "by_snapshotStorageId", "snapshotStorageId"],
    ["billingAutomationRuns", "by_pdfStorageId", "pdfStorageId"],
    ["transcripts", "by_storageKey", "storageKey"],
    ["documentVersions", "by_storage_key", "storageKey"],
    ["meetingRecordings", "by_storage_key", "storageKey"],
  ]) {
    if (
      await ctx.db
        .query(table)
        .withIndex(index, (q) => q.eq(field, key))
        .first()
    )
      return true;
  }
  return storageHasRetainedDocumentReference(ctx, societyId, key);
}

async function destroy(ctx: Write, entry: Entry, actor: string, reason: string) {
  // File deletion is part of the Convex mutation. Never delete provider originals,
  // files still in use, or files with missing or conflicting ownership claims.
  const nativeKeys = new Set<string>();
  for (const ref of [...entry.refs].reverse()) {
    if (["documents", "documentVersions", "meetingRecordings"].includes(ref.table)) {
      const row = await ctx.db.get(ref.id, ref.table);
      if (row?.storageId) nativeKeys.add(String(row.storageId));
      if (row?.storageKey && (row.provider === "convex" || row.storageProvider === "convex"))
        nativeKeys.add(String(row.storageKey));
    }
    await ctx.db.delete(ref.id);
  }
  if (ctx.principal.runtime === "convex-hosted")
    for (const key of nativeKeys) {
      const claims = await ctx.db
        .query("storageOwnership")
        .withIndex("by_storage", (q) => q.eq("storageId", key))
        .take(2);
      if (
        claims.length !== 1 ||
        claims[0].societyId !== entry.societyId ||
        (await fileInUse(ctx, entry.societyId, key))
      )
        continue;
      await ctx.capabilities.storage.delete({ storageKey: key });
      await ctx.db.delete(claims[0]._id);
    }
  await ctx.db.delete(entry._id);
  await audit(ctx, entry.societyId, actor, "purged", reason, entry._id);
}

export async function purge(
  ctx: Write,
  args: Selection & { cursor?: string; empty: boolean; confirmName: string; reason: string },
) {
  const a = await access(ctx, args.societyId);
  if (args.empty ? !a.empty : !a.purge || args.ids.length !== 1)
    throw new Error("You cannot permanently delete this selection.");
  if (ctx.principal.assurance !== "trusted-workspace" && !sessionIsFresh(ctx.principal)) {
    throw new Error("Sign in again before permanently deleting records. A sign-in within 15 minutes is required.");
  }
  const society = await ctx.db.get(args.societyId, "societies");
  if (!society?.name || args.confirmName !== society.name || !args.reason.trim() || args.reason.length > 250) {
    throw new Error("Enter the exact workspace name and a short reason.");
  }
  if (args.empty) {
    const page = await list(ctx, { societyId: args.societyId, cursor: args.cursor });
    const eligible = page.items.filter((row) => !row.held);
    if (eligible.length !== args.ids.length || eligible.some((row) => !args.ids.includes(row.id))) {
      throw new Error("The Recycle Bin changed. Review the page before emptying it.");
    }
  }
  const batch = await selected(ctx, args, a);
  for (const entry of batch) {
    const block = await purgeBlock(ctx, entry, await checkedRows(ctx, entry));
    if (block) throw new Error(block);
  }
  for (const entry of batch) await destroy(ctx, entry, a.user.displayName || a.user.role, args.reason.trim());
  return batch.length;
}

/** Re-read live policy and locks at execution time. Scheduled jobs never
 * receive an actor-supplied table, cutoff or workspace override. */
export async function expireEntry(ctx: Write, id: string, societyId: string, retryAt?: number) {
  const entry = await ctx.db.get<Entry>(id, "recycleEntries");
  if (
    !entry ||
    entry.societyId !== societyId ||
    entry.hold ||
    !entry.dueAt ||
    entry.expiresAt > Date.now() ||
    (retryAt ? entry.dueAt !== retryAt : entry.dueAt > Date.now())
  )
    return;
  const workspace = await ctx.db.get(societyId, "societies");
  if (!workspace || isDeletionPending(workspace) || workspace.transferQuarantinedAtISO) return;
  if ((await settingsRow(ctx, societyId))?.automatic === false) {
    await ctx.db.patch(id, { dueAt: Date.now() + day });
    return;
  }
  const block = await purgeBlock(ctx, entry, await checkedRows(ctx, entry));
  if (block) {
    await ctx.db.patch(id, { hold: block, dueAt: undefined });
    return;
  }
  await destroy(ctx, entry, "System", "Recovery period ended.");
}

export async function expireLocal(ctx: Write, { societyId }: Scope) {
  if (ctx.principal.assurance !== "trusted-workspace") throw new Error("Local workspace required.");
  const a = await access(ctx, societyId);
  if (!a.owner || !a.policy.automatic) return;
  const due = await entries(ctx)
    .withIndex("by_workspace_due", (q) => q.eq("societyId", societyId).gt("dueAt", 0).lte("dueAt", Date.now()))
    .take(10);
  for (const entry of due) await expireEntry(ctx, entry._id, societyId);
}

type Batch = Selection & { kind: "meetings" | "tasks" };
async function roots(ctx: Read, { societyId, ids, kind }: Batch) {
  const a = await access(ctx, societyId);
  if (a.policy.managersOnly.includes(kind) && !a.manager)
    throw new Error("Only Owners and Admins can move this record type.");
  if ((kind !== "meetings" && kind !== "tasks") || !a.canMove(kind)) throw new Error(invalid);
  const records: PortableDoc[] = [];
  for (const id of selection(ids)) {
    const row = await ctx.db.get(id, kind);
    if (!row || row.societyId !== societyId || row.recycleEntryId) throw new Error(invalid);
    if (kind !== "tasks" || !ids.includes(row.parentTaskId)) records.push(row);
  }
  return records;
}

export async function preview(ctx: Read, args: Batch) {
  const eligible: string[] = [],
    protectedReasons: string[] = [];
  let linked = 0;
  for (const row of await roots(ctx, args)) {
    try {
      const group = await plan(ctx, args.kind, row);
      eligible.push(row._id);
      linked += group.links.length;
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      protectedReasons.push(e.message);
    }
  }
  return { eligible, protectedReasons, linked };
}

/** No best effort loop on the client. Recheck at commit in a single transaction. */
export async function move(ctx: Write, args: Batch) {
  const ids: string[] = [];
  for (const row of await roots(ctx, args)) ids.push(await recycle(ctx, args.kind, row));
  return ids;
}
