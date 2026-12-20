import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { directorsList, directorConsentStates, directorCreate, directorUpdate, directorRemove, endTerms as endTermsPortable } from "../shared/functions/directors";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import * as rosterPromotionModule from "../shared/functions/rosterPromotion";

export const list = authorizedQuery("directors:list", query)({
  args: { societyId: v.id("societies"), officerAsOf: v.optional(v.string()), includeProposedOfficers: v.optional(v.boolean()) },
  returns: v.any(),
  handler: async (ctx, args) => directorsList(await toPortableQueryCtx(ctx), args),
});

export const consentStates = authorizedQuery("directors:consentStates", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => directorConsentStates(await toPortableQueryCtx(ctx), args),
});

export const create = authorizedMutation("directors:create", mutation)({
  args: {
    societyId: v.id("societies"),
    memberId: v.optional(v.id("members")),
    firstName: v.string(),
    lastName: v.string(),
    email: v.optional(v.string()),
    aliases: v.optional(v.array(v.string())),
    position: v.string(),
    isBCResident: v.boolean(),
    residentCanadianStatus: v.optional(v.union(v.literal("yes"), v.literal("no"), v.literal("unknown"))),
    residentCanadianEvidence: v.optional(v.string()),
    termStart: v.string(),
    termEnd: v.optional(v.string()),
    // Ignored: consent is recorded in the consent register (directorConsents).
    consentOnFile: v.optional(v.boolean()),
    status: v.string(),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => directorCreate(await toPortableMutationCtx(ctx), args),
});

export const update = authorizedMutation("directors:update", mutation)({
  args: {
    id: v.id("directors"),
    patch: v.object({
      positionChangeEvidence:v.optional(v.object({
        // "correction": the register was wrong (a typo); "change": the position actually changed.
        kind:v.optional(v.union(v.literal("correction"),v.literal("change"))),
        effectiveDate:v.optional(v.string()),
        sourceUrl:v.optional(v.string()),
        sourceReference:v.optional(v.string()),
        reviewStatus:v.optional(v.string()),
      })),
      firstName: v.optional(v.string()),
      lastName: v.optional(v.string()),
      memberId: v.optional(v.id("members")),
      email: v.optional(v.string()),
      aliases: v.optional(v.array(v.string())),
      position: v.optional(v.string()),
      isBCResident: v.optional(v.boolean()),
      residentCanadianStatus: v.optional(v.union(v.literal("yes"), v.literal("no"), v.literal("unknown"))),
      residentCanadianEvidence: v.optional(v.string()),
      termStart: v.optional(v.string()),
      termEnd: v.optional(v.string()),
      consentOnFile: v.optional(v.boolean()),
      resignedAt: v.optional(v.string()),
      status: v.optional(v.string()),
      notes: v.optional(v.string()),
    }),
  },
  returns: v.any(),
  handler: async (ctx, args) => directorUpdate(await toPortableMutationCtx(ctx), args),
});

export const endTerms = authorizedMutation("directors:endTerms", mutation)({
  args: { societyId:v.id("societies"), ids:v.array(v.id("directors")), termEnd:v.string(), status:v.union(v.literal("Resigned"),v.literal("Removed")) },
  returns: v.null(),
  handler: async (ctx, args) => endTermsPortable(await toPortableMutationCtx(ctx), args),
});

export const remove = authorizedMutation("directors:remove", mutation)({
  args: { id: v.id("directors") },
  returns: v.any(),
  handler: async (ctx, args) => directorRemove(await toPortableMutationCtx(ctx), args),
});

// P16: promote source board-roster observations to the director register (pending review).
export const rosterSuggestions = authorizedQuery("directors:rosterSuggestions", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => rosterPromotionModule.rosterSuggestions(await toPortableQueryCtx(ctx), args),
});

export const promoteRosterObservation = authorizedMutation("directors:promoteRosterObservation", mutation)({
  args: { seatId: v.id("organizationSeats"), observationId: v.string(), termStart: v.optional(v.string()), position: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => rosterPromotionModule.promoteRosterObservation(await toPortableMutationCtx(ctx), args),
});
