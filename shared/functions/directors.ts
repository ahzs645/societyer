import {createContact, addEvent, observe, reviewMatch} from "./personHistory";
import {exactDay,requireEvidence} from "../evidenceReview";
/**
 * PORTABLE FUNCTIONS: the directors domain (list / create / update / remove).
 *
 * Straight CRUD over `ctx.db`. Each handler runs unchanged on hosted Convex, the
 * local Dexie runtime, and the convex-test oracle.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "./access";
import { assertValid, directorProblems } from "../registerValidation";
import { todayDateOnly } from "../dateOnly";
import { requirePermissionPortable } from "./permissions";
import { directorConsentAssessments } from "./businessEvidence";
import { consentStateSatisfied, type DirectorConsentState } from "../directorConsentRecords";
import { roleHoldersInOffice } from "../societyRenderContext";
import { roleHolderOfficerTitles } from "../orgHubOptions";

export interface DirectorCreateArgs {
  societyId: string;
  memberId?: string;
  firstName: string;
  lastName: string;
  email?: string;
  aliases?: string[];
  position: string;
  isBCResident: boolean;
  residentCanadianStatus?: "yes" | "no" | "unknown";
  residentCanadianEvidence?: string;
  termStart: string;
  termEnd?: string;
  /**
   * Ignored: consent to act is recorded in the consent register
   * (`directorConsents`), never asserted by creating a director. Kept so
   * older clients that still send it are accepted.
   */
  consentOnFile?: boolean;
  status: string;
  notes?: string;
}

export interface DirectorPatch {
  /**
   * Why the position is changing. A correction fixes a register mistake and
   * needs no evidence; a change needs its effective day, and its source
   * (resolution or minutes) can follow later: without one the history entry
   * is kept as pending evidence rather than blocking the edit.
   */
  positionChangeEvidence?: { kind?: "correction" | "change"; effectiveDate?: string; sourceUrl?: string; sourceReference?: string; reviewStatus?: string };
  firstName?: string;
  lastName?: string;
  memberId?: string;
  email?: string;
  aliases?: string[];
  position?: string;
  isBCResident?: boolean;
  residentCanadianStatus?: "yes" | "no" | "unknown";
  residentCanadianEvidence?: string;
  termStart?: string;
  termEnd?: string;
  /**
   * Not a way to assert consent. `true` is ignored; `false` (the drawer's
   * "Clear flag" for a pre-register mark) resets the flag to what the consent
   * register supports, which is false unless a verified consent is current.
   */
  consentOnFile?: boolean;
  resignedAt?: string;
  status?: string;
  notes?: string;
}

export async function directorsList(ctx: PortableQueryCtx, { societyId, officerAsOf, includeProposedOfficers }: {
  societyId: string;
  officerAsOf?: string;
  includeProposedOfficers?: boolean;
}) {
  await requireSocietyMembership(ctx, societyId);
  const directors = await ctx.db
    .query("directors")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  if (officerAsOf === undefined) return directors;

  await requirePermissionPortable(ctx, societyId, "directors:read");
  if (includeProposedOfficers) await requirePermissionPortable(ctx, societyId, "documents:read");
  if (!exactDay(officerAsOf)) throw new Error("Choose a valid org chart date.");
  const officers = await ctx.db.query("roleHolders")
    .withIndex("by_society_role", (q) => q.eq("societyId", societyId).eq("roleType", "officer"))
    .collect();
  const titlesByPerson = new Map<string, Set<string>>();
  const proposalsByPerson = new Map<string, Set<string>>();
  const inOffice = roleHoldersInOffice(officers.filter((officer) => ["current", "former"].includes(officer.status)), "officer", officerAsOf);
  const proposals = includeProposedOfficers ? officers.filter((officer) => officer.status === "proposed") : [];
  for (const [rows, byPerson] of [[inOffice, titlesByPerson], [proposals, proposalsByPerson]] as const) {
    for (const officer of rows) {
      if (!officer.directoryPersonId) continue;
      const personId = String(officer.directoryPersonId);
      const titles = byPerson.get(personId) ?? new Set<string>();
      roleHolderOfficerTitles({
        officerTitle: officer.officerTitle,
        officerDisplayTitle: officer.officerDisplayTitle,
        additionalOfficerTitles: officer.additionalOfficerTitles,
      }).forEach((title) => titles.add(title));
      byPerson.set(personId, titles);
    }
  }
  return directors.map((director) => ({
    ...director,
    officerTitles: [...(titlesByPerson.get(String(director.directoryPersonId)) ?? [])],
    ...(includeProposedOfficers ? { proposedOfficerTitles: [...(proposalsByPerson.get(String(director.directoryPersonId)) ?? [])] } : {}),
  }));
}

export async function directorCreate(ctx: PortableMutationCtx, args: DirectorCreateArgs): Promise<string> {
  await requireSocietyMembership(ctx, args.societyId);
  if (args.memberId) await getOwned(ctx, "members", args.memberId, args.societyId);
  assertValid(directorProblems(args), "Director");
  // A new director has no consent on file until the consent register verifies one.
  return ctx.db.insert("directors", { ...args, consentOnFile: false, firstName: args.firstName.trim(), lastName: args.lastName.trim(), email: args.email?.trim() || undefined });
}

/**
 * Each director's consent evidence state, derived from the consent register on
 * the organization's today (shared/directorConsentRecords.ts). Reads every
 * register entry, including ones citing documents the reader can't open; only
 * the state and entry ids are returned.
 */
export interface DirectorConsentStateRow {
  directorId: string;
  state: DirectorConsentState;
  currentId?: string;
  upcomingId?: string;
  upcomingEffectiveDate?: string;
  basisNotAccepted?: boolean;
  basisNotAcceptedReason?: string;
}

export async function directorConsentStates(ctx: PortableQueryCtx, { societyId }: { societyId: string }): Promise<DirectorConsentStateRow[]> {
  await requirePermissionPortable(ctx, societyId, "directors:read");
  const directors = await ctx.db.query("directors").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const assessments = await directorConsentAssessments(ctx, societyId, directors.map((row) => ({ _id: String(row._id), consentOnFile: Boolean(row.consentOnFile) })));
  return directors.map((row) => {
    const assessment = assessments.get(String(row._id));
    const out: DirectorConsentStateRow = { directorId: String(row._id), state: assessment?.state ?? "none" };
    if (assessment?.current) out.currentId = assessment.current._id;
    if (assessment?.upcoming) {
      out.upcomingId = assessment.upcoming._id;
      out.upcomingEffectiveDate = assessment.upcoming.effectiveDate;
    }
    if (assessment?.basisNotAccepted) out.basisNotAccepted = true;
    if (assessment?.basisNotAcceptedReason) out.basisNotAcceptedReason = assessment.basisNotAcceptedReason;
    return out;
  });
}

export async function directorUpdate(ctx: PortableMutationCtx, { id, patch }: { id: string; patch: DirectorPatch }): Promise<void> {
  const authorizedRow = await requireOwnedRow(ctx, "directors", id);
  const societyId = String(authorizedRow.societyId);
  if (patch.memberId){const member=await getOwned(ctx,"members",patch.memberId,societyId);if(authorizedRow.directoryPersonId&&member.directoryPersonId&&authorizedRow.directoryPersonId!==member.directoryPersonId)throw new Error("The selected member has a different confirmed person identity.");}
  // Consent to act can't be asserted by editing the director: the flag follows
  // the consent register. Clearing it resets it to what the register supports.
  const {positionChangeEvidence,consentOnFile:requestedConsent,...edits}=patch;
  const values: Omit<DirectorPatch,"positionChangeEvidence"> = { ...edits };
  if (requestedConsent === false) {
    const assessment = (await directorConsentAssessments(ctx, societyId, [{ _id: id, consentOnFile: false }])).get(id);
    values.consentOnFile = consentStateSatisfied(assessment?.state);
  }
  assertValid(directorProblems({ ...authorizedRow, ...values }), "Director");
  if(patch.position!==undefined&&patch.position!==authorizedRow.position){
    const changeKind=positionChangeEvidence?.kind??"change";
    if(changeKind==="correction"){
      await recordPositionCorrection(ctx,{societyId,id,row:authorizedRow,position:patch.position});
      await ctx.db.patch(id, values);
      return;
    }
    if(!positionChangeEvidence||!exactDay(positionChangeEvidence.effectiveDate))throw new Error("Choose the day the position change took effect, or mark it as correcting a mistake.");
    if(positionChangeEvidence.effectiveDate>todayDateOnly())throw new Error("Record a future appointment in history; the current register changes when it takes effect.");
    const hasSource=Boolean(positionChangeEvidence.sourceUrl?.trim());
    if(!hasSource){
      // No resolution or minutes on hand yet: change the register and keep the history entry pending its evidence.
      await recordUnsourcedPositionChange(ctx,{societyId,id,row:authorizedRow,position:patch.position,effectiveDate:positionChangeEvidence.effectiveDate});
      await ctx.db.patch(id, values);
      return;
    }
    requireEvidence({...positionChangeEvidence,sourceReference:positionChangeEvidence.sourceReference?.trim()||"Linked source"});
    const linkedMember=authorizedRow.memberId?await getOwned(ctx,"members",authorizedRow.memberId,societyId):null;
    const personId=authorizedRow.directoryPersonId??linkedMember?.directoryPersonId??await createContact(ctx,{societyId,fullName:`${authorizedRow.firstName} ${authorizedRow.lastName}`.trim(),sourceKey:`director:${id}`});
    const source={sourceUrl:positionChangeEvidence.sourceUrl,sourceReference:positionChangeEvidence.sourceReference?.trim()||"Linked source",reviewStatus:'verified'};
    if(!authorizedRow.directoryPersonId){
      const existingOccurrences=await ctx.db.query('personOccurrences').withIndex('by_record',q=>q.eq('societyId',societyId).eq('recordTable','directors').eq('recordId',id)).collect();
      const occurrenceId=existingOccurrences[0]?._id??await observe(ctx,{societyId,observation:{occurrenceKey:`register:directors:${id}`,recordTable:'directors',recordId:id,personName:`${authorizedRow.firstName} ${authorizedRow.lastName}`,context:'Director register identity',observedDate:positionChangeEvidence.effectiveDate,...source}});
      await reviewMatch(ctx,{societyId,occurrenceId,personId,status:'verified',rationale:'Director selected deliberately for the cited position-change record.',source});
    }
    const scope=`director:${id}`;
    const events=await ctx.db.query('personHistoryEvents').withIndex('by_person',q=>q.eq('societyId',societyId).eq('personId',personId)).collect();
    const preceding=events.filter(e=>e.kind==='role'&&e.scope===scope&&e.reviewStatus==='verified').sort((a,b)=>b.effectiveDate.localeCompare(a.effectiveDate))[0];
    await addEvent(ctx,{societyId,personId,event:{eventKey:`director:${id}:previous:${positionChangeEvidence.effectiveDate}:${authorizedRow.position}`,kind:'observation',scope,title:`Prior register position: ${authorizedRow.position}`,value:authorizedRow.position,effectiveDate:positionChangeEvidence.effectiveDate,transition:'observed',details:'Preserved before this edit. The previous position start and end dates require evidence. Prior register snapshot: '+JSON.stringify(authorizedRow),...source,reviewStatus:'pending'}});
    await addEvent(ctx,{societyId,personId,event:{eventKey:`director:${id}:role:${positionChangeEvidence.effectiveDate}:${patch.position}`,kind:'role',scope,title:`Position changed to ${patch.position}`,value:patch.position,effectiveDate:positionChangeEvidence.effectiveDate,transition:'changed',...(preceding?{supersedesEventId:preceding._id}:{}),...source}});
  }
  await ctx.db.patch(id, values);
}

export async function directorRemove(ctx: PortableMutationCtx, { id }: { id: string }): Promise<void> {
  await requireOwnedRow(ctx, "directors", id);
  throw new Error("The director register keeps term history. Record a resignation or removal date instead.");
}

export async function endTerms(ctx: PortableMutationCtx, {societyId, ids, termEnd, status}: {
  societyId:string; ids:string[]; termEnd:string; status:"Resigned"|"Removed";
}) {
  await requirePermissionPortable(ctx, societyId, "directors:write");
  if (!Array.isArray(ids) || !ids.length || ids.length > 50 || new Set(ids).size !== ids.length) throw new Error("Select up to 50 directors.");
  if (!exactDay(termEnd) || termEnd > todayDateOnly() || !["Resigned","Removed"].includes(status)) {
    throw new Error("Choose the day the term ended and how the director left office.");
  }
  for (const id of ids) {
    const row = await getOwned(ctx, "directors", id, societyId);
    if (row.status !== "Active" || termEnd < row.termStart) throw new Error("Check each director’s current status and term start.");
    await directorUpdate(ctx, {id, patch: {status,termEnd}});
  }
}

type PositionEditArgs = { societyId: string; id: string; row: Record<string, any>; position: string };

/** The director's person, for history; a new contact when none is linked yet (its identity stays unconfirmed). */
async function directorPerson(ctx: PortableMutationCtx, { societyId, id, row }: Omit<PositionEditArgs, "position">): Promise<string> {
  if (row.directoryPersonId) return String(row.directoryPersonId);
  const member = row.memberId ? await getOwned(ctx, "members", row.memberId, societyId) : null;
  if (member?.directoryPersonId) return String(member.directoryPersonId);
  return createContact(ctx, { societyId, fullName: `${row.firstName} ${row.lastName}`.trim(), sourceKey: `director:${id}` });
}

/** History evidence for an edit made in Societyer without an outside source: pending, never verified. */
function registerEditSource(id: string, key: string, reference: string) {
  return { sourceExternalIds: [`societyer:directors:${id}:${key}`], sourceReference: reference, reviewStatus: "pending" as const };
}

/** A register mistake fixed (the position was never the old value): an observation in history, no evidence needed. */
async function recordPositionCorrection(ctx: PortableMutationCtx, { societyId, id, row, position }: PositionEditArgs) {
  const personId = await directorPerson(ctx, { societyId, id, row });
  const today = todayDateOnly();
  const key = `correction:${today}:${row.position}:${position}`;
  await addEvent(ctx, { societyId, personId, event: {
    eventKey: `director:${id}:${key}`, kind: "observation", scope: `director:${id}`,
    title: `Position corrected from ${row.position} to ${position}`, value: position, effectiveDate: today, transition: "observed",
    details: `The register said ${row.position}; corrected to ${position} as a data-entry fix, not a change of office.`,
    ...registerEditSource(id, key, "Director register correction"),
  } });
}

/** A real position change without its resolution or minutes yet: dated, kept pending its evidence. */
async function recordUnsourcedPositionChange(ctx: PortableMutationCtx, { societyId, id, row, position, effectiveDate }: PositionEditArgs & { effectiveDate: string }) {
  const personId = await directorPerson(ctx, { societyId, id, row });
  const key = `role:${effectiveDate}:${position}`;
  await addEvent(ctx, { societyId, personId, event: {
    eventKey: `director:${id}:${key}`, kind: "role", scope: `director:${id}`,
    title: `Position changed to ${position}`, value: position, effectiveDate, transition: "changed",
    details: `Changed from ${row.position}. Add the resolution or minutes to confirm it.`,
    ...registerEditSource(id, key, "Director register edit (source to follow)"),
  } });
}
