/**
 * A trusted service principal for finance work nobody clicked: Stripe's
 * webhook (convex/onlinePayments.ts) and the daily recurring-entry and
 * depreciation runs (convex/recurringSchedules.ts). It acts for one workspace
 * as one of its members (who set the work up, else an Owner), with finance
 * read and write scopes only.
 */
import type { DatabaseReader } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { makeCapabilities } from "../../shared/portable/capabilities";
import type { PortableMutationCtx } from "../../shared/portable/ctx";
import { isDeletionPending } from "../../shared/workspaceDeletionLock";
import { convexPortableDb } from "./portable";

type Reader = DatabaseReader;

/** The member the work runs as: `preferredUserId` while still an active member, else an active Owner. */
export async function serviceActorFor(db: Reader, societyId: string, preferredUserId?: string): Promise<string | null> {
  const society = await db.get(societyId as Id<"societies">);
  if (!society || isDeletionPending(society)) return null;
  const members = await db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId as Id<"societies">)).collect();
  const active = members.filter((user) => !user.status || user.status === "Active");
  const preferred = preferredUserId ? active.find((user) => String(user._id) === preferredUserId) : undefined;
  const owner = active.find((user) => user.role === "Owner") ?? active.find((user) => user.role === "Admin");
  const chosen = preferred ?? owner;
  return chosen ? String(chosen._id) : null;
}

export function financeServiceContext(db: object, input: { societyId: string; actorUserId: string; subject: string }): PortableMutationCtx {
  return {
    db: convexPortableDb(db),
    principal: {
      kind: "service",
      runtime: "convex-hosted",
      assurance: "trusted-internal",
      subject: input.subject,
      societyId: input.societyId,
      actorUserId: input.actorUserId,
      scopes: ["financials:read", "financials:write"],
    },
    capabilities: makeCapabilities({}),
    runQuery: async () => {
      throw new Error("Nested queries are not available to finance service work.");
    },
    runMutation: async () => {
      throw new Error("Nested mutations are not available to finance service work.");
    },
  };
}
