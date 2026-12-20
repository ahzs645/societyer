import { defineTable } from "convex/server";
import { v } from "convex/values";

export const recoverySettings = {
  days: v.union(v.literal(7), v.literal(30), v.literal(60), v.literal(90)),
  automatic: v.boolean(),
  managersOnly: v.array(v.string()),
  purgeAdmins: v.array(v.id("users")),
  emptyAdmins: v.array(v.id("users")),
};

export const recycleBinTables = {
  recyclePolicies: defineTable({ societyId: v.id("societies"), ...recoverySettings }).index("by_society", [
    "societyId",
  ]),
  // No copies of private notes, file contents or record titles. The first
  // reference owns the group. The remaining rows return with that record.
  recycleEntries: defineTable({
    societyId: v.id("societies"),
    removedBy: v.string(),
    removedByName: v.string(),
    removedAt: v.number(),
    invoiceSequence: v.optional(v.number()),
    expiresAt: v.number(),
    dueAt: v.optional(v.number()),
    hold: v.optional(v.string()),
    links: v.array(
      v.object({
        id: v.union(v.id("tasks"), v.id("documents"), v.id("grantApplications"), v.id("billingQuotes")),
        field: v.union(
          v.literal("meetingId"),
          v.literal("goalId"),
          v.literal("convertedInvoiceId"),
          v.literal("grantId"),
          v.literal("linkedGrantId"),
        ),
        changedAt: v.optional(v.string()),
        agendaItemId: v.optional(v.id("agendaItems")),
      }),
    ),
    refs: v.array(v.object({ table: v.string(), id: v.string() })),
  })
    .index("by_society", ["societyId", "removedAt"])
    .index("by_invoice_sequence", ["societyId", "invoiceSequence"])
    .index("by_actor", ["societyId", "removedBy", "removedAt"])
    .index("by_due", ["dueAt"])
    .index("by_workspace_due", ["societyId", "dueAt"]),
};
