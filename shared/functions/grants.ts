/**
 * PORTABLE FUNCTIONS: the grants domain (read-side queries + summary rollup +
 * the role-gated write/workflow surface).
 *
 * Reads and writes over the `grants`, `grantApplications`, `grantTransactions`,
 * `grantReports`, and `grantEmployeeLinks` tables via `ctx.db`. Each handler
 * runs unchanged on hosted Convex, the local Dexie runtime, and the convex-test
 * oracle. Role gating goes through `requireRolePortable`, and module
 * enablement is checked with the dep-free `normalizeModuleSettings` helper.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import {
  getOwned,
  requireOwnedRow,
  principalUserId,
  requireRolePortable,
  requireSocietyMembership,
} from "./access";
import { authorizeApplicationIntake } from "./publicIntake";
import { findOwnedRow } from "./recordLookup";
import {
  assertValid,
  validateGrantInput,
  validateGrantReportInput,
  validateGrantTransactionInput,
} from "../recordValidation";
import { daysUntilDate, isPastDue } from "../dateOnly";

function isoNow() {
  return new Date().toISOString();
}


export async function listPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  return ctx.db
    .query("grants")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
}

export async function getPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  // Detail pages render a not-found state for null; see recordLookup.ts.
  return findOwnedRow(ctx, "grants", id);
}

export async function publicOpeningsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await ctx.db
    .query("grants")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  return rows.filter((grant) => grant.allowPublicApplications);
}

export async function applicationsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  return ctx.db
    .query("grantApplications")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
}

export async function transactionsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  return ctx.db
    .query("grantTransactions")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
}

export async function reportsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  return ctx.db
    .query("grantReports")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
}

export async function employeeLinksPortable(
  ctx: PortableQueryCtx,
  { societyId, grantId }: { societyId: string; grantId?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  if (grantId) {
    await getOwned(ctx, "grants", grantId, societyId);
    return await ctx.db
      .query("grantEmployeeLinks")
      .withIndex("by_grant", (q) => q.eq("grantId", grantId))
      .collect();
  }
  return await ctx.db
    .query("grantEmployeeLinks")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
}

export async function summaryPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [allGrants, reports, accounts, applications, ledger] = await Promise.all([
    ctx.db
      .query("grants")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
    ctx.db
      .query("grantReports")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
    ctx.db
      .query("financialAccounts")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
    ctx.db
      .query("grantApplications")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
    ctx.db
      .query("grantTransactions")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
  ]);

  const now = Date.now();
  // Archived grants stay in the ledger totals but leave the pipeline counts.
  const grants = allGrants.filter((grant) => !grant.archivedAtISO);
  const active = grants.filter((grant) => ["Awarded", "Active"].includes(grant.status));
  const linkedRestrictedBalance = active.reduce((sum, grant) => {
    if (!grant.linkedFinancialAccountId) return sum;
    const account = accounts.find((row) => row._id === grant.linkedFinancialAccountId);
    return sum + (account?.balanceCents ?? 0);
  }, 0);
  const spentCents = ledger
    .filter((row) => row.direction === "outflow")
    .reduce((sum, row) => sum + row.amountCents, 0);

  return {
    total: grants.length,
    archived: allGrants.length - grants.length,
    pipeline: grants.filter((grant) =>
      ["Prospecting", "Drafting", "Submitted"].includes(grant.status),
    ).length,
    active: active.length,
    awardedCents: active.reduce(
      (sum, grant) => sum + (grant.amountAwardedCents ?? 0),
      0,
    ),
    linkedRestrictedBalanceCents: linkedRestrictedBalance,
    pendingApplications: applications.filter((row) =>
      ["Submitted", "Reviewing", "Shortlisted"].includes(row.status),
    ).length,
    ledgerSpendCents: spentCents,
    overdueReports: reports.filter((report) => {
      if (report.status === "Submitted") return false;
      return isPastDue(report.dueAtISO, now);
    }).length,
    dueSoonReports: reports.filter((report) => {
      if (report.status === "Submitted") return false;
      const days = daysUntilDate(report.dueAtISO, now);
      return days != null && days >= 0 && days <= 30 && !isPastDue(report.dueAtISO, now);
    }).length,
  };
}

export async function upsertEmployeeLinkPortable(
  ctx: PortableMutationCtx,
  { id, societyId, grantId, employeeId, patch, actingUserId }: {
    id?: string;
    societyId: string;
    grantId: string;
    employeeId: string;
    patch?: Record<string, any>;
    actingUserId?: string;
  },
) {
  await requireSocietyMembership(ctx, societyId);
  await requireRolePortable(ctx, { actingUserId, societyId, required: "Director" });
  await Promise.all([
    getOwned(ctx, "grants", grantId, societyId),
    getOwned(ctx, "employees", employeeId, societyId),
  ]);
  const now = isoNow();
  if (id) {
    await getOwned(ctx, "grantEmployeeLinks", id, societyId);
    await ctx.db.patch(id, { ...(patch ?? {}), updatedAtISO: now });
    return id;
  }
  const existing = await ctx.db
    .query("grantEmployeeLinks")
    .withIndex("by_grant_employee", (q) => q.eq("grantId", grantId).eq("employeeId", employeeId))
    .first();
  if (existing) {
    await ctx.db.patch(existing._id, { ...(patch ?? {}), updatedAtISO: now });
    return existing._id;
  }
  return await ctx.db.insert("grantEmployeeLinks", {
    societyId,
    grantId,
    employeeId,
    status: patch?.status ?? "hired",
    source: patch?.source ?? "manual",
    role: patch?.role,
    fundedHoursPerWeek: patch?.fundedHoursPerWeek,
    fundedHourlyWageCents: patch?.fundedHourlyWageCents,
    startDate: patch?.startDate,
    endDate: patch?.endDate,
    notes: patch?.notes,
    createdAtISO: now,
    updatedAtISO: now,
  });
}

export async function removeEmployeeLinkPortable(
  ctx: PortableMutationCtx,
  { id, actingUserId }: { id: string; actingUserId?: string },
) {
  const link = await requireOwnedRow(ctx, "grantEmployeeLinks", id);
  const societyId = String(link.societyId);
  await requireRolePortable(ctx, { actingUserId, societyId, required: "Director" });
  await ctx.db.delete(id);
}

export async function submitApplicationPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    grantId?: string;
    memberId?: string;
    applicantName: string;
    organizationName?: string;
    email: string;
    phone?: string;
    amountRequestedCents?: number;
    projectTitle: string;
    projectSummary: string;
    proposedUseOfFunds?: string;
    expectedOutcomes?: string;
    source?: string;
  },
) {
  const { publicSubmission } = await authorizeApplicationIntake(ctx, args.societyId, "grants");
  if (publicSubmission && args.memberId) throw new Error("Public applicants cannot assign a workspace member identity.");
  if (args.grantId) {
    const grant = await getOwned(ctx, "grants", args.grantId, args.societyId);
    if (publicSubmission && !grant.allowPublicApplications) throw new Error("Public grant intake unavailable.");
  } else if (publicSubmission) {
    // The public form also accepts a general application, but it is available
    // only while at least one opportunity is explicitly open to the public.
    const opportunities = await ctx.db.query("grants").withIndex("by_society", q => q.eq("societyId", args.societyId)).collect();
    if (!opportunities.some(grant => grant.allowPublicApplications)) throw new Error("Public grant intake unavailable.");
  }
  if (args.memberId) await getOwned(ctx, "members", args.memberId, args.societyId);
  return await ctx.db.insert("grantApplications", {
    ...args,
    source: publicSubmission ? "public" : args.source ?? "public",
    status: "Submitted",
    submittedAtISO: isoNow(),
  });
}

export async function reviewApplicationPortable(
  ctx: PortableMutationCtx,
  { id, status, notes, actingUserId }: { id: string; status: string; notes?: string; actingUserId?: string },
) {
  const application = await requireOwnedRow(ctx, "grantApplications", id);
  const societyId = String(application.societyId);
  await requireRolePortable(ctx, {
    actingUserId,
    societyId,
    required: "Director",
  });
  if (application.status === "Converted" && status !== "Converted") {
    throw new Error("This application was already converted into a grant. Archive the grant instead of declining the application.");
  }
  await ctx.db.patch(id, {
    status,
    // Leave existing reviewer notes alone when this transition adds none.
    ...(notes !== undefined ? { notes } : {}),
    reviewedAtISO: isoNow(),
    reviewedByUserId: await principalUserId(ctx, societyId),
  });
}

export async function convertApplicationPortable(
  ctx: PortableMutationCtx,
  { id, funder, program, actingUserId }: { id: string; funder: string; program?: string; actingUserId?: string },
) {
  const application = await requireOwnedRow(ctx, "grantApplications", id);
  const societyId = String(application.societyId);
  await requireRolePortable(ctx, {
    actingUserId,
    societyId,
    required: "Director",
  });

  const grantId =
    application.linkedGrantId ??
    (await ctx.db.insert("grants", {
      societyId,
      title: application.projectTitle,
      funder,
      program,
      status: "Drafting",
      amountRequestedCents: application.amountRequestedCents,
      restrictedPurpose: application.proposedUseOfFunds,
      notes: application.projectSummary,
      createdAtISO: isoNow(),
    }));

  await ctx.db.patch(id, {
    linkedGrantId: grantId,
    status: "Converted",
    reviewedAtISO: isoNow(),
    reviewedByUserId: await principalUserId(ctx, societyId),
  });

  return grantId;
}

export async function upsertGrantPortable(ctx: PortableMutationCtx, args: Record<string, any>) {
  await requireSocietyMembership(ctx, args.societyId);
  await requireRolePortable(ctx, {
    actingUserId: args.actingUserId,
    societyId: args.societyId,
    required: "Director",
  });
  const { id, actingUserId, ...rest } = args;
  void actingUserId;
  assertValid(validateGrantInput(rest, { partial: Boolean(id) }));
  if (typeof rest.title === "string") rest.title = rest.title.trim();
  if (typeof rest.funder === "string") rest.funder = rest.funder.trim();
  await Promise.all([
    id ? getOwned(ctx, "grants", id, args.societyId) : Promise.resolve(),
    args.committeeId ? getOwned(ctx, "committees", args.committeeId, args.societyId) : Promise.resolve(),
    args.boardOwnerUserId ? getOwned(ctx, "users", args.boardOwnerUserId, args.societyId) : Promise.resolve(),
    args.linkedFinancialAccountId
      ? getOwned(ctx, "financialAccounts", args.linkedFinancialAccountId, args.societyId)
      : Promise.resolve(),
    ...((args.sourceDocumentIds ?? []) as string[]).map((documentId) =>
      getOwned(ctx, "documents", documentId, args.societyId)),
  ]);
  const now = isoNow();
  if (id) {
    await ctx.db.patch(id, { ...rest, updatedAtISO: now });
    return id;
  }
  return await ctx.db.insert("grants", {
    ...rest,
    createdAtISO: now,
    updatedAtISO: now,
  });
}

export async function importGcosProjectSnapshotPortable(
  ctx: PortableMutationCtx,
  { societyId, normalizedGrant, snapshot, actingUserId }: {
    societyId: string;
    normalizedGrant: any;
    snapshot?: any;
    actingUserId?: string;
  },
) {
  await requireRolePortable(ctx, {
    actingUserId,
    societyId,
    required: "Director",
  });
  await requireSocietyMembership(ctx, societyId);

  const now = isoNow();
  const sourceExternalIds = Array.isArray(normalizedGrant?.sourceExternalIds)
    ? normalizedGrant.sourceExternalIds.filter((value: unknown): value is string => typeof value === "string" && value.length > 0)
    : [];
  const existing = sourceExternalIds.length
    ? (await ctx.db
      .query("grants")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect())
      .find((grant: Record<string, any>) => (grant.sourceExternalIds ?? []).some((id: string) => sourceExternalIds.includes(id)))
    : undefined;

  const payload = {
    societyId,
    title: String(normalizedGrant?.title ?? "GCOS project"),
    funder: String(normalizedGrant?.funder ?? "Employment and Social Development Canada"),
    program: typeof normalizedGrant?.program === "string" ? normalizedGrant.program : undefined,
    status: String(normalizedGrant?.status ?? "Submitted"),
    opportunityType: "Government",
    opportunityUrl: typeof normalizedGrant?.opportunityUrl === "string" ? normalizedGrant.opportunityUrl : undefined,
    confirmationCode: typeof normalizedGrant?.confirmationCode === "string" ? normalizedGrant.confirmationCode : undefined,
    amountRequestedCents: typeof normalizedGrant?.amountRequestedCents === "number" ? normalizedGrant.amountRequestedCents : undefined,
    amountAwardedCents: typeof normalizedGrant?.amountAwardedCents === "number" ? normalizedGrant.amountAwardedCents : undefined,
    startDate: typeof normalizedGrant?.startDate === "string" ? normalizedGrant.startDate : undefined,
    endDate: typeof normalizedGrant?.endDate === "string" ? normalizedGrant.endDate : undefined,
    sourceImportedAtISO: now,
    sourceFileCount: Number(snapshot?.agreement?.downloadedAgreementPdfs?.downloadedCount ?? 0),
    sourceExternalIds,
    confidence: "browser-snapshot",
    sensitivity: "contains-government-funding-records",
    riskFlags: ["Review imported GCOS data before relying on deadlines or amounts."],
    keyFacts: Array.isArray(normalizedGrant?.keyFacts) ? normalizedGrant.keyFacts.filter((value: unknown) => typeof value === "string") : undefined,
    requirements: Array.isArray(normalizedGrant?.requirements) ? normalizedGrant.requirements : undefined,
    timelineEvents: Array.isArray(normalizedGrant?.timelineEvents) ? normalizedGrant.timelineEvents : undefined,
    complianceFlags: Array.isArray(normalizedGrant?.complianceFlags) ? normalizedGrant.complianceFlags : undefined,
    useOfFunds: Array.isArray(normalizedGrant?.useOfFunds) ? normalizedGrant.useOfFunds : undefined,
    nextSteps: Array.isArray(normalizedGrant?.nextSteps) ? normalizedGrant.nextSteps : undefined,
    nextAction: typeof normalizedGrant?.nextAction === "string" ? normalizedGrant.nextAction : undefined,
    nextReportDueAtISO: typeof normalizedGrant?.nextReportDueAtISO === "string" ? normalizedGrant.nextReportDueAtISO : undefined,
    sourceNotes: typeof normalizedGrant?.sourceNotes === "string" ? normalizedGrant.sourceNotes : undefined,
    notes: `Imported from GCOS at ${now}. Sensitive employee and banking fields were not imported.`,
  };

  if (existing) {
    await ctx.db.patch(existing._id, {
      ...payload,
      updatedAtISO: now,
    });
    return { grantId: existing._id, created: false, sourceExternalIds };
  }

  const grantId = await ctx.db.insert("grants", {
    ...payload,
    createdAtISO: now,
    updatedAtISO: now,
  });
  return { grantId, created: true, sourceExternalIds };
}

/**
 * Everything that references one grant. Ledger links (grant transactions,
 * posted journal lines, restricted funds) are financial history: they block a
 * hard delete, and the grant should be archived instead. Reports, employee
 * links and application back-links are workflow data owned by the grant.
 */
async function collectGrantLinks(ctx: PortableQueryCtx, grantId: string, societyId: string) {
  const [reports, ledger, journalLines, fundRestrictions, applications, employeeLinks] = await Promise.all([
    ctx.db.query("grantReports").withIndex("by_grant", (q) => q.eq("grantId", grantId)).collect(),
    ctx.db.query("grantTransactions").withIndex("by_grant", (q) => q.eq("grantId", grantId)).collect(),
    ctx.db.query("journalLines").withIndex("by_grant", (q) => q.eq("grantId", grantId)).collect(),
    ctx.db.query("fundRestrictions").withIndex("by_grant", (q) => q.eq("linkedGrantId", grantId)).collect(),
    ctx.db.query("grantApplications").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("grantEmployeeLinks").withIndex("by_grant", (q) => q.eq("grantId", grantId)).collect(),
  ]);
  return {
    reports: reports.filter((row: any) => String(row.societyId ?? societyId) === societyId),
    ledger: ledger.filter((row: any) => String(row.societyId ?? societyId) === societyId),
    journalLines: journalLines.filter((row: any) => String(row.societyId ?? societyId) === societyId),
    fundRestrictions: fundRestrictions.filter((row: any) => String(row.societyId ?? societyId) === societyId),
    applications: applications.filter((row: any) => String(row.linkedGrantId ?? "") === grantId || String(row.grantId ?? "") === grantId),
    employeeLinks: employeeLinks.filter((row: any) => String(row.societyId ?? societyId) === societyId),
  };
}

function ledgerBlockers(links: Awaited<ReturnType<typeof collectGrantLinks>>): string[] {
  const parts: string[] = [];
  const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  if (links.ledger.length) parts.push(plural(links.ledger.length, "restricted-fund ledger entry", "restricted-fund ledger entries"));
  if (links.journalLines.length) parts.push(plural(links.journalLines.length, "journal line"));
  if (links.fundRestrictions.length) {
    parts.push(`restricted fund ${links.fundRestrictions.map((row: any) => `"${row.name}"`).join(", ")}`);
  }
  return parts;
}

/** What deleting a grant would touch, for the confirmation dialog. */
export async function deletionImpactPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const grant = await findOwnedRow(ctx, "grants", id);
  if (!grant) return null;
  const societyId = String(grant.societyId);
  const links = await collectGrantLinks(ctx, id, societyId);
  const blockers = ledgerBlockers(links);
  return {
    grantId: id,
    title: grant.title,
    archived: Boolean(grant.archivedAtISO),
    reports: links.reports.map((row: any) => ({ _id: row._id, title: row.title, status: row.status })),
    ledgerTransactionCount: links.ledger.length,
    ledgerAmountCents: links.ledger.reduce((sum: number, row: any) => sum + (Number(row.amountCents) || 0), 0),
    journalLineCount: links.journalLines.length,
    fundRestrictions: links.fundRestrictions.map((row: any) => ({ _id: row._id, name: row.name, status: row.status })),
    applicationCount: links.applications.length,
    employeeLinkCount: links.employeeLinks.length,
    canHardDelete: blockers.length === 0,
    blockers,
  };
}

/** Archive (or restore) a grant: hidden from the pipeline, history kept. */
export async function setArchivedPortable(
  ctx: PortableMutationCtx,
  { id, archived, reason, actingUserId }: { id: string; archived: boolean; reason?: string; actingUserId?: string },
) {
  const grant = await requireOwnedRow(ctx, "grants", id);
  const societyId = String(grant.societyId);
  await requireRolePortable(ctx, { actingUserId, societyId, required: "Director" });
  const now = isoNow();
  await ctx.db.patch(id, archived
    ? { archivedAtISO: now, archivedReason: reason?.trim() || undefined, updatedAtISO: now }
    : { archivedAtISO: undefined, archivedReason: undefined, updatedAtISO: now });
  return id;
}

export async function removeGrantPortable(
  ctx: PortableMutationCtx,
  { id, actingUserId }: { id: string; actingUserId?: string },
) {
  const grant = await requireOwnedRow(ctx, "grants", id);
  const societyId = String(grant.societyId);
  await requireRolePortable(ctx, {
    actingUserId,
    societyId,
    required: "Director",
  });
  const links = await collectGrantLinks(ctx, id, societyId);
  const blockers = ledgerBlockers(links);
  if (blockers.length) {
    throw new Error(
      `"${grant.title}" cannot be deleted while ${blockers.join(", ")} reference it. Archive the grant instead to keep the financial history.`,
    );
  }
  for (const report of links.reports) await ctx.db.delete(report._id);
  for (const link of links.employeeLinks) await ctx.db.delete(link._id);
  for (const application of links.applications) {
    if (String(application.linkedGrantId ?? "") === id) await ctx.db.patch(application._id, { linkedGrantId: undefined });
    if (String(application.grantId ?? "") === id) await ctx.db.patch(application._id, { grantId: undefined });
  }
  await ctx.db.delete(id);
  return { deletedReports: links.reports.length, deletedEmployeeLinks: links.employeeLinks.length, unlinkedApplications: links.applications.length };
}

export async function upsertReportPortable(ctx: PortableMutationCtx, args: Record<string, any>) {
  await requireSocietyMembership(ctx, args.societyId);
  await requireRolePortable(ctx, {
    actingUserId: args.actingUserId,
    societyId: args.societyId,
    required: "Director",
  });
  const { id, actingUserId, ...rest } = args;
  void actingUserId;
  assertValid(validateGrantReportInput(rest));
  await Promise.all([
    getOwned(ctx, "grants", args.grantId, args.societyId),
    id ? getOwned(ctx, "grantReports", id, args.societyId) : Promise.resolve(),
    args.documentId ? getOwned(ctx, "documents", args.documentId, args.societyId) : Promise.resolve(),
    args.submittedByUserId
      ? getOwned(ctx, "users", args.submittedByUserId, args.societyId)
      : Promise.resolve(),
  ]);
  if ("submittedByUserId" in rest) {
    rest.submittedByUserId = await principalUserId(ctx, args.societyId);
  }
  if (id) {
    await ctx.db.patch(id, rest);
    return id;
  }
  return await ctx.db.insert("grantReports", rest);
}

export async function removeReportPortable(
  ctx: PortableMutationCtx,
  { id, actingUserId }: { id: string; actingUserId?: string },
) {
  const report = await requireOwnedRow(ctx, "grantReports", id);
  const societyId = String(report.societyId);
  await requireRolePortable(ctx, {
    actingUserId,
    societyId,
    required: "Director",
  });
  await ctx.db.delete(id);
}

export async function upsertTransactionPortable(ctx: PortableMutationCtx, args: Record<string, any>) {
  await requireSocietyMembership(ctx, args.societyId);
  await requireRolePortable(ctx, {
    actingUserId: args.actingUserId,
    societyId: args.societyId,
    required: "Director",
  });
  const { id, actingUserId, ...rest } = args;
  void actingUserId;
  assertValid(validateGrantTransactionInput(rest));
  await Promise.all([
    getOwned(ctx, "grants", args.grantId, args.societyId),
    id ? getOwned(ctx, "grantTransactions", id, args.societyId) : Promise.resolve(),
    args.financialTransactionId
      ? getOwned(ctx, "financialTransactions", args.financialTransactionId, args.societyId)
      : Promise.resolve(),
    args.documentId ? getOwned(ctx, "documents", args.documentId, args.societyId) : Promise.resolve(),
  ]);
  if (id) {
    await ctx.db.patch(id, rest);
    return id;
  }
  return await ctx.db.insert("grantTransactions", rest);
}

export async function removeTransactionPortable(
  ctx: PortableMutationCtx,
  { id, actingUserId }: { id: string; actingUserId?: string },
) {
  const row = await requireOwnedRow(ctx, "grantTransactions", id);
  const societyId = String(row.societyId);
  await requireRolePortable(ctx, {
    actingUserId,
    societyId,
    required: "Director",
  });
  await ctx.db.delete(id);
}

/**
 * The grants a bank transaction is recorded against (its entries in each
 * grant's restricted ledger), for the transaction panel's "Grant" section.
 */
export type GrantTransactionLink = { _id: string; grantId: string; grantTitle: string; direction: string; amountCents: number; date: string };

export async function linksForTransactionPortable(ctx: PortableQueryCtx, { id }: { id: string }): Promise<GrantTransactionLink[]> {
  const txn = await ctx.db.get(id, "financialTransactions");
  if (!txn) return [];
  const societyId = String(txn.societyId);
  await requireSocietyMembership(ctx, societyId);
  const entries = (await ctx.db.query("grantTransactions").withIndex("by_financial_transaction", (q) => q.eq("financialTransactionId", id)).take(20))
    .filter((entry) => String(entry.societyId) === societyId);
  const links: GrantTransactionLink[] = [];
  for (const entry of entries) {
    const grant = await ctx.db.get(String(entry.grantId), "grants");
    if (!grant || String(grant.societyId) !== societyId) continue;
    links.push({
      _id: String(entry._id),
      grantId: String(grant._id),
      grantTitle: String(grant.title ?? "Grant"),
      direction: String(entry.direction),
      amountCents: Number(entry.amountCents),
      date: String(entry.date),
    });
  }
  return links;
}
