// Phase 1 live-runtime test: the REAL StaticConvexClient executes the async
// portable handler against its Dexie-backed ctx.db, with React-style reactivity.
//
// Unlike check-portable-runtime.ts (which drives the engines directly), this
// drives the actual client the app uses — proving query()/watchQuery() route a
// registered portable function (legalOperations:votingPower) through the
// PortableRuntime, cache the result synchronously for useQuery, and recompute
// when the store changes.

import assert from "node:assert/strict";

import { StaticConvexClient } from "../src/lib/staticConvex";
import type { PortableDoc } from "../shared/portable/index";
import { portableTestSeed } from "./portable-test-fixture";

const societyId = "soc_riverside";
const companyIdentity = { entityType: "corporation__business_", jurisdictionCode: "CA-FED-CBCA", actFormedUnder: "canada_business_corporations_act" };
function buildSeed(): Record<string, PortableDoc[]> {
  return {
    ...portableTestSeed(societyId),
    societies: [{ _id: societyId, name: "Riverside Holdings Inc.", ...companyIdentity }],
    rightsClasses: [
      { _id: "classA", societyId, className: "Class A", votesPerShare: 10 },
      { _id: "classB", societyId, className: "Class B", votingRights: "Non-Voting" },
    ],
    roleHolders: [
      { _id: "rh_alice", societyId, fullName: "Alice Stone", directoryPersonId: "p_alice" },
      { _id: "rh_vane", societyId, fullName: "Vane Holdings Ltd.", directoryPersonId: "p_vane" },
      { _id: "rh_tim", societyId, fullName: "Tim Young", directoryPersonId: "p_tim" },
      { _id: "rh_carol", societyId, fullName: "Carol Reed", directoryPersonId: "p_carol" },
    ],
    peopleDirectory: [
      { _id: "p_alice", isIndividual: true, atAgeOfMajority: true },
      { _id: "p_vane", isIndividual: false },
      { _id: "p_tim", isIndividual: true, atAgeOfMajority: false },
      { _id: "p_carol", isIndividual: true, atAgeOfMajority: true },
    ],
    rightsHoldings: [
      { _id: "h1", societyId, holderKey: "alice", holderRoleHolderId: "rh_alice", rightsClassId: "classA", quantity: 100, status: "current" },
      { _id: "h2", societyId, holderKey: "vane", holderRoleHolderId: "rh_vane", rightsClassId: "classA", quantity: 50, status: "current" },
      { _id: "h3", societyId, holderKey: "tim", holderRoleHolderId: "rh_tim", rightsClassId: "classA", quantity: 10, status: "current" },
      { _id: "h4", societyId, holderKey: "carol", holderRoleHolderId: "rh_carol", rightsClassId: "classB", quantity: 300, status: "current" },
    ],
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

const client = new StaticConvexClient({ seed: buildSeed(), databaseName: "portable-live-test" });

// === 1. one-shot query() routes through the portable runtime (async) ==========
{
  const result: any = await client.query("legalOperations:votingPower", { societyId });
  assert.equal(result.totalVotes, 1600, "query() should return the portable handler's roll-up");
  assert.deepEqual(result.eligibleSigners.map((h: any) => h.holderKey), ["alice"]);
  console.log("✓ client.query() executes the async portable handler live (totalVotes=1600)");
}

// === 2. watchQuery(): loading now, authorized async result + notify next ===
const watch = client.watchQuery("legalOperations:votingPower", { societyId });
{
  // Synchronous first read cannot expose fixture data before authorization.
  const initial: any = watch.localQueryResult();
  assert.equal(initial, undefined, "first read waits for authorized execution");

  const seen: any[] = [];
  const unsub = watch.onUpdate(() => seen.push(watch.localQueryResult()));

  await tick(); // let the async portable handler resolve

  assert.ok(seen.length >= 1, "the async portable result should notify subscribers");
  assert.equal(watch.localQueryResult().totalVotes, 1600, "async result is now authoritative");
  console.log("✓ client.watchQuery() bridges async portable execution to a sync last-result cache");

  // === 3. reactivity: a store change recomputes the portable handler ==========
  const reduced = buildSeed();
  reduced.rightsHoldings = reduced.rightsHoldings.filter((h) => h._id !== "h1"); // drop Alice's 1000 votes
  await client.importLocalWorkspaceSnapshot({ tables: reduced } as any);
  await tick();

  assert.equal(watch.localQueryResult().totalVotes, 600, "watch should recompute after a store change");
  // With Alice gone, the remaining voters are Vane (corp) and Tim (minor) — both
  // ineligible — and Carol is non-voting, so no eligible signatories remain.
  assert.deepEqual(watch.localQueryResult().eligibleSigners, [], "no eligible signatories after Alice is removed");
  console.log("✓ store change triggers a live portable recompute (totalVotes 1600 -> 600)");
  unsub();
}

// === 4. a portable MUTATION runs through the live client and persists ==========
{
  const createdId: any = await client.mutation("legalOperations:upsertRightsClass", {
    societyId, className: "Class C", classType: "share", status: "active", votesPerShare: 5,
  });
  assert.ok(createdId, "mutation returns the new id");

  // Read it back through the (non-portable) mirror query — proving the portable
  // write landed in the same store the rest of the runtime reads from.
  const ledger: any = await client.query("legalOperations:rightsLedger", { societyId });
  assert.ok(ledger.classes.some((c: any) => c.className === "Class C"), "new class persisted to the live store");

  await client.mutation("legalOperations:upsertRightsClass", {
    id: createdId, societyId, className: "Class C2", classType: "share", status: "inactive",
  });
  const ledger2: any = await client.query("legalOperations:rightsLedger", { societyId });
  const updated = ledger2.classes.find((c: any) => c._id === createdId);
  assert.equal(updated?.className, "Class C2", "update persisted in place");
  assert.equal(updated?.status, "inactive");
  console.log("✓ client.mutation() runs the portable upsertRightsClass live (create + update persist)");
}

// === 5. members CRUD through the live client ==================================
{
  const created: any = await client.mutation("members:create", {
    societyId, firstName: "Dana", lastName: "Lee", membershipClass: "Regular", status: "Active", joinedAt: "2026-01-01", votingRights: true,
  });
  assert.ok(created, "member create returns id");
  const list: any[] = await client.query("members:list", { societyId });
  assert.ok(list.some((m) => m._id === created && m.firstName === "Dana"), "member appears in the live list");

  await client.mutation("members:update", { id: created, patch: { status: "Lapsed" } });
  const got: any = await client.query("members:get", { id: created });
  assert.equal(got?.status, "Lapsed", "member update persisted");

  await client.mutation("members:remove", { id: created });
  const after: any[] = await client.query("members:list", { societyId });
  const archived = after.find((m) => m._id === created);
  assert.equal(archived?.status, "Inactive", "the register preserves the departed member");
  assert.equal(archived.votingRights, false);
  assert.ok(archived.leftAt);
  console.log("✓ members CRUD runs through the live client (create/list/update/get/archive)");
}

// === 6. a promoted transfer mutation derives holdings live (multi-row sync) ====
{
  const soc = "soc_xfer_live";
  const fresh = new StaticConvexClient({
    seed: {
      ...portableTestSeed(soc),
      societies: [{ _id: soc, name: "Transfer Runtime Holdings Inc.", ...companyIdentity }],
      roleHolders: [{ _id: "rh_x", societyId: soc, fullName: "Transfer recipient", status: "current" }],
    },
    databaseName: "portable-transfer-live",
  });
  const classId: any = await fresh.mutation("legalOperations:upsertRightsClass", {
    societyId: soc, className: "Common", classType: "share", status: "active", votesPerShare: 1,
  });
  await fresh.mutation("legalOperations:upsertRightsholdingTransfer", {
    societyId: soc, transferType: "issuance", status: "posted", rightsClassId: classId, destinationRoleHolderId: "rh_x", quantity: 40, transferDate: "2026-02-01",
    considerationType: "cash", fullyPaidConfirmedAt: "2026-02-01",
  });
  // rightsLedger is the (non-portable) mirror query — it reads the same store the
  // portable transfer wrote its derived holdings to.
  const ledger: any = await fresh.query("legalOperations:rightsLedger", { societyId: soc });
  assert.equal(ledger.holdings.length, 1, "issuing a transfer derives exactly one holding");
  assert.equal(ledger.holdings[0].quantity, 40, "derived holding quantity");
  await fresh.close();
  console.log("✓ live transfer: upsertRightsholdingTransfer runs syncRightsHoldings live (40-share holding derived)");
}

await client.close();
console.log("\nAll portable LIVE-runtime checks passed.");
