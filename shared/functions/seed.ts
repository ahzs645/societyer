/**
 * PORTABLE FUNCTIONS: the demo-society seeder (run / reset).
 *
 * Seeds the demo society "Riverside Community Society" and its full demo
 * dataset, or wipes everything. Reads/writes exclusively through the portable
 * `ctx.db` contract, so each handler runs unchanged on hosted Convex, the local
 * Dexie runtime, and the convex-test oracle.
 *
 * The maintenance-token gate (`assertMaintenanceToken`, which reads process.env)
 * stays on the Convex side (convex/seed.ts) and runs before the portable body.
 */

import type { PortableMutationCtx } from "../portable/ctx";
import { riversideGamingProgramStatement } from "../programStatement";
import { syncMotionsForMinutes } from "./minutes";
import { invalidateLedgerCaches } from "./ledgerWriter";
import { syncAgreementDeadlines } from "./agreements";
import { addDaysIso } from "../agreements";
import { todayDateOnly } from "../dateOnly";
import { buildDemoBankFeed, type DemoFeedAccountKey } from "../demoData/bankFeed";
import { demoSubAccountRows } from "../demoData/chartOfAccounts";
import { DEMO_CATEGORY_ACCOUNTS, DEMO_DELETED_DRAFT, DEMO_LEDGER_ACCOUNTS, buildDemoJournal, demoBalancesAt, demoBooksSettings, demoFiscalPeriods, type DemoLedgerKey } from "../demoData/journals";
import { buildDemoDuesPayments, buildDemoMembers, demoRenewalState } from "../demoData/members";
import { addDays, createRng, demoAsOfDate } from "../demoData/prng";
import { DEMO_BUDGET_PLAN, DEMO_DEADLINES, DEMO_DOCUMENTS, DEMO_TASKS, fiscalYearEndLabel } from "../demoData/work";
import {
  applyDemoFinanceWorkflows,
  demoExpenseApprovalRules,
  demoExpenseClaimPolicy,
  demoExpenseReports,
  demoTransactionRules,
  type DemoFinancePerson,
} from "../demoData/financeWorkflows";
import { applyDemoLinesAndTags, demoFinanceTagGroups, demoFinanceTags } from "../demoData/booksTags";
import { invoiceDemoRows, type DemoInvoiceMember, type DemoInvoiceMemberKey } from "../demoData/invoicing";
import { billDemoRows } from "../demoData/bills";
import { demoBankAccountProfiles, demoPettyCashAccount, demoReceiptInbox, demoSpendBudgetClaims, demoSpendBudgets } from "../demoData/banking";
import { invoiceLedgerDemoRows } from "../demoData/invoiceLedger";
import { businessRegisterDemoRows } from "../demoData/businessRegisters";
import { syncRegisterDeadlines } from "./businessRegisters";
import { CORPORATION_DEMO_KEYS, CORPORATION_DEMO_TABLE_ORDER, buildCorporationDemo, insertCorporationDemo } from "../demoData/corporations";

// Seed the demo society "Riverside Community Society".
// Idempotent-ish: if a society already exists, it wipes everything first.
export async function runPortable(ctx: PortableMutationCtx): Promise<{ societyId: string }> {
  await wipe(ctx);

  const societyId = await ctx.db.insert("societies", {
    name: "Riverside Community Society",
    incorporationNumber: "S-0098142",
    incorporationDate: "2011-03-18",
    fiscalYearEnd: "03-31",
    jurisdictionCode: "CA-BC",
    isCharity: true,
    isMemberFunded: false,
    registeredOfficeAddress: "2187 Commercial Drive, Vancouver, BC V5N 4B3",
    mailingAddress: "PO Box 4421 Stn Terminal, Vancouver, BC V6B 3Z7",
    purposes:
      "To operate a community space that supports arts programming, food security initiatives and youth mentorship in East Vancouver.",
    demoMode: true,
    privacyOfficerName: "Amara Okonkwo",
    privacyOfficerEmail: "privacy@riversidecs.ca",
    privacyProgramStatus: "Documented",
    privacyProgramReviewedAtISO: "2026-04-21",
    privacyProgramNotes: "Demo privacy program includes a PIPA policy, complaint process, privacy officer contact, and annual training.",
    privacyProgramReview: {
      policiesReviewed: "PIPA privacy policy, complaint process, access and correction procedure",
      versionOrEffectiveDate: "Adopted by the board 2026-03",
      maintainedAt: "Societyer Documents: PIPA privacy policy",
      reviewedOn: "2026-04-21",
      reviewedAtISO: "2026-04-21T17:00:00.000Z",
      reviewedByName: "Amara Okonkwo",
    },
    memberDataAccessStatus: "Society-controlled",
    memberDataGapDocumented: false,
    memberDataAccessReviewedAtISO: "2026-04-21",
    memberDataAccessNotes: "Demo society maintains its member register directly in Societyer.",
    boardCadence: "Monthly",
    boardCadenceDayOfWeek: "Thursday",
    boardCadenceTime: "19:00",
    boardCadenceNotes: "Fourth Thursday of each month, except July & August.",
    updatedAt: Date.now(),
  });

  // Members
  const memberData = [
    ["Elena", "Vasquez", "Regular", true],
    ["Jordan", "Nakamura", "Regular", true],
    ["Priya", "Shah", "Regular", true],
    ["Theo", "Lafontaine", "Regular", true],
    ["Amara", "Okonkwo", "Regular", true],
    ["Dmitri", "Petrov", "Regular", true],
    ["Wei", "Chen", "Regular", true],
    ["Hannah", "Goldberg", "Regular", true],
    ["Samuel", "Ahmadi", "Regular", true],
    ["Fatima", "Al-Rashid", "Regular", true],
    ["Liam", "O'Sullivan", "Student", true],
    ["Nadia", "Volkov", "Student", true],
    ["Kai", "Tanaka", "Honorary", false],
    ["Rosa", "Martinez", "Regular", true],
    ["Oliver", "Kim", "Regular", true],
  ] as const;
  const memberIds: Record<string, any> = {};
  // The demo's "today" for generated activity; history before it is fixed.
  const demoAsOf = demoAsOfDate("2026-04-21", todayDateOnly());
  const namedMemberRows: Array<{ firstName: string; lastName: string; membershipClass: string; status: string; joinedAt: string }> = [];
  for (const [first, last, klass, voting] of memberData) {
    const joinedAt = deterministicPastDate(`seed-member:${first} ${last}`, demoAsOf, 4);
    const id = await ctx.db.insert("members", {
      societyId,
      firstName: first,
      lastName: last,
      email: `${first.toLowerCase()}.${last.toLowerCase().replace(/\W/g, "")}@example.ca`,
      membershipClass: klass,
      status: "Active",
      joinedAt,
      votingRights: voting,
    });
    memberIds[`${first} ${last}`] = id;
    namedMemberRows.push({ firstName: first, lastName: last, membershipClass: klass, status: "Active", joinedAt });
  }
  // The rest of the register: deterministic fictional members with varied
  // classes, join dates, departures and renewal states.
  const generatedMembers = buildDemoMembers({
    count: 75,
    asOf: demoAsOf,
    excludeNames: memberData.map(([first, last]) => `${first} ${last}`),
  });
  const generatedMemberIds = new Map<string, any>();
  for (const seed of generatedMembers) {
    const id = await ctx.db.insert("members", {
      societyId,
      firstName: seed.firstName,
      lastName: seed.lastName,
      email: `${seed.firstName}.${seed.lastName}`.toLowerCase().replace(/[^a-z.]+/g, "") + "@example.ca",
      membershipClass: seed.membershipClass,
      status: seed.status,
      joinedAt: seed.joinedAt,
      leftAt: seed.leftAt,
      votingRights: seed.votingRights,
      notes: seed.notes,
    });
    generatedMemberIds.set(seed.key, id);
  }

  // Directors
  const dirData = [
    ["Elena", "Vasquez", "President", true, "2024-06-15"],
    ["Jordan", "Nakamura", "Vice President", true, "2024-06-15"],
    ["Priya", "Shah", "Treasurer", true, "2024-06-15"],
    ["Theo", "Lafontaine", "Secretary", false, "2024-06-15"],
    ["Amara", "Okonkwo", "Director", true, "2023-06-10"],
    ["Dmitri", "Petrov", "Director", true, "2025-06-20"],
    ["Wei", "Chen", "Director", true, "2025-06-20"],
  ] as const;
  const directorIds: Record<string, any> = {};
  for (const [first, last, position, bcRes, start] of dirData) {
    const id = await ctx.db.insert("directors", {
      societyId,
      memberId: memberIds[`${first} ${last}`],
      firstName: first,
      lastName: last,
      email: `${first.toLowerCase()}@riversidecs.ca`,
      position,
      isBCResident: bcRes,
      termStart: start,
      // Mirrors a verified consent in the register below; Theo's is a
      // pre-register mark, Wei's consent awaits review.
      consentOnFile: first !== "Wei",
      status: "Active",
    });
    directorIds[`${first} ${last}`] = id;
  }

  // Meetings — past AGM + past board meeting + upcoming AGM + upcoming board
  const lastAgm = await ctx.db.insert("meetings", {
    societyId,
    type: "AGM",
    title: "2025 Annual General Meeting",
    scheduledAt: "2025-09-14T18:00:00-07:00",
    location: "Riverside Community Hall, 2187 Commercial Dr",
    electronic: false,
    noticeSentAt: "2025-08-24",
    quorumRequired: 3,
    status: "Held",
    attendeeIds: Object.values(directorIds).map(String),
  });

  // Agenda is stored relationally in agendas/agendaItems (the single source of
  // truth). Seed an agenda + ordered items for the past AGM.
  {
    const agendaItemTitles = [
      "Call to order & quorum",
      "Approval of 2024 AGM minutes",
      "President's report",
      "Treasurer's report & 2024–25 financial statements",
      "Appointment of reviewer",
      "Election of directors",
      "Special resolution: bylaw amendment (article 14)",
      "New business",
      "Adjournment",
    ];
    const nowISO = new Date().toISOString();
    const lastAgmAgendaId = await ctx.db.insert("agendas", {
      societyId,
      meetingId: lastAgm,
      title: "2025 Annual General Meeting agenda",
      status: "Draft",
      createdAtISO: nowISO,
      updatedAtISO: nowISO,
    });
    for (let order = 0; order < agendaItemTitles.length; order += 1) {
      const title = agendaItemTitles[order];
      await ctx.db.insert("agendaItems", {
        societyId,
        agendaId: lastAgmAgendaId,
        order,
        type: inferSeedAgendaItemType(title),
        title,
        depth: 0,
        createdAtISO: nowISO,
      });
    }
  }

  await ctx.db.insert("minutes", {
    societyId,
    meetingId: lastAgm,
    heldAt: "2025-09-14T18:00:00-07:00",
    attendees: dirData.map(([f, l]) => `${f} ${l}`).concat(["Hannah Goldberg", "Samuel Ahmadi", "Fatima Al-Rashid"]),
    absent: ["Rosa Martinez"],
    quorumMet: true,
    discussion:
      "President Vasquez opened the meeting at 18:02 and confirmed quorum. The 2024 AGM minutes were circulated in advance. Treasurer Shah walked through the 2024–25 financial statements, noting a 12% increase in program revenue and a modest operating surplus. The board discussed the arts programming renewal and the proposed amendment to article 14 of the bylaws regarding electronic participation in general meetings.",
    motions: [
      {
        text: "Motion to approve the 2024 AGM minutes as circulated.",
        movedBy: "Jordan Nakamura",
        secondedBy: "Amara Okonkwo",
        outcome: "Carried",
        votesFor: 9,
        votesAgainst: 0,
        abstentions: 1,
      },
      {
        text: "Motion to accept the 2024–25 financial statements as presented.",
        movedBy: "Priya Shah",
        secondedBy: "Theo Lafontaine",
        outcome: "Carried",
        votesFor: 10,
        votesAgainst: 0,
        abstentions: 0,
      },
      {
        text: "Special resolution: amend article 14 of the bylaws to permit fully electronic general meetings.",
        movedBy: "Elena Vasquez",
        secondedBy: "Wei Chen",
        outcome: "Carried",
        votesFor: 9,
        votesAgainst: 1,
        abstentions: 0,
      },
    ],
    decisions: [
      "2024 AGM minutes approved.",
      "2024–25 financial statements accepted.",
      "Article 14 bylaw amendment passed by special resolution.",
    ],
    actionItems: [
      {
        text: "File annual report and bylaw amendment via Societies Online within 30 days.",
        assignee: "Theo Lafontaine",
        dueDate: "2025-10-14",
        done: true,
      },
      {
        text: "Publish updated bylaws on society website.",
        assignee: "Amara Okonkwo",
        dueDate: "2025-10-01",
        done: true,
      },
      {
        text: "Open call for new programs committee volunteers.",
        assignee: "Jordan Nakamura",
        dueDate: "2025-11-15",
        done: false,
      },
    ],
    approvedAt: "2025-10-08",
  });

  const boardMeeting = await ctx.db.insert("meetings", {
    societyId,
    type: "Board",
    title: "Q4 board meeting",
    scheduledAt: "2026-01-22T19:00:00-08:00",
    location: "Zoom",
    electronic: true,
    noticeSentAt: "2026-01-12",
    quorumRequired: 4,
    status: "Held",
    attendeeIds: Object.values(directorIds).map(String),
  });

  await ctx.db.insert("minutes", {
    societyId,
    meetingId: boardMeeting,
    heldAt: "2026-01-22T19:00:00-08:00",
    attendees: dirData.map(([f, l]) => `${f} ${l}`),
    absent: [],
    quorumMet: true,
    discussion:
      "Board reviewed Q3 financials, programs pipeline for spring 2026, and a draft conflict-of-interest disclosure from director Petrov relating to a potential vendor contract with Petrov Print Co.",
    motions: [
      {
        text: "Motion to accept Q3 financial update.",
        movedBy: "Priya Shah",
        secondedBy: "Elena Vasquez",
        outcome: "Carried",
        votesFor: 6,
        votesAgainst: 0,
        abstentions: 0,
      },
      {
        text: "Motion to proceed with print vendor RFP excluding Petrov Print Co.",
        movedBy: "Jordan Nakamura",
        secondedBy: "Wei Chen",
        outcome: "Carried",
        votesFor: 5,
        votesAgainst: 0,
        abstentions: 1,
      },
    ],
    decisions: [
      "Q3 financials accepted.",
      "Petrov Print Co. excluded from print RFP due to disclosed conflict.",
    ],
    actionItems: [
      {
        text: "Issue print RFP to three qualified vendors.",
        assignee: "Jordan Nakamura",
        dueDate: "2026-02-15",
        done: false,
      },
      {
        text: "Draft Q4 fundraising plan.",
        assignee: "Amara Okonkwo",
        dueDate: "2026-03-01",
        done: false,
      },
    ],
  });

  await ctx.db.insert("meetings", {
    societyId,
    type: "Board",
    title: "Spring planning board meeting",
    scheduledAt: "2026-04-28T19:00:00-07:00",
    location: "Zoom",
    electronic: true,
    quorumRequired: 4,
    status: "Scheduled",
    attendeeIds: [],
  });

  await ctx.db.insert("meetings", {
    societyId,
    type: "AGM",
    title: "2026 Annual General Meeting",
    scheduledAt: "2026-09-20T18:00:00-07:00",
    location: "Riverside Community Hall, 2187 Commercial Dr",
    electronic: false,
    quorumRequired: 3,
    status: "Scheduled",
    attendeeIds: [],
  });

  // Filings
  await ctx.db.insert("filings", {
    societyId,
    kind: "AnnualReport",
    periodLabel: "2025 AGM",
    dueDate: "2025-10-14",
    filedAt: "2025-10-03",
    confirmationNumber: "BC-AR-208841",
    feePaidCents: 4000,
    status: "Filed",
  });
  await ctx.db.insert("filings", {
    societyId,
    kind: "BylawAmendment",
    periodLabel: "Article 14 e-meeting",
    dueDate: "2025-10-14",
    filedAt: "2025-10-03",
    confirmationNumber: "BC-BA-991203",
    feePaidCents: 5000,
    status: "Filed",
  });
  await ctx.db.insert("filings", {
    societyId,
    kind: "T3010",
    periodLabel: "FY 2024-25 charity return",
    dueDate: "2025-09-30",
    filedAt: "2025-08-22",
    confirmationNumber: "CRA-T3010-778142",
    status: "Filed",
  });
  await ctx.db.insert("filings", {
    societyId,
    kind: "T4",
    periodLabel: "2025 payroll slips",
    dueDate: "2026-02-28",
    filedAt: "2026-02-19",
    status: "Filed",
  });
  await ctx.db.insert("filings", {
    societyId,
    kind: "AnnualReport",
    periodLabel: "2026 AGM",
    dueDate: "2026-10-20",
    status: "Upcoming",
  });
  await ctx.db.insert("filings", {
    societyId,
    kind: "T3010",
    periodLabel: "FY 2025-26 charity return",
    dueDate: "2026-09-30",
    status: "Upcoming",
  });
  await ctx.db.insert("filings", {
    societyId,
    kind: "GSTHST",
    periodLabel: "Q1 2026",
    dueDate: "2026-04-30",
    status: "Upcoming",
  });
  await ctx.db.insert("filings", {
    societyId,
    kind: "ChangeOfDirectors",
    periodLabel: "Petrov & Chen appointments",
    dueDate: "2025-07-20",
    filedAt: "2025-07-10",
    status: "Filed",
  });

  // Deadlines
  const today = new Date();
  const plusDays = (n: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + n);
    return d.toISOString().slice(0, 10);
  };
  await ctx.db.insert("deadlines", {
    societyId,
    title: "Send AGM notice (14–60 days before AGM)",
    description: "Deliver notice to all voting members with date, time, location, and text of any special resolutions.",
    dueDate: plusDays(30),
    category: "Governance",
    done: false,
    recurrence: "Annual",
  });
  await ctx.db.insert("deadlines", {
    societyId,
    title: "Confirm at least 1 BC-resident director",
    dueDate: plusDays(7),
    category: "Governance",
    done: false,
    recurrence: "Annual",
  });
  await ctx.db.insert("deadlines", {
    societyId,
    title: "Review PIPA privacy policy",
    dueDate: plusDays(60),
    category: "Privacy",
    done: false,
    recurrence: "Annual",
  });
  await ctx.db.insert("deadlines", {
    societyId,
    title: "File GST/HST Q1 2026 return",
    dueDate: "2026-04-30",
    category: "Tax",
    done: false,
    recurrence: "Quarterly",
  });
  for (const seed of DEMO_DEADLINES) {
    await ctx.db.insert("deadlines", {
      societyId,
      title: seed.title,
      description: seed.description,
      dueDate: addDays(demoAsOf, seed.dueInDays),
      category: seed.category,
      status: seed.done ? "complete" : "open",
      done: seed.done,
      recurrence: seed.recurrence ?? "None",
    });
  }

  // Documents
  const constitutionId = await ctx.db.insert("documents", {
    societyId,
    title: "Constitution",
    category: "Constitution",
    fileName: "constitution.pdf",
    mimeType: "application/pdf",
    retentionYears: 99,
    createdAtISO: "2011-03-18T00:00:00Z",
    flaggedForDeletion: false,
    tags: ["governance", "incorporation"],
  });
  const bylawsId = await ctx.db.insert("documents", {
    societyId,
    title: "Bylaws (v3, effective 2025-10-03)",
    category: "Bylaws",
    fileName: "bylaws-v3.pdf",
    mimeType: "application/pdf",
    retentionYears: 99,
    createdAtISO: "2025-10-03T00:00:00Z",
    flaggedForDeletion: false,
    tags: ["governance", "current"],
  });
  const privacyId = await ctx.db.insert("documents", {
    societyId,
    title: "PIPA privacy policy",
    category: "Policy",
    fileName: "privacy-policy.pdf",
    mimeType: "application/pdf",
    retentionYears: 10,
    createdAtISO: "2024-02-11T00:00:00Z",
    flaggedForDeletion: false,
    tags: ["privacy", "PIPA"],
  });
  const tenancyId = await ctx.db.insert("documents", {
    societyId,
    title: "Community hall tenancy agreement",
    category: "Agreement",
    fileName: "community-hall-tenancy-agreement.pdf",
    mimeType: "application/pdf",
    retentionYears: 10,
    reviewStatus: "approved",
    createdAtISO: "2025-03-01T00:00:00Z",
    flaggedForDeletion: false,
    tags: ["agreement", "tenancy", "facility"],
  });
  const presentationId = await ctx.db.insert("documents", {
    societyId,
    title: "2025 society needs presentation",
    category: "Other",
    fileName: "2025-society-needs-presentation.pdf",
    mimeType: "application/pdf",
    retentionYears: 10,
    createdAtISO: "2025-09-14T21:00:00Z",
    flaggedForDeletion: false,
    tags: ["commitment", "tenancy", "AGM-2025"],
  });
  await ctx.db.insert("documents", {
    societyId,
    title: "2024-25 Financial statements",
    category: "FinancialStatement",
    fileName: "fs-2024-25.pdf",
    mimeType: "application/pdf",
    retentionYears: 7,
    createdAtISO: "2025-08-10T00:00:00Z",
    flaggedForDeletion: false,
    tags: ["finance", "AGM-2025"],
  });
  await ctx.db.insert("documents", {
    societyId,
    title: "Director consent — Petrov (2025)",
    category: "Other",
    fileName: "consent-petrov.pdf",
    mimeType: "application/pdf",
    retentionYears: 10,
    createdAtISO: "2025-06-20T00:00:00Z",
    flaggedForDeletion: false,
    tags: ["directors"],
  });
  await ctx.db.insert("documents", {
    societyId,
    title: "Old board minutes (2014)",
    category: "Minutes",
    fileName: "minutes-2014.pdf",
    mimeType: "application/pdf",
    retentionYears: 10,
    createdAtISO: "2014-11-12T00:00:00Z",
    flaggedForDeletion: true,
    tags: ["archive"],
  });
  for (const seed of DEMO_DOCUMENTS) {
    await ctx.db.insert("documents", {
      societyId,
      title: seed.title,
      category: seed.category,
      librarySection: seed.librarySection,
      fileName: seed.fileName,
      mimeType: seed.fileName.endsWith(".csv") ? "text/csv" : seed.fileName.endsWith(".xlsx") ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf",
      retentionYears: seed.retentionYears,
      reviewStatus: seed.reviewStatus,
      createdAtISO: `${addDays(demoAsOf, -seed.createdDaysAgo)}T17:00:00.000Z`,
      flaggedForDeletion: false,
      tags: seed.tags,
    });
  }

  const verifiedAt = `${demoAsOf}T17:00:00.000Z`;
  await ctx.db.patch(societyId, {
    constitutionDocId: constitutionId,
    bylawsDocId: bylawsId,
    privacyPolicyDocId: privacyId,
    // The secretary confirmed both against the registry's filing history.
    governingDocumentVerifications: [
      { field: "constitutionDocId", verifiedAsOf: demoAsOf, versionReference: "Constitution as filed on transition", evidenceKind: "document", documentId: constitutionId, recordedAtISO: verifiedAt, verifiedByName: "Amara Okonkwo" },
      { field: "bylawsDocId", verifiedAsOf: demoAsOf, versionReference: "Bylaws as last amended at the AGM", evidenceKind: "document", documentId: bylawsId, recordedAtISO: verifiedAt, verifiedByName: "Amara Okonkwo" },
    ],
  });

  // Commitments
  const presentationCommitmentId = await ctx.db.insert("commitments", {
    societyId,
    title: "Annual society needs presentation",
    category: "Facility",
    sourceDocumentId: tenancyId,
    sourceLabel: "Tenancy agreement section 6.2",
    sourceExcerpt: "The tenant must present its space, programming, accessibility, and community needs to the landlord once each year before the lease review.",
    counterparty: "Community Hall Association",
    requirement: "Present the society's space, programming, accessibility, and community needs to the landlord once each year.",
    cadence: "Annual",
    nextDueDate: "2026-09-14",
    dueDateBasis: "Annual anniversary of the 2025 AGM presentation, with a 30-day preparation lead before the lease review.",
    noticeLeadDays: 30,
    owner: "Secretary",
    status: "Active",
    reviewStatus: "Verified",
    confidence: 0.92,
    lastCompletedAtISO: "2025-09-14",
    lastCompletionSummary: "Presented at the 2025 AGM and filed the slide deck.",
    notes: "Keep the presentation and meeting minutes linked as evidence before the lease review.",
    createdAtISO: new Date().toISOString(),
    updatedAtISO: new Date().toISOString(),
  });
  await ctx.db.insert("commitmentEvents", {
    societyId,
    commitmentId: presentationCommitmentId,
    title: "2025 society needs presentation",
    happenedAtISO: "2025-09-14",
    meetingId: lastAgm,
    evidenceDocumentIds: [presentationId],
    evidenceStatus: "Verified",
    evidenceNotes: "Slide deck is filed and the AGM minutes include the presentation agenda item.",
    summary: "Board presented tenancy-related programming and accessibility needs at the AGM.",
    createdAtISO: "2025-09-14T21:05:00Z",
  });
  await ctx.db.insert("commitments", {
    societyId,
    title: "Annual privacy program review",
    category: "Privacy",
    sourceDocumentId: privacyId,
    sourceLabel: "PIPA privacy policy review clause",
    sourceExcerpt: "Privacy practices and officer contact details should be reviewed on a regular cycle and when society operations change.",
    requirement: "Review privacy practices, training status, and privacy officer contact details annually.",
    cadence: "Annual",
    nextDueDate: plusDays(60),
    dueDateBasis: "Annual review cadence inferred from the current privacy policy.",
    noticeLeadDays: 14,
    owner: "Privacy officer",
    status: "Watching",
    reviewStatus: "NeedsReview",
    confidence: 0.68,
    uncertaintyNote: "The policy supports regular review, but the annual cadence should be confirmed by the board.",
    lastCompletedAtISO: "2025-05-09",
    lastCompletionSummary: "Policy reviewed and minor contact updates approved.",
    createdAtISO: new Date().toISOString(),
    updatedAtISO: new Date().toISOString(),
  });

  // Conflicts
  await ctx.db.insert("conflicts", {
    societyId,
    directorId: directorIds["Dmitri Petrov"],
    declaredAt: "2026-01-22",
    contractOrMatter: "Print services RFP (spring 2026)",
    natureOfInterest: "Director is majority owner of Petrov Print Co., a potential bidder.",
    abstainedFromVote: true,
    leftRoom: true,
    notes: "Board voted to exclude Petrov Print Co. from RFP.",
  });

  // Financials
  await ctx.db.insert("financials", {
    societyId,
    fiscalYear: "2024-2025",
    periodEnd: "2025-03-31",
    revenueCents: 48720000,
    expensesCents: 46110000,
    netAssetsCents: 9240000,
    restrictedFundsCents: 1200000,
    auditStatus: "ReviewEngagement",
    auditorName: "Maple Leaf CPA LLP",
    approvedByBoardAt: "2025-08-10",
    presentedAtMeetingId: lastAgm,
    remunerationDisclosures: [
      { role: "Executive Director", amountCents: 9200000 },
      { role: "Programs Manager", amountCents: 7800000 },
    ],
  });

  // Community Gaming Grant + its program actuals & budget statement. Mirrors
  // the BC Community Gaming Grants supporting-document example so the year-end
  // reports (and their Word/PDF exports) have real data to render.
  const nowISO = new Date().toISOString();
  const gamingGrantId = await ctx.db.insert("grants", {
    societyId,
    title: "Community Gaming Grant — Community Hall Programs",
    funder: "BC Community Gaming Grants",
    program: "Community Hall Programs",
    status: "Active",
    amountRequestedCents: 500000,
    amountAwardedCents: 400000,
    restrictedPurpose: "Community Hall programming (gaming grant eligible costs)",
    nextAction: "File program actuals & budget with the renewal application",
    startDate: "2024-04-01",
    endDate: "2025-03-31",
    nextReportDueAtISO: "2026-06-30",
    useOfFunds: [
      { label: "Advertising", amountCents: 1140000, notes: "Program promotion and outreach." },
      { label: "Equipment Rentals", amountCents: 220000 },
    ],
    createdAtISO: nowISO,
    updatedAtISO: nowISO,
  });
  await ctx.db.insert("grantTransactions", {
    societyId,
    grantId: gamingGrantId,
    date: "2024-05-15",
    direction: "inflow",
    amountCents: 400000,
    description: "Community Gaming Grant payment received",
  });
  await ctx.db.insert("grantTransactions", {
    societyId,
    grantId: gamingGrantId,
    date: "2025-02-28",
    direction: "outflow",
    amountCents: 380000,
    description: "Program advertising and equipment rentals",
  });
  await ctx.db.insert("programStatements", {
    ...riversideGamingProgramStatement({
      societyId,
      grantId: gamingGrantId,
      priorFiscalYearLabel: "2024-2025",
      currentFiscalYearLabel: "2025-2026",
    }),
    societyId,
    grantId: gamingGrantId,
    createdAtISO: nowISO,
    updatedAtISO: nowISO,
  });
  // Finance ledger: a general (unrestricted) operating account, a restricted
  // fund account and the organization Visa, carrying a generated bank feed of
  // about eighteen months (shared/demoData/bankFeed.ts). The year-end
  // Organization Revenue & Expense statement is derived from these: each line
  // is split General Fund vs Restricted Funds by the account's isRestricted
  // flag, and card payments (category "Transfer") are skipped.
  const bankFeed = buildDemoBankFeed({
    start: "2025-04-01",
    asOf: demoAsOf,
    duesPayments: buildDemoDuesPayments([...namedMemberRows, ...generatedMembers], { start: "2025-04-01", asOf: demoAsOf }),
    donorNames: [...namedMemberRows, ...generatedMembers].filter((row) => row.status === "Active").map((row) => `${row.firstName} ${row.lastName}`),
    auditorName: "Maple Leaf CPA LLP",
    cardLast4: "4417",
    // Opening balances at the start of FY 2025-2026: restricted cash equals
    // the restricted funds in the approved FY 2024-2025 statements.
    balanceAt: { date: "2025-03-31", operating: 3490000, restricted: 1200000 },
  });
  const financialConnectionId = await ctx.db.insert("financialConnections", {
    societyId,
    provider: "demo",
    status: "connected",
    accountLabel: "Demo ledger",
    syncMode: "demo",
    connectedAtISO: nowISO,
    demo: true,
  });
  const operatingAccountId = await ctx.db.insert("financialAccounts", {
    societyId,
    connectionId: financialConnectionId,
    externalId: "operating-chequing",
    code: "1000",
    name: "Operating chequing",
    currency: "CAD",
    accountType: "Bank",
    balanceCents: bankFeed.balances.operating,
    isRestricted: false,
    sourceSystem: "societyer",
  });
  const restrictedAccountId = await ctx.db.insert("financialAccounts", {
    societyId,
    connectionId: financialConnectionId,
    externalId: "restricted-fund",
    code: "1010",
    name: "Restricted programs fund",
    currency: "CAD",
    accountType: "Bank",
    balanceCents: bankFeed.balances.restricted,
    isRestricted: true,
    restrictedPurpose: "Restricted program funding",
    sourceSystem: "societyer",
  });
  const cardAccountId = await ctx.db.insert("financialAccounts", {
    societyId,
    connectionId: financialConnectionId,
    externalId: "organization-visa",
    code: "2100",
    name: "Organization Visa",
    currency: "CAD",
    accountType: "Credit",
    subtype: "credit_card",
    // Negative: what the society owes on the card right now.
    balanceCents: bankFeed.balances.card,
    isRestricted: false,
    sourceSystem: "societyer",
    normalBalance: "credit",
  });
  const feedAccountIds: Record<DemoFeedAccountKey, any> = {
    operating: operatingAccountId,
    restricted: restrictedAccountId,
    card: cardAccountId,
  };
  // Kept in memory (with their stored ids) so the finance workflows below can
  // layer rule provenance and statement reconciliation onto the same rows.
  const feedTransactions: Array<Record<string, any>> = [];
  for (const row of bankFeed.rows) {
    const doc = {
      societyId,
      connectionId: financialConnectionId,
      accountId: feedAccountIds[row.account],
      externalId: `feed-${row.key}`,
      date: row.date,
      description: row.description,
      amountCents: row.amountCents,
      category: row.category,
      counterparty: row.counterparty,
      method: row.method,
      status: row.status,
      memo: row.memo,
      receiptStatus: row.receiptStatus,
    };
    const id = await ctx.db.insert("financialTransactions", doc);
    feedTransactions.push({ _id: id, ...doc });
  }
  // Chart-of-accounts line the hydro categorisation rule posts to, and the
  // restricted fund the (disabled) grant-spending rule would tag.
  const facilitiesExpenseAccountId = await ctx.db.insert("financialAccounts", {
    societyId,
    connectionId: financialConnectionId,
    externalId: "facilities",
    code: "5200",
    name: "Facilities and utilities",
    currency: "CAD",
    accountType: "Expense",
    subtype: "facilities",
    balanceCents: 0,
    isRestricted: false,
    sourceSystem: "societyer",
    normalBalance: "debit",
  });
  // Sub-accounts under facilities, so the chart of accounts shows a hierarchy.
  const subAccountIds: Record<string, string> = {};
  for (const { key, doc } of demoSubAccountRows({ societyId, connectionId: financialConnectionId, facilitiesAccountId: facilitiesExpenseAccountId })) {
    subAccountIds[key] = await ctx.db.insert("financialAccounts", doc);
  }
  // Accounts payable and program supplies, which the bills demo posts to.
  const payablesAccountId = await ctx.db.insert("financialAccounts", {
    societyId,
    connectionId: financialConnectionId,
    externalId: "accounts-payable",
    code: "2000",
    name: "Accounts payable",
    currency: "CAD",
    accountType: "Liability",
    subtype: "payable",
    balanceCents: 0,
    isRestricted: false,
    sourceSystem: "societyer",
    normalBalance: "credit",
  });
  const programSuppliesAccountId = await ctx.db.insert("financialAccounts", {
    societyId,
    connectionId: financialConnectionId,
    externalId: "program-supplies",
    code: "5000",
    name: "Program supplies",
    currency: "CAD",
    accountType: "Expense",
    subtype: "program",
    balanceCents: 0,
    isRestricted: false,
    sourceSystem: "societyer",
    normalBalance: "debit",
  });
  const fundRestrictionId = await ctx.db.insert("fundRestrictions", {
    societyId,
    name: "Youth resilience grant",
    purpose: "Program supplies and venue costs for youth resilience workshops.",
    status: "active",
    linkedFinancialAccountId: restrictedAccountId,
    startDate: "2026-04-01",
    endDate: "2026-12-31",
    createdAtISO: "2026-04-01T18:00:00.000Z",
    updatedAtISO: "2026-04-01T18:00:00.000Z",
  });
  // Budget lines: the prior year (labelled like the statements) and the
  // current year (labelled like the Treasurer page, by the year it ends).
  for (const [category, priorCents, currentCents, notes] of DEMO_BUDGET_PLAN) {
    await ctx.db.insert("budgets", { societyId, fiscalYear: "2025-2026", category, plannedCents: priorCents, notes });
    await ctx.db.insert("budgets", { societyId, fiscalYear: fiscalYearEndLabel(demoAsOf), category, plannedCents: currentCents, notes });
  }

  // Committees
  const programsCommitteeId = await ctx.db.insert("committees", {
    societyId,
    name: "Programs Committee",
    description:
      "Oversees arts, food security, and youth mentorship programs. Reviews program outcomes and recommends funding allocations to the board.",
    mission: "Deliver high-impact community programming in East Vancouver.",
    cadence: "Biweekly",
    cadenceNotes: "Alternating Tuesdays at 6:30pm, typically at the Hall.",
    nextMeetingAt: "2026-04-28T18:30:00-07:00",
    chairDirectorId: directorIds["Jordan Nakamura"],
    color: "#3b5bdb",
    status: "Active",
    createdAtISO: "2023-02-01T00:00:00Z",
  });
  const financeCommitteeId = await ctx.db.insert("committees", {
    societyId,
    name: "Finance & Audit Committee",
    description:
      "Reviews monthly financials, prepares annual statements for the board, and oversees the review engagement with Maple Leaf CPA LLP.",
    mission: "Maintain financial integrity and prepare the society for a full audit within 2 years.",
    cadence: "Monthly",
    cadenceNotes: "Second Wednesday of each month at 5:30pm, on Zoom.",
    nextMeetingAt: "2026-05-13T17:30:00-07:00",
    chairDirectorId: directorIds["Priya Shah"],
    color: "#0a8f4e",
    status: "Active",
    createdAtISO: "2023-02-01T00:00:00Z",
  });
  const governanceCommitteeId = await ctx.db.insert("committees", {
    societyId,
    name: "Governance Committee",
    description:
      "Maintains bylaws, policies, and director onboarding. Runs the annual director recruitment and orientation cycle.",
    mission: "Modernize the bylaws and build a skills-based director matrix.",
    cadence: "Quarterly",
    cadenceNotes: "First Monday of each quarter at 6:00pm.",
    nextMeetingAt: "2026-07-06T18:00:00-07:00",
    chairDirectorId: directorIds["Elena Vasquez"],
    color: "#a86400",
    status: "Active",
    createdAtISO: "2023-02-01T00:00:00Z",
  });

  const committeeMemberships: [any, string, string, any][] = [
    [programsCommitteeId, "Jordan Nakamura", "Chair", directorIds["Jordan Nakamura"]],
    [programsCommitteeId, "Amara Okonkwo", "Member", directorIds["Amara Okonkwo"]],
    [programsCommitteeId, "Wei Chen", "Member", directorIds["Wei Chen"]],
    [programsCommitteeId, "Hannah Goldberg", "Volunteer", undefined],
    [financeCommitteeId, "Priya Shah", "Chair", directorIds["Priya Shah"]],
    [financeCommitteeId, "Theo Lafontaine", "Member", directorIds["Theo Lafontaine"]],
    [financeCommitteeId, "Dmitri Petrov", "Member", directorIds["Dmitri Petrov"]],
    [governanceCommitteeId, "Elena Vasquez", "Chair", directorIds["Elena Vasquez"]],
    [governanceCommitteeId, "Theo Lafontaine", "Secretary", directorIds["Theo Lafontaine"]],
    [governanceCommitteeId, "Amara Okonkwo", "Member", directorIds["Amara Okonkwo"]],
  ];
  for (const [committeeId, name, role, directorId] of committeeMemberships) {
    await ctx.db.insert("committeeMembers", {
      committeeId,
      societyId,
      name,
      email: `${name.split(" ")[0].toLowerCase()}@riversidecs.ca`,
      role,
      directorId,
      joinedAt: "2024-06-15",
    });
  }

  // Committee meetings (past + upcoming)
  const progPast = await ctx.db.insert("meetings", {
    societyId,
    committeeId: programsCommitteeId,
    type: "Committee",
    title: "Programs Committee — Spring planning",
    scheduledAt: "2026-03-10T18:30:00-07:00",
    location: "Riverside Community Hall",
    electronic: false,
    quorumRequired: 3,
    status: "Held",
    attendeeIds: [],
  });
  await ctx.db.insert("minutes", {
    societyId,
    meetingId: progPast,
    heldAt: "2026-03-10T18:30:00-07:00",
    attendees: ["Jordan Nakamura", "Amara Okonkwo", "Wei Chen", "Hannah Goldberg"],
    absent: [],
    quorumMet: true,
    discussion:
      "Reviewed winter programming outcomes (attendance up 18% YoY). Discussed three proposals for spring: a youth filmmaking cohort, an indigenous food sovereignty workshop series, and expanding the community fridge partnership.",
    motions: [
      {
        text: "Recommend to board: fund youth filmmaking cohort at $12,000 from restricted arts fund.",
        movedBy: "Amara Okonkwo",
        secondedBy: "Wei Chen",
        outcome: "Carried",
        votesFor: 4,
        votesAgainst: 0,
        abstentions: 0,
      },
    ],
    decisions: ["Spring programming slate approved for board recommendation."],
    actionItems: [
      { text: "Draft filmmaking cohort budget for April board meeting.", assignee: "Jordan Nakamura", dueDate: "2026-04-15", done: true },
      { text: "Contact Downtown Eastside food network re: partnership.", assignee: "Amara Okonkwo", dueDate: "2026-04-01", done: false },
    ],
  });
  await ctx.db.insert("meetings", {
    societyId,
    committeeId: programsCommitteeId,
    type: "Committee",
    title: "Programs Committee — Spring kickoff",
    scheduledAt: "2026-04-28T18:30:00-07:00",
    location: "Riverside Community Hall",
    electronic: false,
    quorumRequired: 3,
    status: "Scheduled",
    attendeeIds: [],
  });
  await ctx.db.insert("meetings", {
    societyId,
    committeeId: financeCommitteeId,
    type: "Committee",
    title: "Finance Committee — April review",
    scheduledAt: "2026-04-08T17:30:00-07:00",
    location: "Zoom",
    electronic: true,
    quorumRequired: 2,
    status: "Held",
    attendeeIds: [],
  });
  await ctx.db.insert("meetings", {
    societyId,
    committeeId: financeCommitteeId,
    type: "Committee",
    title: "Finance Committee — May review",
    scheduledAt: "2026-05-13T17:30:00-07:00",
    location: "Zoom",
    electronic: true,
    quorumRequired: 2,
    status: "Scheduled",
    attendeeIds: [],
  });

  // Goals
  const auditGoalId = await ctx.db.insert("goals", {
    societyId,
    committeeId: financeCommitteeId,
    title: "Achieve a full audit for FY 2026-27",
    description:
      "Upgrade from review engagement to full audit within two fiscal years to unlock larger institutional funders.",
    category: "Strategic",
    status: "OnTrack",
    startDate: "2025-09-14",
    targetDate: "2027-09-30",
    progressPercent: 35,
    ownerName: "Priya Shah",
    milestones: [
      { title: "Board resolution authorizing audit-readiness workstream", done: true, dueDate: "2025-10-01" },
      { title: "Adopt accrual accounting for all restricted funds", done: true, dueDate: "2026-01-31" },
      { title: "Complete internal controls self-assessment", done: false, dueDate: "2026-06-30" },
      { title: "Select audit firm via RFP", done: false, dueDate: "2026-11-30" },
      { title: "First full audit completed", done: false, dueDate: "2027-09-30" },
    ],
    keyResults: [
      { description: "Months of reserve cash", currentValue: 3, targetValue: 6, unit: "months" },
      { description: "Internal control gaps closed", currentValue: 4, targetValue: 12, unit: "gaps" },
    ],
    createdAtISO: "2025-10-01T00:00:00Z",
  });
  const programGoalId = await ctx.db.insert("goals", {
    societyId,
    committeeId: programsCommitteeId,
    title: "Serve 5,000 program participants in FY 2026-27",
    description: "Scale combined attendance across arts, food, and youth programs from 3,800 last year.",
    category: "Program",
    status: "AtRisk",
    startDate: "2026-04-01",
    targetDate: "2027-03-31",
    progressPercent: 18,
    ownerName: "Jordan Nakamura",
    milestones: [
      { title: "Spring cohorts launched", done: true, dueDate: "2026-05-01" },
      { title: "Reach 2,000 cumulative participants", done: false, dueDate: "2026-09-30" },
      { title: "Reach 3,500 cumulative participants", done: false, dueDate: "2026-12-31" },
      { title: "Reach 5,000 cumulative participants", done: false, dueDate: "2027-03-31" },
    ],
    keyResults: [
      { description: "Total participants", currentValue: 890, targetValue: 5000, unit: "people" },
      { description: "New partner orgs", currentValue: 2, targetValue: 6, unit: "partners" },
    ],
    createdAtISO: "2026-04-01T00:00:00Z",
  });
  const governanceGoalId = await ctx.db.insert("goals", {
    societyId,
    committeeId: governanceCommitteeId,
    title: "Modernize bylaws under the new Societies Act",
    description: "Complete a full bylaws refresh covering electronic meetings, member-funded status evaluation, and director term limits.",
    category: "Strategic",
    status: "OnTrack",
    startDate: "2025-06-01",
    targetDate: "2026-10-31",
    progressPercent: 60,
    ownerName: "Elena Vasquez",
    milestones: [
      { title: "Article 14 (electronic meetings) amendment", done: true, dueDate: "2025-09-14" },
      { title: "Policy manual first draft", done: true, dueDate: "2026-02-01" },
      { title: "Member consultation period", done: false, dueDate: "2026-06-30" },
      { title: "Special resolution at 2026 AGM", done: false, dueDate: "2026-09-20" },
    ],
    keyResults: [],
    createdAtISO: "2025-06-01T00:00:00Z",
  });

  // Tasks across statuses and linkages
  const taskSeed: Array<{
    title: string;
    description?: string;
    status: string;
    priority: string;
    assignee?: string;
    dueDate?: string;
    committeeId?: any;
    goalId?: any;
    documentId?: any;
    commitmentId?: any;
    eventId?: string;
    tags: string[];
  }> = [
    {
      title: "Draft filmmaking cohort budget",
      description: "Line items, venue, equipment, mentor honoraria. Share with Priya before board meeting.",
      status: "Done",
      priority: "High",
      assignee: "Jordan Nakamura",
      dueDate: "2026-04-15",
      committeeId: programsCommitteeId,
      goalId: programGoalId,
      tags: ["budget", "programs"],
    },
    {
      title: "Contact Downtown Eastside food network",
      description: "Explore partnership for community fridge expansion.",
      status: "InProgress",
      priority: "Medium",
      assignee: "Amara Okonkwo",
      dueDate: "2026-04-20",
      committeeId: programsCommitteeId,
      goalId: programGoalId,
      tags: ["partnerships"],
    },
    {
      title: "Internal controls self-assessment worksheet",
      description: "Use CPA Canada NPO guide as template.",
      status: "InProgress",
      priority: "High",
      assignee: "Priya Shah",
      dueDate: "2026-06-30",
      committeeId: financeCommitteeId,
      goalId: auditGoalId,
      tags: ["audit-readiness"],
    },
    {
      title: "Policy manual — conflict of interest section",
      status: "Todo",
      priority: "Medium",
      assignee: "Theo Lafontaine",
      dueDate: "2026-05-15",
      committeeId: governanceCommitteeId,
      goalId: governanceGoalId,
      tags: ["policy"],
    },
    {
      title: "Member consultation survey — draft questions",
      status: "Todo",
      priority: "Medium",
      assignee: "Elena Vasquez",
      dueDate: "2026-05-10",
      committeeId: governanceCommitteeId,
      goalId: governanceGoalId,
      tags: ["bylaws"],
    },
    {
      title: "Refresh donor acknowledgement letters",
      status: "Blocked",
      priority: "Low",
      assignee: "Amara Okonkwo",
      dueDate: "2026-05-01",
      committeeId: financeCommitteeId,
      tags: ["fundraising"],
    },
    {
      title: "Book hall for June programs showcase",
      status: "Done",
      priority: "Low",
      assignee: "Jordan Nakamura",
      dueDate: "2026-04-05",
      committeeId: programsCommitteeId,
      tags: ["logistics"],
    },
    {
      title: "Recruit 2 new directors (skills: legal, tech)",
      status: "InProgress",
      priority: "High",
      assignee: "Elena Vasquez",
      dueDate: "2026-08-01",
      committeeId: governanceCommitteeId,
      tags: ["recruitment", "board"],
    },
    {
      title: "Prepare 2026 society needs presentation",
      description: "Use the tenancy agreement clause, last AGM evidence, and current program/facility needs to prepare the annual landlord presentation.",
      status: "Todo",
      priority: "High",
      assignee: "Secretary",
      dueDate: "2026-08-15",
      documentId: tenancyId,
      commitmentId: presentationCommitmentId,
      eventId: `commitment:${presentationCommitmentId}`,
      tags: ["commitment", "tenancy", "facility"],
    },
    {
      title: "RFP for audit firm — shortlist 3",
      status: "Todo",
      priority: "Urgent",
      assignee: "Priya Shah",
      dueDate: "2026-11-30",
      committeeId: financeCommitteeId,
      goalId: auditGoalId,
      tags: ["audit"],
    },
  ];
  for (const t of taskSeed) {
    const id = await ctx.db.insert("tasks", {
      societyId,
      title: t.title,
      description: t.description,
      status: t.status,
      priority: t.priority,
      assignee: t.assignee,
      dueDate: t.dueDate,
      committeeId: t.committeeId,
      goalId: t.goalId,
      documentId: t.documentId,
      commitmentId: t.commitmentId,
      eventId: t.eventId,
      tags: t.tags,
      createdAtISO: "2026-04-01T00:00:00Z",
      completedAt: t.status === "Done" ? "2026-04-10T00:00:00Z" : undefined,
    });
    void id;
  }

  // Activity feed (most recent first when read desc)
  const activityRows: Array<[string, string, string, string]> = [
    ["You", "task", "completed", "Completed task \"Draft filmmaking cohort budget\""],
    ["Priya Shah", "goal", "updated", "Updated progress on goal \"Achieve a full audit for FY 2026-27\" to 35%"],
    ["Elena Vasquez", "committee", "created", "Added Theo Lafontaine as Secretary on Governance Committee"],
    ["Jordan Nakamura", "meeting", "held", "Held Programs Committee — Spring planning"],
    ["Theo Lafontaine", "filing", "filed", "Filed Change of Directors via Societies Online"],
    ["Amara Okonkwo", "document", "uploaded", "Uploaded Bylaws v3 to document repository"],
    ["You", "goal", "created", "Created goal \"Serve 5,000 program participants in FY 2026-27\""],
    ["Dmitri Petrov", "conflict", "declared", "Declared conflict of interest on Print services RFP"],
  ];
  const baseTs = Date.now();
  for (let i = 0; i < activityRows.length; i++) {
    const [actor, entityType, action, summary] = activityRows[i];
    await ctx.db.insert("activity", {
      societyId,
      actor,
      entityType,
      action,
      summary,
      createdAtISO: new Date(baseTs - (i + 1) * 3600_000).toISOString(),
    });
  }

  // Users with varied roles — the UserPicker auto-selects the Owner.
  const userSeed = [
    ["elena.vasquez@riversidecs.ca", "Elena Vasquez", "Owner"],
    ["jordan.nakamura@riversidecs.ca", "Jordan Nakamura", "Admin"],
    ["priya.shah@riversidecs.ca", "Priya Shah", "Director"],
    ["amara.okonkwo@riversidecs.ca", "Amara Okonkwo", "Director"],
    ["samuel.ahmadi@example.ca", "Samuel Ahmadi", "Member"],
    ["volunteer@riversidecs.ca", "Volunteer account", "Viewer"],
  ] as const;
  const userIdsByName = new Map<string, any>();
  for (const [email, name, role] of userSeed) {
    const userId = await ctx.db.insert("users", {
      societyId,
      email,
      displayName: name,
      role,
      status: "Active",
      createdAtISO: new Date().toISOString(),
    });
    userIdsByName.set(name, userId);
  }

  // Consent register: written consents and an election-meeting basis reviewed
  // by the president; Wei's consent awaits review and Theo is marked on file
  // with no details, so the consent check has something to show.
  {
    const reviewer = userIdsByName.get("Elena Vasquez");
    const recordedAt = new Date().toISOString();
    const minuteBook = "Minute book, Directors' consents tab (registered office)";
    const reviewed = { reviewStatus: "Reviewed" as const, reviewedBy: reviewer, reviewedByName: "Elena Vasquez", reviewedAt: recordedAt, selfReviewed: true };
    const consents: [string, string, Record<string, unknown>][] = [
      ["Elena Vasquez", "2024-06-15", { basis: "Written consent", signedOn: "2024-06-12", evidenceLocation: minuteBook, ...reviewed }],
      ["Jordan Nakamura", "2024-06-15", { basis: "Written consent", signedOn: "2024-06-14", evidenceLocation: minuteBook, ...reviewed }],
      ["Priya Shah", "2024-06-15", { basis: "Written consent", signedOn: "2024-06-15", evidenceLocation: minuteBook, ...reviewed }],
      ["Amara Okonkwo", "2023-06-10", { basis: "Meeting record", evidenceLocation: minuteBook, evidenceReference: "2023 AGM minutes, election of directors", ...reviewed }],
      ["Dmitri Petrov", "2025-06-20", { basis: "Written consent", signedOn: "2025-06-18", evidenceLocation: minuteBook, ...reviewed }],
      ["Wei Chen", "2025-06-20", { basis: "Written consent", signedOn: "2025-06-19", evidenceLocation: "Emailed scan, secretary's inbox", reviewStatus: "Awaiting review" }],
    ];
    for (const [name, effectiveDate, details] of consents) {
      await ctx.db.insert("directorConsents", {
        societyId, directorId: directorIds[name], scope: "Consent to act", event: "Given", effectiveDate, ...details,
        recordedAt, recordedBy: reviewer,
      });
    }
  }

  // Generated workload so every task status, priority, due bucket and owner
  // scope has rows. Owners are roles mapped onto this society's officers.
  const taskOwners = { owner: "Elena Vasquez", treasurer: "Priya Shah", secretary: "Jordan Nakamura" } as const;
  const taskCommittees = { programs: programsCommitteeId, finance: financeCommitteeId, governance: governanceCommitteeId };
  for (const seed of DEMO_TASKS) {
    const ownerName = seed.owner ? taskOwners[seed.owner] : undefined;
    const ownerId = ownerName ? userIdsByName.get(ownerName) : undefined;
    await ctx.db.insert("tasks", {
      societyId,
      title: seed.title,
      description: seed.description,
      status: seed.status,
      priority: seed.priority,
      assignee: ownerName ?? seed.assignee,
      responsibleUserIds: ownerId ? [ownerId] : undefined,
      dueDate: seed.dueInDays === undefined ? undefined : addDays(demoAsOf, seed.dueInDays),
      committeeId: seed.committee ? taskCommittees[seed.committee] : undefined,
      tags: seed.tags,
      checklist: seed.checklist?.map((step, index) => ({ id: `${seed.key}-${index}`, ...step })),
      createdAtISO: `${addDays(demoAsOf, -seed.createdDaysAgo)}T16:00:00.000Z`,
      completedAt: seed.completedDaysAgo === undefined ? undefined : `${addDays(demoAsOf, -seed.completedDaysAgo)}T18:00:00.000Z`,
    });
  }

  // Subscription plans — demo only.
  const regularPlanId = await ctx.db.insert("subscriptionPlans", {
    societyId,
    name: "Regular member",
    description: "Voting rights at AGM, weekly programs discount.",
    priceCents: 2500,
    currency: "CAD",
    interval: "year",
    benefits: ["AGM vote", "Program discount", "Quarterly newsletter"],
    membershipClass: "Regular",
    active: true,
  });
  const studentPlanId = await ctx.db.insert("subscriptionPlans", {
    societyId,
    name: "Student",
    description: "Reduced dues for verified students.",
    priceCents: 500,
    currency: "CAD",
    interval: "year",
    benefits: ["AGM vote", "Program discount"],
    membershipClass: "Student",
    active: true,
  });
  const sustainerPlanId = await ctx.db.insert("subscriptionPlans", {
    societyId,
    name: "Sustainer",
    description: "Recurring support for core operations.",
    priceCents: 1500,
    currency: "CAD",
    interval: "month",
    benefits: ["Named in annual report", "Invite to donor events"],
    active: true,
  });
  const feePeriods = [
    [regularPlanId, "Regular member", "Regular", 2000, "2022-04-01", "2025-03-31", "retired", "Original annual dues before AGM approval."],
    [regularPlanId, "Regular member", "Regular", 2500, "2025-04-01", undefined, "active", "Current AGM-approved regular member fee."],
    [studentPlanId, "Student", "Student", 500, "2024-09-01", undefined, "active", "Reduced annual dues for verified students."],
    [sustainerPlanId, "Sustainer", undefined, 1500, "2026-01-01", undefined, "active", "Monthly recurring support tier."],
  ] as const;
  for (const [planId, label, membershipClass, priceCents, effectiveFrom, effectiveTo, status, notes] of feePeriods) {
    await ctx.db.insert("membershipFeePeriods", {
      societyId,
      planId,
      label,
      membershipClass,
      priceCents,
      currency: "CAD",
      interval: planId === sustainerPlanId ? "month" : "year",
      effectiveFrom,
      effectiveTo,
      status,
      notes,
      createdAtISO: new Date().toISOString(),
      updatedAtISO: new Date().toISOString(),
    });
  }
  // Fee tier and renewal state for each generated member's current
  // membership year (April 1 to March 31).
  {
    const yearStart = Number(demoAsOf.slice(0, 4)) - (demoAsOf.slice(5) >= "04-01" ? 0 : 1);
    for (const seed of generatedMembers) {
      if (!seed.plan) continue;
      const state = demoRenewalState(seed, demoAsOf);
      const status = state === "left" ? "canceled" : state === "past_due" ? "past_due" : state === "pending" ? "pending" : "active";
      const priceCents = seed.plan === "student" ? 500 : seed.plan === "sustainer" ? 1500 : 2500;
      const paidOn = status === "past_due" ? `${yearStart - 1}-04-15` : seed.joinedAt >= `${yearStart}-04-01` ? seed.joinedAt : `${yearStart}-04-10`;
      await ctx.db.insert("memberSubscriptions", {
        societyId,
        planId: seed.plan === "student" ? studentPlanId : seed.plan === "sustainer" ? sustainerPlanId : regularPlanId,
        memberId: generatedMemberIds.get(seed.key),
        email: `${seed.firstName}.${seed.lastName}`.toLowerCase().replace(/[^a-z.]+/g, "") + "@example.ca",
        fullName: `${seed.firstName} ${seed.lastName}`,
        status,
        startedAtISO: `${seed.joinedAt}T17:00:00.000Z`,
        currentPeriodEndISO: `${status === "active" ? yearStart + 1 : yearStart}-03-31T23:59:59.000Z`,
        canceledAtISO: status === "canceled" && seed.leftAt ? `${seed.leftAt}T17:00:00.000Z` : undefined,
        lastPaymentAtISO: status === "active" || status === "past_due" ? `${paidOn}T17:05:00.000Z` : undefined,
        lastPaymentCents: status === "active" || status === "past_due" ? priceCents : undefined,
        demo: true,
      });
    }
  }

  // Finance workflows and invoicing, generated by the same shared modules as
  // the in-browser demo (shared/demoData/financeWorkflows.ts, invoicing.ts):
  // categorisation rules with provenance on matching feed rows, statement
  // periods, expense approval rules and claims, and the receivables story.
  {
    const members = {} as Record<DemoInvoiceMemberKey, DemoInvoiceMember>;
    for (const [key, fullName] of Object.entries(SEED_INVOICE_MEMBERS) as Array<[DemoInvoiceMemberKey, string]>) {
      const row = (await ctx.db.get(memberIds[fullName])) as { _id: string; email?: string } | null;
      if (!row) throw new Error(`Seed member ${fullName} is missing.`);
      members[key] = { id: row._id, name: fullName, email: row.email ?? "" };
    }
    const userRef = (name: string, role: string): DemoFinancePerson => {
      const id = userIdsByName.get(name);
      if (!id) throw new Error(`Seed user ${name} is missing.`);
      return { id, name, role };
    };
    await seedFinanceDemo(ctx, {
      societyId,
      connectionId: financialConnectionId,
      cashAccountId: operatingAccountId,
      grantAccountId: restrictedAccountId,
      cardAccountId,
      facilitiesExpenseAccountId,
      fundRestrictionId,
      accountBalances: {
        [operatingAccountId]: bankFeed.balances.operating,
        [restrictedAccountId]: bankFeed.balances.restricted,
        [cardAccountId]: bankFeed.balances.card,
      },
      feedTransactions,
      owner: userRef("Elena Vasquez", "Owner"),
      treasurer: userRef("Priya Shah", "Director"),
      secretary: userRef("Jordan Nakamura", "Admin"),
      receiptDocumentId: presentationId,
      members,
      plans: { regular: regularPlanId, student: studentPlanId },
      billAccounts: { payable: payablesAccountId, facilities: facilitiesExpenseAccountId, venue: subAccountIds.venue, utilities: subAccountIds.utilities, program: programSuppliesAccountId },
      financeCommitteeId,
    });
    // The books: opening balances, fiscal periods and a journal entry per
    // categorised bank line (after the rules above have categorised them).
    await seedDemoLedger(ctx, {
      societyId,
      connectionId: financialConnectionId,
      bankAccountIds: { operating: operatingAccountId, restricted: restrictedAccountId, card: cardAccountId },
      fundRestrictionId,
      treasurerId: userRef("Priya Shah", "Director").id,
      feed: bankFeed,
      feedTransactions,
      asOf: demoAsOf,
    });
    // The invoices in the books, once the chart and fiscal periods exist.
    await seedInvoiceLedger(ctx, { societyId, connectionId: financialConnectionId, treasurer: userRef("Priya Shah", "Director") });
  }

  // A couple of notifications so the bell lights up on first load.
  await ctx.db.insert("notifications", {
    societyId,
    kind: "deadline",
    severity: "warn",
    title: "GST/HST Q1 2026 due 2026-04-30",
    body: "Remit via CRA My Business Account. Filing bot handles pre-fill.",
    linkHref: "/filings",
    createdAtISO: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  });
  await ctx.db.insert("notifications", {
    societyId,
    kind: "minutes",
    severity: "info",
    title: "Q4 board minutes ready for signature",
    body: "Two signatures required before adoption.",
    linkHref: "/minutes",
    createdAtISO: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(),
  });

  // ========== Priority A/B demo rows ==========

  // Records inspections
  await ctx.db.insert("inspections", {
    societyId,
    inspectorName: "Samuel Ahmadi",
    isMember: true,
    recordsRequested: "2025 AGM minutes, current bylaws",
    inspectedAtISO: "2025-10-22",
    deliveryMethod: "electronic",
    feeCents: 0,
  });
  await ctx.db.insert("inspections", {
    societyId,
    inspectorName: "Vancouver Neighbourhood House (non-member)",
    isMember: false,
    recordsRequested: "2024-25 financial statements",
    inspectedAtISO: "2026-02-14",
    deliveryMethod: "electronic",
    feeCents: 1000,
    copyPages: 22,
    copyFeeCents: 220,
  });

  // Director attestations for current year — mostly signed, one missing
  const currentYear = new Date().getFullYear();
  const dirIdsArr = Object.values(directorIds) as any[];
  for (let i = 0; i < dirIdsArr.length - 1; i++) {
    await ctx.db.insert("directorAttestations", {
      societyId,
      directorId: dirIdsArr[i],
      year: currentYear,
      signedAtISO: new Date(Date.now() - (i + 1) * 864e5).toISOString(),
      isAtLeast18: true,
      notBankrupt: true,
      notDisqualified: true,
      stillResidentOrEligible: true,
    });
  }

  // Insurance
  await ctx.db.insert("insurancePolicies", {
    societyId,
    kind: "DirectorsOfficers",
    insurer: "Intact Public Entities",
    policyNumber: "D&O-RCS-2026-447",
    policySeriesKey: "dno|intact-public-entities|management-liability",
    policyTermLabel: "2026",
    versionType: "renewal",
    coverageCents: 200000000,
    premiumCents: 189000,
    coveredParties: [
      { name: "Board of directors", partyType: "covered class", coveredClass: "directors" },
      { name: "Officers", partyType: "covered class", coveredClass: "officers" },
    ],
    coverageItems: [
      { label: "Directors and officers liability", coverageType: "D&O liability", coveredClass: "directors_officers", limitCents: 200000000 },
    ],
    policyDefinitions: [
      { term: "Claims-made", definition: "Demo D&O policy record; verify actual reporting terms against source documents.", sourceExternalIds: ["demo:insurance-dno-2026"] },
    ],
    declinedCoverages: [],
    claimsMadeTerms: {
      reportingDeadline: "2026-12-31",
      defenseCostsInsideLimit: true,
      retentionCents: 100000,
      territory: "Worldwide",
      sourceExternalIds: ["demo:insurance-dno-2026"],
      notes: "Demo terms only; verify actual policy wording.",
    },
    annualReviews: [
      {
        reviewDate: "2026-01-15",
        boardMeetingDate: "2026-01-15",
        reviewer: "Treasurer",
        outcome: "Renewed with D&O terms to verify",
        nextReviewDate: "2026-11-30",
        sourceExternalIds: ["demo:insurance-dno-2026"],
      },
    ],
    complianceChecks: [
      {
        label: "Board insurance review before renewal",
        status: "Needs review",
        dueDate: "2026-11-30",
        sourceExternalIds: ["demo:insurance-dno-2026"],
      },
    ],
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    renewalDate: "2026-12-31",
    sourceExternalIds: ["demo:insurance-dno-2026"],
    sensitivity: "restricted",
    riskFlags: ["restricted"],
    status: "Active",
  });
  await ctx.db.insert("insurancePolicies", {
    societyId,
    kind: "GeneralLiability",
    insurer: "Co-operators",
    policyNumber: "CGL-17742",
    policySeriesKey: "cgl|co-operators|cgl-17742",
    policyTermLabel: "2026",
    versionType: "event-policy",
    coverageCents: 500000000,
    premiumCents: 312000,
    coverageItems: [
      { label: "Commercial general liability", coverageType: "CGL", limitCents: 500000000 },
      { label: "Tenants legal liability", coverageType: "Premises / room coverage", limitCents: 50000000 },
    ],
    coveredLocations: [
      { label: "Demo facility room", room: "Needs review", coverageCents: 50000000, sourceExternalIds: ["demo:insurance-cgl-2026"] },
    ],
    declinedCoverages: [],
    certificatesOfInsurance: [
      {
        holderName: "Demo venue",
        additionalInsuredLegalName: "Demo venue and its governors, employees, and agents",
        eventName: "Spring community event",
        eventDate: "2026-05-15",
        requiredLimitCents: 500000000,
        status: "Needs review",
        sourceExternalIds: ["demo:insurance-cgl-2026"],
      },
    ],
    insuranceRequirements: [
      {
        context: "Facility or room booking",
        requirementType: "event_or_facility",
        coverageSource: "Society policy",
        cglLimitRequiredCents: 500000000,
        cglLimitConfirmedCents: 500000000,
        additionalInsuredRequired: true,
        coiStatus: "Needs review",
        tenantLegalLiabilityLimitCents: 50000000,
        riskTriggers: ["non_student_attendees", "fees_or_donations"],
        sourceExternalIds: ["demo:insurance-cgl-2026"],
      },
    ],
    complianceChecks: [
      {
        label: "Confirm WorkSafeBC coverage or exemption if workers are hired",
        status: "Needs review",
        dueDate: "2026-05-01",
        sourceExternalIds: ["demo:insurance-cgl-2026"],
      },
    ],
    startDate: "2026-04-01",
    endDate: "2026-05-31",
    renewalDate: "2026-05-31", // renewal within 60 days — shows warning
    sourceExternalIds: ["demo:insurance-cgl-2026"],
    sensitivity: "restricted",
    riskFlags: ["restricted"],
    status: "Active",
  });

  // PIPA training
  const trainees = [
    ["Elena Vasquez", "Director", "PIPA"],
    ["Amara Okonkwo", "Staff", "PIPA"],
    ["Theo Lafontaine", "Director", "CASL"],
  ];
  for (const [name, role, topic] of trainees) {
    await ctx.db.insert("pipaTrainings", {
      societyId,
      participantName: name,
      role,
      topic,
      completedAtISO: "2025-11-18",
      nextDueAtISO: "2026-11-18",
      trainer: "BC Nonprofit Centre",
    });
  }

  // Auditor appointment for FY 2024-25
  await ctx.db.insert("auditorAppointments", {
    societyId,
    firmName: "Maple Leaf CPA LLP",
    engagementType: "ReviewEngagement",
    fiscalYear: "2024-2025",
    appointedBy: "Members",
    appointedAtISO: "2025-09-14",
    independenceAttested: true,
    status: "Active",
  });

  // Member proposal
  await ctx.db.insert("memberProposals", {
    societyId,
    title: "Establish a community grants committee",
    text: "That the society create a standing committee to review and recommend community grant applications…",
    submittedByName: "Hannah Goldberg",
    submittedAtISO: "2026-03-15",
    signatureCount: 3,
    thresholdPercent: 5,
    eligibleVotersAtSubmission: 14,
    includedInAgenda: false,
    status: "MeetsThreshold",
  });

  // Donation receipts (charity)
  await ctx.db.insert("donationReceipts", {
    societyId,
    charityNumber: "888822177 RR0001",
    receiptNumber: "000001",
    donorName: "Vancouver Foundation",
    amountCents: 500000,
    eligibleAmountCents: 500000,
    receivedOnISO: "2025-12-20",
    issuedAtISO: "2026-01-05T10:00:00Z",
    location: "Vancouver, BC",
    isNonCash: false,
  });
  await ctx.db.insert("donationReceipts", {
    societyId,
    charityNumber: "888822177 RR0001",
    receiptNumber: "000002",
    donorName: "Ahmadi Family",
    amountCents: 100000,
    eligibleAmountCents: 100000,
    receivedOnISO: "2026-02-10",
    issuedAtISO: "2026-02-15T10:00:00Z",
    location: "Vancouver, BC",
    isNonCash: false,
  });

  const vancouverFoundationSourceId = await ctx.db.insert("fundingSources", {
    societyId,
    name: "Vancouver Foundation",
    sourceType: "Donor",
    status: "Active",
    contactName: "Community grants officer",
    email: "grants@example.foundation",
    expectedAnnualCents: 500000,
    committedCents: 500000,
    receivedToDateCents: 500000,
    currency: "CAD",
    startDate: "2025-12-20",
    restrictedPurpose: "Community arts programming",
    notes: "Major institutional funder tracked for donor acknowledgements and renewal planning.",
    createdAtISO: new Date().toISOString(),
    updatedAtISO: new Date().toISOString(),
  });
  await ctx.db.insert("fundingSourceEvents", {
    societyId,
    sourceId: vancouverFoundationSourceId,
    eventDate: "2025-12-20",
    kind: "Received",
    label: "Year-end community program contribution",
    amountCents: 500000,
    notes: "Receipt 000001 issued 2026-01-05.",
    createdAtISO: new Date().toISOString(),
    updatedAtISO: new Date().toISOString(),
  });
  const memberDuesSourceId = await ctx.db.insert("fundingSources", {
    societyId,
    name: "University student-fee remittance",
    sourceType: "Member dues",
    status: "Active",
    collectionAgentName: "University finance office",
    collectionModel: "third_party",
    memberDisclosureLevel: "aggregate_amount",
    estimatedMemberCount: 120,
    collectionFrequency: "semester",
    collectionScheduleNotes: "Collected for Fall and Winter semesters. Summer semester is excluded unless a special agreement is recorded.",
    nextExpectedCollectionDate: "2026-09-30",
    reconciliationCadence: "term",
    expectedAnnualCents: 300000,
    receivedToDateCents: 125000,
    currency: "CAD",
    startDate: "2025-04-01",
    notes: "Aggregate member-fee revenue collected by the university without a member-level remittance list.",
    createdAtISO: new Date().toISOString(),
    updatedAtISO: new Date().toISOString(),
  });
  await ctx.db.insert("fundingSourceEvents", {
    societyId,
    sourceId: memberDuesSourceId,
    eventDate: "2026-04-01",
    kind: "Received",
    label: "Spring term fee remittance",
    amountCents: 125000,
    memberCount: 50,
    periodStart: "2026-01-01",
    periodEnd: "2026-04-30",
    attributionStatus: "aggregate",
    createdAtISO: new Date().toISOString(),
    updatedAtISO: new Date().toISOString(),
  });

  // Employees
  await ctx.db.insert("employees", {
    societyId,
    firstName: "Amara",
    lastName: "Okonkwo",
    role: "Executive Director",
    startDate: "2022-04-01",
    employmentType: "FullTime",
    annualSalaryCents: 9200000,
    worksafeBCNumber: "WSBC-RCS-22841",
    cppExempt: false,
    eiExempt: false,
  });
  await ctx.db.insert("employees", {
    societyId,
    firstName: "Jordan",
    lastName: "Nakamura",
    role: "Programs Manager",
    startDate: "2023-08-15",
    employmentType: "FullTime",
    annualSalaryCents: 7800000,
    worksafeBCNumber: "WSBC-RCS-22841",
    cppExempt: false,
    eiExempt: false,
  });

  // Business registers (shared/demoData/businessRegisters.ts, as in the
  // in-browser demo): pay runs and remittances that match the payroll lines
  // in the bank feed, last year's T4 slips, the organization Visa and its
  // statements, two reserve GICs, and the deadlines they generate.
  {
    const staff = (await ctx.db.query("employees").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) as Array<Record<string, any>>;
    const registers = businessRegisterDemoRows({
      societyId,
      cardAccountId,
      restrictedFundId: fundRestrictionId,
      employees: staff
        .filter((row) => !row.endDate)
        .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)))
        .map((row) => ({ id: row._id, name: `${row.firstName} ${row.lastName}`, annualSalaryCents: row.annualSalaryCents })),
      treasurerName: "Priya Shah",
      feedTransactions: feedTransactions as any,
      idFor: seedRef,
      asOf: demoAsOf,
    });
    const writer = seedRowWriter(ctx);
    await writer.insert("documents", registers.documents);
    await writer.insert("payrollSettings", registers.payrollSettings);
    await writer.insert("payRuns", registers.payRuns);
    await writer.insert("payrollRemittances", registers.payrollRemittances);
    await writer.insert("payrollSlips", registers.payrollSlips);
    await writer.insert("corporateCards", registers.corporateCards);
    await writer.insert("cardStatements", registers.cardStatements);
    await writer.insert("investmentHoldings", registers.investmentHoldings);
    // The deadlines come from the register rows as stored (their keys name real ids).
    await syncRegisterDeadlines(ctx, societyId, demoAsOf);
  }

  // Records location notice
  await ctx.db.insert("recordsLocation", {
    societyId,
    address: "2187 Commercial Drive, Vancouver, BC (same as registered office)",
    noticePostedAtOffice: true,
    postedAtISO: "2024-01-10",
    computerProvidedForInspection: true,
    notes: "Electronic records accessible at the office on a dedicated kiosk.",
  });

  // Bylaw amendments — one filed (the article 14 e-meeting amendment from 2025), one in draft
  await ctx.db.insert("bylawAmendments", {
    societyId,
    title: "Article 14 — permit fully electronic general meetings",
    baseText:
      "14. Each general meeting must be held at a physical location in British Columbia. Members may not attend by electronic means.",
    proposedText:
      "14. A general meeting may be held in person, partly by electronic means, or fully by electronic means, provided the technology permits all participants to communicate with one another in real time. The board must include instructions for electronic participation in the meeting notice.",
    status: "Filed",
    createdByName: "Elena Vasquez",
    createdAtISO: "2025-07-12T00:00:00Z",
    updatedAtISO: "2025-10-03T00:00:00Z",
    consultationStartedAtISO: "2025-08-01T00:00:00Z",
    consultationEndedAtISO: "2025-09-13T00:00:00Z",
    resolutionPassedAtISO: "2025-09-14T00:00:00Z",
    votesFor: 9,
    votesAgainst: 1,
    abstentions: 0,
    filedAtISO: "2025-10-03T00:00:00Z",
    history: [
      { atISO: "2025-07-12T00:00:00Z", actor: "Elena Vasquez", action: "created", note: "Draft started by chair" },
      { atISO: "2025-08-01T00:00:00Z", actor: "Elena Vasquez", action: "consultation_started", note: "Open for member consultation" },
      { atISO: "2025-09-14T00:00:00Z", actor: "Theo Lafontaine", action: "resolution_passed", note: "For 9 · Against 1 · Abstain 0" },
      { atISO: "2025-10-03T00:00:00Z", actor: "Theo Lafontaine", action: "filed", note: "Filed via Societies Online (BC-BA-991203)" },
    ],
  });

  await ctx.db.insert("bylawAmendments", {
    societyId,
    title: "Article 9 — director term length",
    baseText:
      "9. A director's term begins at the AGM at which they are elected and ends at the close of the next AGM unless re-elected.",
    proposedText:
      "9. A director's term begins at the AGM at which they are elected and ends at the close of the second AGM thereafter, unless the director resigns earlier. Directors may serve up to three consecutive two-year terms before being required to step down for one year.",
    status: "Draft",
    createdByName: "Theo Lafontaine",
    createdAtISO: "2026-03-20T00:00:00Z",
    updatedAtISO: "2026-04-02T00:00:00Z",
    notes: "Governance Committee proposal — needs legal review before consultation.",
    history: [
      { atISO: "2026-03-20T00:00:00Z", actor: "Theo Lafontaine", action: "created", note: "Draft started" },
      { atISO: "2026-04-02T00:00:00Z", actor: "Elena Vasquez", action: "edited", note: "Tightened language on consecutive-term limit" },
    ],
  });

  // Written resolution (in lieu of meeting)
  await ctx.db.insert("writtenResolutions", {
    societyId,
    title: "Unanimous consent: bank signing authority update",
    text: "That Priya Shah and Elena Vasquez be authorized as co-signatories on the society's operating account at VanCity…",
    kind: "Special",
    circulatedAtISO: "2026-02-01",
    signatures: dirData.slice(0, 5).map(([f, l], i) => ({
      signerName: `${f} ${l}`,
      signedAtISO: new Date(Date.parse("2026-02-02") + i * 60000).toISOString(),
    })),
    requiredCount: 7,
    status: "Circulating",
  });

  const unbcWorkflowId = await ctx.db.insert("workflows", {
    societyId,
    recipe: "unbc_affiliate_id_request",
    name: "UNBC Affiliate ID Request",
    status: "paused",
    provider: "n8n",
    providerConfig: {
      externalWebhookUrl: "http://127.0.0.1:5678/webhook/societyer/unbc-affiliate-id",
      externalEditUrl: "http://127.0.0.1:5678/workflow",
    },
    nodePreview: [
      { key: "manual", type: "manual_trigger", label: "Launch manually", description: "A Societyer user starts the affiliate request.", status: "ready" },
      { key: "intake", type: "form", label: "Affiliate intake form", description: "Collects the fields that map to the UNBC AcroForm widgets.", status: "ready" },
      { key: "fill_pdf", type: "pdf_fill", label: "Fill UNBC ID PDF", description: "n8n calls Societyer's PDF fill endpoint using the configured local template path.", status: "needs_setup" },
      { key: "save_document", type: "document_create", label: "Save generated PDF", description: "Stores the generated affiliate request as a Societyer document.", status: "ready" },
      {
        key: "notify",
        type: "email",
        label: "Notify UNBC processing",
        description: "Queues an Outbox email to UNBC Employment Processing with the generated PDF attached.",
        status: "ready",
        config: {
          to: "employmentprocessing@unbc.ca",
          subject: "Completed affiliate status request form - {{intake.legal_first_name_of_affiliate}} {{intake.legal_last_name_of_affiliate}}",
          body: [
            "Hello,",
            "",
            "Please see the attached completed UNBC affiliate status request form for {{intake.legal_first_name_of_affiliate}} {{intake.legal_last_name_of_affiliate}}.",
            "",
            "The generated PDF is attached for processing.",
            "",
            "Thanks,",
            "{{intake.name_of_requesting_manager}}",
          ].join("\n"),
        },
      },
    ],
    trigger: { kind: "manual" },
    config: {
      pdfTemplateKey: "unbc_affiliate_id",
      emailTo: "employmentprocessing@unbc.ca",
      emailSubject: "Completed affiliate status request form - {{intake.legal_first_name_of_affiliate}} {{intake.legal_last_name_of_affiliate}}",
      emailBody: [
        "Hello,",
        "",
        "Please see the attached completed UNBC affiliate status request form for {{intake.legal_first_name_of_affiliate}} {{intake.legal_last_name_of_affiliate}}.",
        "",
        "The generated PDF is attached for processing.",
        "",
        "Thanks,",
        "{{intake.name_of_requesting_manager}}",
      ].join("\n"),
      sampleAffiliate: {
        "Legal First Name of Affiliate": "Sample",
        "Legal Middle Name of Affiliate": "A",
        "Legal Last Name of Affiliate": "Affiliate",
        "Current Mailing Address": "3333 University Way, Prince George, BC V2N 4Z9",
        "Emergency Contact(Name and Ph)": "Sample Contact 250 555 0100",
        "UNBC ID #": "000000000",
        "Birthdate of Affiliate (MM/DD/YYYY)": "01/01/1990",
        "Personal email address": "sample.affiliate@example.com",
        "Name of requesting Manager": "Sample Manager",
        "UNBC Department/Organization": "Sample Department",
        "Length of Affiliate status(lf known)": "1 year",
        ManagerPhone: "250-555-0101",
        "Manager Email": "manager@example.com",
        "Authorizing Name (if different from Manager)": "",
        "Date signed": "2026-04-18",
        "Check Box0": true,
        "Check Box1": false,
      },
    },
    createdByUserId: undefined,
  });

  const unbcGeneratedDocumentId = await ctx.db.insert("documents", {
    societyId,
    title: "UNBC Affiliate ID Request - Sample Affiliate",
    category: "WorkflowGenerated",
    fileName: "UNBC Affiliate ID Request - Sample Affiliate.pdf",
    mimeType: "application/pdf",
    fileSizeBytes: 0,
    retentionYears: 10,
    createdAtISO: "2026-04-18T19:32:00.000Z",
    flaggedForDeletion: false,
    tags: ["workflow-generated", "unbc-affiliate-id", "workflow-run:sample"],
  });

  await ctx.db.insert("pendingEmails", {
    societyId,
    workflowId: unbcWorkflowId,
    nodeKey: "notify",
    to: "employmentprocessing@unbc.ca",
    subject: "Completed affiliate status request form - Sample Affiliate",
    body: [
      "Hello,",
      "",
      "Please see the attached completed UNBC affiliate status request form for Sample Affiliate.",
      "",
      "The generated PDF is attached for processing.",
      "",
      "Thanks,",
      "Sample Manager",
    ].join("\n"),
    attachments: [
      {
        documentId: unbcGeneratedDocumentId,
        fileName: "UNBC Affiliate ID Request - Sample Affiliate.pdf",
      },
    ],
    status: "ready",
    createdAtISO: "2026-04-18T19:32:00.000Z",
    notes: "Queued by workflow UNBC Affiliate ID Request · node notify",
  });

  // Phase 1 of the motions migration (docs/motions-migration-finish-scope.md):
  // route every seeded minutes through the same dual-write a real save uses, so
  // demo data carries first-class `motions` rows and the ordered `motionIds`
  // that Phase 2 reads flip onto. Done as one uniform pass rather than at each
  // insert site.
  const seededMinutes = await ctx.db
    .query("minutes")
    .withIndex("by_society", (q: any) => q.eq("societyId", societyId))
    .collect();
  // The seed is a maintenance operation (token-gated on Convex, where the
  // caller has no user identity): the app helpers it reuses, which check
  // society membership, run as the demo society's owner.
  const ownerUserId = userIdsByName.get("Elena Vasquez");
  const seedCtx: PortableMutationCtx = {
    ...ctx,
    principal: { kind: "user", runtime: ctx.principal.runtime, assurance: "trusted-workspace", subject: "societyer-demo-seed", societyId: String(societyId), userId: String(ownerUserId) },
  };
  for (const rec of seededMinutes) {
    await syncMotionsForMinutes(seedCtx, {
      societyId,
      minutesId: rec._id,
      meetingId: rec.meetingId,
      motions: rec.motions ?? [],
    });
    // Phase 4: the embedded minutes.motions[] is deprecated — materialize it into
    // the table above, then clear it so no seeded doc carries it.
    await ctx.db.patch(rec._id, { motions: undefined });
  }

  // Agreements register (A5): signing-authority tiers and three synthetic
  // agreements — a lease expiring within 90 days, an ended funding agreement
  // linked to the gaming grant, and a print services agreement still being
  // negotiated whose signatures do not yet satisfy its tier.
  const agreementToday = todayDateOnly();
  const tiers = [
    { maxCents: 500000, signaturesRequired: 1, notes: "One signing officer up to $5,000" },
    { minCents: 500001, maxCents: 1000000, signaturesRequired: 2, notes: "Two signing officers from $5,001 to $10,000" },
    { minCents: 1000001, signaturesRequired: 2, roles: ["Board"], notes: "Board approval and two signing officers above $10,000" },
  ];
  for (const [personName, roleTitle] of [["Elena Vasquez", "President"], ["Priya Shah", "Treasurer"]] as const) {
    await ctx.db.insert("signingAuthorities", {
      societyId, personName, roleTitle, institutionName: "Vancity Credit Union", authorityType: "signing", tiers,
      effectiveDate: "2024-06-15", status: "Active", confidence: "High", createdAtISO: nowISO,
    });
  }
  const printMotion = (await ctx.db.query("motions").withIndex("by_society", (q: any) => q.eq("societyId", societyId)).collect())
    .find((motion: any) => /print vendor RFP/i.test(String(motion.text ?? "")));
  const agreementRows: Array<Record<string, any>> = [
    {
      title: "Community hall lease",
      kind: "lease",
      status: "active",
      agreementNumber: "CHA-2025-04",
      summary: "Lease of the main hall and two program rooms for programming, storage and the society office.",
      parties: [{ name: "Riverside Community Society", role: "us" }, { name: "Community Hall Association", role: "counterparty", contact: "Facility manager" }],
      ourSignatories: [{ name: "Elena Vasquez", title: "President", signedAtISO: "2025-03-20" }, { name: "Priya Shah", title: "Treasurer", signedAtISO: "2025-03-20" }],
      counterpartySignatories: [{ name: "Facility manager", title: "Community Hall Association" }],
      signedDate: "2025-03-20",
      effectiveDate: "2025-04-01",
      endDate: addDaysIso(agreementToday, 75),
      autoRenew: false,
      renewalNoticeDays: 60,
      terminationNoticeDays: 90,
      valueCents: 2160000,
      currency: "CAD",
      paymentTerms: "Monthly rent of $1,800 due on the first of each month.",
      reportingObligations: [{ id: "report-hall-needs", text: "Present the society's space, programming and accessibility needs to the landlord before the lease review.", dueDate: addDaysIso(agreementToday, 40), recurrence: "annual", recipient: "Community Hall Association", status: "not_started" }],
      governingLaw: "British Columbia",
      signedDocumentId: tenancyId,
      approvedAtMeetingId: boardMeeting,
      approvalNote: "Lease renewal terms reviewed and approved by the board.",
      reviewStatus: "Verified",
    },
    {
      title: "Community Gaming Grant funding agreement",
      kind: "funding",
      status: "active",
      parties: [{ name: "Riverside Community Society", role: "us" }, { name: "BC Community Gaming Grants", role: "funder" }],
      ourSignatories: [{ name: "Elena Vasquez", title: "President" }],
      effectiveDate: "2024-04-01",
      endDate: "2025-03-31",
      valueCents: 400000,
      currency: "CAD",
      deliverables: [{ id: "deliverable-gaming-programs", text: "Deliver the Community Hall programs described in the application.", dueDate: "2025-03-31", status: "accepted" }],
      reportingObligations: [{ id: "report-gaming-summary", text: "Summary report of gaming grant spending.", dueDate: "2025-06-30", status: "submitted", submittedAtISO: "2025-06-12" }],
      linkedGrantId: gamingGrantId,
      renewalDecision: { decision: "renew", decidedAtISO: "2025-02-15", notes: "Reapply in the next intake." },
      reviewStatus: "Verified",
    },
    {
      title: "Print services agreement",
      kind: "service",
      status: "negotiating",
      parties: [{ name: "Riverside Community Society", role: "us" }, { name: "Harbour Print Cooperative", role: "counterparty" }],
      ourSignatories: [{ name: "Priya Shah", title: "Treasurer" }],
      effectiveDate: addDaysIso(agreementToday, 10),
      endDate: addDaysIso(agreementToday, 375),
      autoRenew: true,
      renewalTermMonths: 12,
      renewalNoticeDays: 30,
      valueCents: 1250000,
      currency: "CAD",
      deliverables: [{ id: "deliverable-print-newsletter", text: "Quarterly newsletter print run (1,500 copies).", dueDate: addDaysIso(agreementToday, 45), owner: "Communications lead", status: "not_started" }],
      approvedAtMeetingId: boardMeeting,
      ...(printMotion ? { approvalMotionId: printMotion._id } : {}),
      confidential: true,
      reviewStatus: "Verified",
    },
  ];
  for (const row of agreementRows) {
    const agreementId = await ctx.db.insert("agreements", { ...row, societyId, createdAtISO: nowISO, updatedAtISO: nowISO });
    await syncAgreementDeadlines(seedCtx, (await ctx.db.get(agreementId)) as any, agreementToday);
  }

  // The three corporation personas of the demo banner ("Try another
  // organization type"), from the same generator as the in-browser demo.
  await seedCorporationDemos(ctx);

  return { societyId: String(societyId) };
}

/** Insert the BC, CBCA and OBCA demo corporations (shared/demoData/corporations.ts). */
export async function seedCorporationDemos(ctx: PortableMutationCtx): Promise<Record<string, string>> {
  const societyIds: Record<string, string> = {};
  for (const key of CORPORATION_DEMO_KEYS) {
    const demo = buildCorporationDemo(key, { idFor: (local) => seedRef("corporation", `${key}:${local}`) });
    const { societyId } = await insertCorporationDemo({
      insert: (table, doc) => ctx.db.insert(table, doc),
      patch: (id, doc) => ctx.db.patch(id, doc),
    }, demo);
    societyIds[key] = societyId;
  }
  return societyIds;
}

/**
 * Seed members who play each part in the invoicing story (keyed like the
 * in-browser demo's members, which carry different names).
 */
const SEED_INVOICE_MEMBERS: Record<DemoInvoiceMemberKey, string> = {
  mina: "Elena Vasquez",
  jordan: "Jordan Nakamura",
  priya: "Priya Shah",
  wei: "Wei Chen",
  grace: "Rosa Martinez",
  hannah: "Hannah Goldberg",
  noor: "Samuel Ahmadi",
  liam: "Liam O'Sullivan",
  devon: "Theo Lafontaine",
  avery: "Amara Okonkwo",
  sam: "Oliver Kim",
  fatima: "Fatima Al-Rashid",
};

/** Placeholder ids the shared generators emit; replaced by real ids on insert. */
const SEED_REF_PREFIX = "seed-ref:";
const seedRef = (kind: string, key: string) => `${SEED_REF_PREFIX}${kind}:${key}`;

/** Inserts generated rows in dependency order, swapping placeholder ids for the ids the database returns. */
function seedRowWriter(ctx: PortableMutationCtx) {
  const resolved = new Map<string, string>();
  const resolve = (value: unknown, path: string): unknown => {
    if (typeof value === "string") {
      if (!value.startsWith(SEED_REF_PREFIX)) return value;
      const id = resolved.get(value);
      if (!id) throw new Error(`Seed reference ${value} at ${path} was used before its row was inserted.`);
      return id;
    }
    if (Array.isArray(value)) return value.map((item, index) => resolve(item, `${path}[${index}]`));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item, `${path}.${key}`)]));
    }
    return value;
  };
  return {
    /** Swap placeholders already inserted for their ids (for patches written after the rows). */
    resolve: (value: unknown) => resolve(value, "patch"),
    async insert(table: string, rows: ReadonlyArray<Record<string, any>>) {
      const ids: string[] = [];
      for (const { _id, ...doc } of rows) {
        const id = await ctx.db.insert(table, resolve(doc, `${table}.${String(_id)}`) as Record<string, any>);
        if (typeof _id === "string") resolved.set(_id, id);
        ids.push(id);
      }
      return ids;
    },
  };
}

/** Fields of `after` that differ from `before` (removed fields patch to undefined). */
function changedFields(before: Record<string, any>, after: Record<string, any>) {
  const patch: Record<string, any> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === "_id") continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) patch[key] = after[key];
  }
  return patch;
}

type SeedFinanceDemoArgs = {
  societyId: string;
  connectionId: string;
  cashAccountId: string;
  grantAccountId: string;
  cardAccountId: string;
  facilitiesExpenseAccountId: string;
  fundRestrictionId: string;
  accountBalances: Record<string, number>;
  /** Bank-feed rows as stored, with their ids. */
  feedTransactions: Array<Record<string, any>>;
  owner: DemoFinancePerson;
  treasurer: DemoFinancePerson;
  secretary: DemoFinancePerson;
  receiptDocumentId: string;
  members: Record<DemoInvoiceMemberKey, DemoInvoiceMember>;
  plans: { regular: string; student: string };
  billAccounts: { payable: string; facilities: string; venue: string; utilities: string; program: string };
  financeCommitteeId: string;
};

/**
 * The demo books (shared/demoData/journals.ts), as in the in-browser demo:
 * the rest of the chart of accounts, one open fiscal period per fiscal year,
 * Books settings, the 2026-01-01 opening balances and a posted journal entry
 * per categorised bank line since then.
 */
async function seedDemoLedger(ctx: PortableMutationCtx, args: {
  societyId: string;
  connectionId: string;
  bankAccountIds: Record<DemoFeedAccountKey, string>;
  fundRestrictionId: string;
  treasurerId: string;
  feed: Parameters<typeof demoBalancesAt>[0];
  /** The stored bank-feed rows, with rule categories applied. */
  feedTransactions: Array<Record<string, unknown>>;
  asOf: string;
}) {
  const booksStart = "2026-01-01";
  const existing = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect();
  const idByCode = new Map(existing.filter((row) => row.code).map((row) => [String(row.code), String(row._id)]));
  for (const account of DEMO_LEDGER_ACCOUNTS) {
    if (idByCode.has(account.code)) continue;
    const parentCode = DEMO_LEDGER_ACCOUNTS.find((candidate) => candidate.key === account.parent)?.code;
    const id = await ctx.db.insert("financialAccounts", {
      societyId: args.societyId,
      connectionId: args.connectionId,
      externalId: `societyer:${account.code}`,
      code: account.code,
      name: account.name,
      currency: "CAD",
      accountType: account.accountType,
      subtype: account.subtype,
      balanceCents: 0,
      isRestricted: account.key === "restrictedNetAssets",
      sourceSystem: "societyer",
      normalBalance: account.normalBalance,
      ...(parentCode && idByCode.get(parentCode) ? { parentAccountId: idByCode.get(parentCode) } : {}),
    });
    idByCode.set(account.code, id);
  }
  const ledgerIds = Object.fromEntries(DEMO_LEDGER_ACCOUNTS.map((account) => [account.key, idByCode.get(account.code) as string])) as Record<DemoLedgerKey, string>;
  // Tie each demo budget line to the account its bank-feed category posts to (as the in-browser demo does).
  for (const line of await ctx.db.query("budgets").withIndex("by_society_fy", (q) => q.eq("societyId", args.societyId)).take(200)) {
    const key = DEMO_CATEGORY_ACCOUNTS[String(line.category)];
    if (!line.accountId && key && ledgerIds[key]) await ctx.db.patch(line._id, { accountId: ledgerIds[key] });
  }
  const periodIds = new Map<string, string>();
  for (const period of demoFiscalPeriods(booksStart, args.asOf)) {
    const { key: _key, ...doc } = period;
    periodIds.set(period.fiscalYear, await ctx.db.insert("accountingFiscalPeriods", { societyId: args.societyId, ...doc, createdAtISO: `${period.startDate}T00:00:00.000Z`, updatedAtISO: `${period.startDate}T00:00:00.000Z` }));
  }
  await ctx.db.insert("booksSettings", { societyId: args.societyId, ...demoBooksSettings(booksStart), createdAtISO: `${booksStart}T18:00:00.000Z`, updatedAtISO: `${booksStart}T18:00:00.000Z` });
  const feedKeyByAccount = new Map(Object.entries(args.bankAccountIds).map(([key, id]) => [id, key as DemoFeedAccountKey]));
  const journal = buildDemoJournal({
    transactions: args.feedTransactions
      .filter((row) => feedKeyByAccount.has(String(row.accountId)))
      .map((row) => ({ transactionId: String(row._id), account: feedKeyByAccount.get(String(row.accountId)) as DemoFeedAccountKey, date: String(row.date), description: String(row.description), amountCents: Number(row.amountCents), category: row.category ? String(row.category) : undefined, status: row.status ? String(row.status) : undefined, tagIds: Array.isArray(row.tagIds) ? row.tagIds.map(String) : undefined, lines: Array.isArray(row.lines) ? row.lines : undefined })),
    openingDate: booksStart,
    openingBalances: demoBalancesAt(args.feed, "2025-12-31"),
    asOf: args.asOf,
  });
  const accountId = (account: DemoFeedAccountKey | DemoLedgerKey) => (account in args.bankAccountIds ? args.bankAccountIds[account as DemoFeedAccountKey] : ledgerIds[account as DemoLedgerKey]);
  for (const entry of journal) {
    const at = `${entry.date}T19:00:00.000Z`;
    const entryId = await ctx.db.insert("journalEntries", {
      societyId: args.societyId,
      fiscalPeriodId: periodIds.get(entry.fiscalYear),
      date: entry.date,
      memo: entry.memo,
      source: entry.source,
      status: "posted",
      fiscalYear: entry.fiscalYear,
      createdByUserId: args.treasurerId,
      postedAtISO: at,
      createdAtISO: at,
      updatedAtISO: at,
    });
    for (const [index, line] of entry.lines.entries()) {
      await ctx.db.insert("journalLines", {
        societyId: args.societyId,
        journalEntryId: entryId,
        accountId: accountId(line.account),
        lineOrder: index,
        amountCents: line.amountCents,
        side: line.side,
        description: line.description,
        ...(line.programCode ? { programCode: line.programCode } : {}),
        ...(line.restrictedFund ? { fundRestrictionId: args.fundRestrictionId } : {}),
        ...(line.transactionId ? { financialTransactionId: line.transactionId } : {}),
        ...(line.tagIds?.length ? { tagIds: line.tagIds } : {}),
        createdAtISO: at,
        updatedAtISO: at,
      });
    }
  }
  // A draft started and deleted: its number is a gap, explained in the books change log (as in the static demo).
  const draftAt = `${DEMO_DELETED_DRAFT.date}T23:00:00.000Z`;
  const draftId = await ctx.db.insert("journalEntries", {
    societyId: args.societyId,
    date: DEMO_DELETED_DRAFT.date,
    memo: DEMO_DELETED_DRAFT.memo,
    source: "manual",
    status: "draft",
    createdByUserId: args.treasurerId,
    createdAtISO: draftAt,
    updatedAtISO: draftAt,
  });
  await ctx.db.delete(draftId);
}

/**
 * The invoicing demo in the books (shared/demoData/invoiceLedger.ts), as the
 * in-browser demo has it: Accounts receivable, GST/HST payable and
 * Undeposited funds, the GL account mapping on the invoice settings, the
 * entries the sent invoices and their payments posted, and the linked
 * deposits matched to their invoices. Runs after the demo ledger, so the
 * revenue accounts and fiscal periods exist.
 */
async function seedInvoiceLedger(ctx: PortableMutationCtx, args: { societyId: string; connectionId: string; treasurer: DemoFinancePerson }) {
  const writer = seedRowWriter(ctx);
  const booksStart = "2026-01-01";
  const bySociety = (table: string) => ctx.db.query(table).withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect();
  const accounts = await bySociety("financialAccounts");
  const idByCode = new Map(accounts.filter((row) => row.code).map((row) => [String(row.code), String(row._id)]));
  const chartAccount = async (code: string, name: string, accountType: string, subtype: string, normalBalance: string) =>
    idByCode.get(code) ?? (await ctx.db.insert("financialAccounts", {
      societyId: args.societyId,
      connectionId: args.connectionId,
      externalId: `societyer:${code}`,
      code,
      name,
      currency: "CAD",
      accountType,
      subtype,
      balanceCents: 0,
      isRestricted: false,
      sourceSystem: "societyer",
      normalBalance,
    }));
  const ledgerId = (key: DemoLedgerKey) => idByCode.get(DEMO_LEDGER_ACCOUNTS.find((account) => account.key === key)!.code)!;
  const periods = await bySociety("accountingFiscalPeriods");
  const settings = await bySociety("invoiceSettings");
  const data = invoiceLedgerDemoRows({
    societyId: args.societyId,
    accounts: {
      receivable: await chartAccount("1100", "Accounts receivable", "Asset", "receivable", "debit"),
      undeposited: await chartAccount("1050", "Undeposited funds", "Asset", "undeposited_funds", "debit"),
      taxPayable: await chartAccount("2300", "GST/HST payable", "Liability", "sales_tax_payable", "credit"),
      dues: ledgerId("dues"),
      programFees: ledgerId("programFees"),
      otherIncome: ledgerId("otherIncome"),
      donations: ledgerId("donations"),
    },
    invoices: await bySociety("invoices"),
    catalog: await bySociety("invoiceCatalogItems"),
    transactions: (await bySociety("financialTransactions")).filter((row) => String(row.externalId ?? "").startsWith("csv-invoice-")),
    booksStart: { openingBalanceDate: booksStart, booksStartDate: booksStart },
    treasurer: args.treasurer,
    idFor: (kind, key) => seedRef(kind, `invoice_ledger_${key}`),
    fiscalPeriodIdFor: (fiscalYear) => periods.find((period) => period.fiscalYear === fiscalYear)?._id,
  });
  await writer.insert("journalEntries", data.journalEntries);
  await writer.insert("journalLines", data.journalLines);
  for (const invoice of data.invoices) {
    if (typeof invoice.journalEntryId === "string") await ctx.db.patch(invoice._id, writer.resolve({ journalEntryId: invoice.journalEntryId, payments: invoice.payments }) as Record<string, unknown>);
  }
  const before = new Map((await bySociety("financialTransactions")).map((row) => [row._id, row]));
  for (const txn of data.transactions) {
    const patch = changedFields(before.get(txn._id) ?? {}, txn);
    if (Object.keys(patch).length) await ctx.db.patch(txn._id, patch);
  }
  for (const row of settings) await ctx.db.patch(row._id, data.mapping);
}

/**
 * The finance workflows (rules, statement periods, approval rules, claims) and
 * the invoicing demo, from the generators the in-browser demo uses.
 */
async function seedFinanceDemo(ctx: PortableMutationCtx, args: SeedFinanceDemoArgs) {
  const writer = seedRowWriter(ctx);
  const refs = {
    societyId: args.societyId,
    cashAccountId: args.cashAccountId,
    grantAccountId: args.grantAccountId,
    cardAccountId: args.cardAccountId,
    facilitiesExpenseAccountId: args.facilitiesExpenseAccountId,
    fundRestrictionId: args.fundRestrictionId,
    owner: args.owner,
    treasurer: args.treasurer,
    secretary: args.secretary,
    receiptDocumentId: args.receiptDocumentId,
    idFor: seedRef,
  };

  // Rules first: feed rows record the id of the rule that categorised them.
  const rules = demoTransactionRules(refs);
  const ruleIds = await writer.insert("transactionRules", rules);
  rules.forEach((rule, index) => (rule._id = ruleIds[index]));

  // Provenance and reconciliation flags are layered onto the stored rows (the
  // period fingerprints cover their real ids), then written back as patches.
  const before = new Map(args.feedTransactions.map((row) => [row._id, JSON.parse(JSON.stringify(row))]));
  const periods = applyDemoFinanceWorkflows(refs, args.feedTransactions, rules, args.accountBalances);
  // Tags before the feed rows that carry them: split lines, tags and review state.
  const tagRefs = { societyId: args.societyId, idFor: seedRef };
  await writer.insert("financeTagGroups", demoFinanceTagGroups(tagRefs));
  const tagIds = await writer.insert("financeTags", demoFinanceTags(tagRefs));
  const tagIdByRef = new Map(demoFinanceTags(tagRefs).map((tag, index) => [tag._id, tagIds[index]]));
  applyDemoLinesAndTags(args.feedTransactions, (key) => tagIdByRef.get(seedRef("tag", key))!);
  for (const row of args.feedTransactions) {
    const patch = changedFields(before.get(row._id), row);
    if (Object.keys(patch).length) await ctx.db.patch(row._id, patch);
  }
  for (const rule of rules as Array<(typeof rules)[number] & { lastAppliedAtISO?: string }>) {
    if (rule.lastAppliedAtISO) await ctx.db.patch(rule._id, { lastAppliedAtISO: rule.lastAppliedAtISO });
  }
  await writer.insert("reconciliationPeriods", periods);
  await writer.insert("expenseApprovalRules", demoExpenseApprovalRules(refs));
  await writer.insert("expenseClaimPolicy", [demoExpenseClaimPolicy(refs)]);
  await writer.insert("expenseReports", demoExpenseReports(refs));

  // Invoicing: customers and catalog before the invoices that name them, the
  // payment deposits before the payments linked to them, the series before
  // the invoices it issued.
  const invoicing = invoiceDemoRows({
    societyId: args.societyId,
    connectionId: args.connectionId,
    cashAccountId: args.cashAccountId,
    ownerName: args.owner.name,
    treasurerName: args.treasurer.name,
    members: args.members,
    plans: args.plans,
    idFor: seedRef,
    today: todayDateOnly(),
  });
  await writer.insert("accountingCounterparties", invoicing.accountingCounterparties);
  await writer.insert("invoiceCatalogItems", invoicing.invoiceCatalogItems);
  await writer.insert("financialTransactions", invoicing.financialTransactions);
  await writer.insert("invoiceSeries", invoicing.invoiceSeries);
  await writer.insert("invoices", invoicing.invoices);
  await writer.insert("invoiceSettings", invoicing.invoiceSettings);
  await writer.insert("memberSubscriptions", invoicing.memberSubscriptions);
  await writer.insert("organizationIdentifiers", invoicing.organizationIdentifiers);

  // Bills: vendors, then the bank lines and journal entries the bills point
  // at, then the bills. A linked bank line names its bill and an entry's key
  // carries the bill id, so those two are patched in once the bills exist.
  const billing = billDemoRows({
    societyId: args.societyId,
    connectionId: args.connectionId,
    cashAccountId: args.cashAccountId,
    accounts: args.billAccounts,
    fundRestrictionId: args.fundRestrictionId,
    owner: args.owner,
    treasurer: args.treasurer,
    secretary: args.secretary,
    idFor: seedRef,
    // The demo tags were written above with this writer, so their placeholders resolve.
    tagId: (key) => seedRef("tag", key),
  });
  const withoutBillRefs = <T extends Record<string, unknown>>(row: T, fields: string[]) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => !fields.includes(key))) as T;
  await writer.insert("accountingCounterparties", billing.accountingCounterparties);
  const billTxnIds = await writer.insert("financialTransactions", billing.financialTransactions.map((row) => withoutBillRefs(row, ["matchedId"])));
  const billEntryIds = await writer.insert("journalEntries", billing.journalEntries.map((row) => withoutBillRefs(row, ["sourceExternalId"])));
  await writer.insert("journalLines", billing.journalLines);
  const billIds = await writer.insert("bills", billing.bills);
  const realBillId = new Map(billing.bills.map((row, index) => [row._id, billIds[index]]));
  const swapBillId = (value: string) => {
    for (const [placeholder, id] of realBillId) value = value.split(placeholder).join(id);
    return value;
  };
  for (const [index, row] of billing.financialTransactions.entries()) {
    if (typeof row.matchedId === "string") await ctx.db.patch(billTxnIds[index], { matchedId: swapBillId(row.matchedId) });
  }
  for (const [index, row] of billing.journalEntries.entries()) {
    if (typeof row.sourceExternalId === "string") await ctx.db.patch(billEntryIds[index], { sourceExternalId: swapBillId(row.sourceExternalId) });
  }

  // Payment deposits and bill payments are real bank lines: operating
  // chequing's balance stays its opening balance plus the sum of its transactions.
  const deposits = invoicing.financialTransactions.reduce((sum, row) => sum + row.amountCents, 0);
  const billPayments = billing.financialTransactions.reduce((sum, row) => sum + Number(row.amountCents), 0);
  await ctx.db.patch(args.cashAccountId, { balanceCents: args.accountBalances[args.cashAccountId] + deposits + billPayments });

  // Banking (shared/demoData/banking.ts): account details and petty cash, a
  // receipt inbox picked from the feed, spend budgets and their claims.
  const banking = { ...refs, connectionId: args.connectionId, financeCommitteeId: args.financeCommitteeId, today: todayDateOnly() };
  const inbox = demoReceiptInbox(banking, args.feedTransactions as Array<Record<string, unknown> & { _id: string; accountId: string; date: string; amountCents: number }>);
  await writer.insert("financialAccounts", [demoPettyCashAccount(banking)]);
  await writer.insert("bankAccountProfiles", demoBankAccountProfiles(banking));
  await writer.insert("documents", inbox.documents);
  await writer.insert("receiptInboxItems", inbox.items);
  await writer.insert("spendBudgets", demoSpendBudgets(banking));
  await writer.insert("expenseReports", demoSpendBudgetClaims(banking));
}

export async function resetPortable(ctx: PortableMutationCtx): Promise<{ ok: boolean }> {
  await wipe(ctx);
  return { ok: true };
}

const CORPORATION_WIPE_ALREADY_LISTED = new Set([
  "activity", "tasks", "documents", "documentVersions", "deadlines", "filings", "meetings", "minutes", "directors", "users",
  "financials", "financialTransactions", "financialAccounts", "financialConnections", "budgets", "writtenResolutions", "agreements",
  "insurancePolicies", "recordsLocation", "archiveAccessions", "organizationIdentifiers",
]);

async function wipe(ctx: PortableMutationCtx) {
  const tables = [
    "activity",
    "tasks",
    "goals",
    "committeeMembers",
    "committees",
    "financials",
    "conflicts",
    "commitmentEvents",
    "commitments",
    "documents",
    "documentVersions",
    "deadlines",
    "filings",
    "filingBotRuns",
    "aiAgentAuditEvents",
    "aiAgentRuns",
    "recordLayouts",
    "workflowRuns",
    "workflows",
    "minutes",
    "motions",
    "transcripts",
    "transcriptionJobs",
    "agendaItems",
    "agendas",
    "meetings",
    "directors",
    "members",
    "fundingSourceEvents",
    "fundingSources",
    "memberSubscriptions",
    "membershipFeePeriods",
    "subscriptionPlans",
    "waveCacheStructures",
    "waveCacheResources",
    "waveCacheSnapshots",
    // Business registers
    "cardStatements",
    "corporateCards",
    "payrollRemittances",
    "payrollSlips",
    "recordsOfEmployment",
    "payRuns",
    "payrollSettings",
    "investmentHoldings",
    // Finance workflows, invoicing and bills (seedFinanceDemo)
    "bills",
    "journalLines",
    "journalEntries",
    "invoices",
    "customerCredits",
    "invoiceSeries",
    "invoiceCatalogItems",
    "invoiceSettings",
    "organizationIdentifiers",
    "accountingCounterparties",
    "expenseReports",
    "expenseApprovalRules",
    "expenseApprovalSettings",
    "expenseClaimPolicy",
    "approvalPolicyChanges",
    "reconciliationPeriods",
    "transactionRules",
    "financeTags",
    "financeTagGroups",
    "yearEndCloses",
    "adjustingEntries",
    "ledgerChanges",
    "booksSettings",
    "journalLines",
    "journalEntries",
    "accountingFiscalPeriods",
    "fundRestrictions",
    // Banking (seedFinanceDemo)
    "bankAccountProfiles",
    "receiptInboxItems",
    "spendBudgets",
    // Seeded since the wipe list was written; without them a re-run duplicated them.
    "programStatements",
    "grantTransactions",
    "grants",
    "pendingEmails",
    "financialTransactions",
    "financialAccounts",
    "financialConnections",
    "budgets",
    "signatures",
    "notifications",
    "notificationReceipts",
    "notificationPrefs",
    "notificationRules",
    "users",
    // Priority A/B additions
    "inspections",
    "directorAttestations",
    "writtenResolutions",
    "agmRuns",
    "noticeDeliveries",
    "insurancePolicies",
    "agreements",
    "signingAuthorities",
    "pipaTrainings",
    "proxies",
    "auditorAppointments",
    "memberProposals",
    "donationReceipts",
    "employees",
    "courtOrders",
    "recordsLocation",
    "sourceEvidence",
    "secretVaultItems",
    "archiveAccessions",
    "bylawAmendments",
    // Corporation demos (seedCorporationDemos).
    ...CORPORATION_DEMO_TABLE_ORDER.filter((table) => !CORPORATION_WIPE_ALREADY_LISTED.has(table)),
    "societies",
  ];
  // Stored balances and change counters follow the journal (shared/functions/ledgerWriter.ts): last, after the lines.
  tables.push("bankAccountMergeMoves", "ledgerBalances", "ledgerCashFlows", "ledgerRollupStates", "financeRevisions");
  for (const t of tables) {
    const rows = await ctx.db.query(t).collect();
    for (const r of rows) await ctx.db.delete(r._id);
  }
  // The writer cached counter rows deleted just now; the seed writes new ones.
  invalidateLedgerCaches(ctx.db);
}

function inferSeedAgendaItemType(title: string) {
  const lower = title.toLowerCase();
  if (lower.includes("motion") || lower.includes("adopt") || lower.includes("approve") || lower.includes("resolution") || lower.includes("election")) return "motion";
  if (lower.includes("report") || lower.includes("financial")) return "report";
  if (lower.includes("break")) return "break";
  if (/\bin[ -]?camera|executive session|closed session\b/.test(lower)) return "executive_session";
  return "discussion";
}

/** A stable date 1 to `yearsBack` years before `asOf`, chosen by `key`. */
function deterministicPastDate(key: string, asOf: string, yearsBack: number) {
  const rng = createRng(key);
  return addDays(asOf, -(365 * rng.int(1, yearsBack) - rng.int(0, 364)));
}
