import assert from "node:assert/strict";
import { decodeSiteEvidence, encodeSiteEvidence } from "@ahzs645/legalkit/site-evidence";
import type { Id } from "../convex/_generated/dataModel";
import { boardDecisionChoices, canPrepareBoardEvidence, isSiteBoardMeeting, siteBoardEvidence, type SiteBoardMeeting, type SiteBoardMinutes } from "../src/lib/siteBoardEvidence";

const workspaceId = "workspace" as Id<"societies">;
const meeting: SiteBoardMeeting = {
  _id: "board-meeting" as Id<"meetings">,
  societyId: workspaceId,
  title: "Synthetic site decision meeting",
  type: "Board",
  status: "Held",
  scheduledAt: "2026-10-04T19:00:00Z",
};
const carried = { motionId: "selected-motion", name: "Site motion", text: "Confidential board wording", outcome: "Carried" };
const minutes: SiteBoardMinutes = {
  _id: "board-minutes" as Id<"minutes">,
  _creationTime: Date.parse("2026-10-04T20:00:00Z"),
  societyId: workspaceId,
  meetingId: meeting._id,
  heldAt: "2026-10-04T19:00:00Z",
  approvedAt: "2026-10-06",
  adoptedRevision: 2,
  motionSnapshotAtISO: "2026-10-06T21:00:00Z",
  motionSnapshots: [carried],
};
const choices = (record: SiteBoardMinutes) => boardDecisionChoices(workspaceId, meeting, record, "America/Vancouver");
const [decision] = choices(minutes);
assert.equal(decision.status, "approved");
assert.equal(decision.decidedAt, "2026-10-04");
assert.match(decision.recordVersion, /^adopted:2:/);
assert.match(decision.sourcePath, /^\/app\/meetings\/board-meeting\?tab=motions&motion=from-minutes%3Aboard-minutes%3A0$/);
assert.equal(choices({ ...minutes, motionSnapshots: [{ ...carried, outcome: "Defeated" }] })[0].status, "declined");
assert.equal(choices({ ...minutes, approvedAt: undefined, motionSnapshots: undefined, displayMotions: [carried] })[0].status, "draft");
assert.equal(choices({ ...minutes, sourceReviewStatus: "rejected" })[0].status, "draft");
assert.equal(choices({ ...minutes, approvedAt: "2026-10-02" })[0].status, "draft");
assert.equal(choices({ ...minutes, approvedAt: "2026-10-10" })[0].status, "draft");
assert.deepEqual(choices({ ...minutes, motionSnapshots: [{ ...carried, inCameraRedacted: true }] }), []);
assert.deepEqual(choices({ ...minutes, societyId: "other" as Id<"societies"> }), []);
assert.equal(isSiteBoardMeeting({ ...meeting, hostBody: "external" }, workspaceId), false);
assert.equal(isSiteBoardMeeting({ ...meeting, recordKind: "notes" }, workspaceId), false);
assert.equal(canPrepareBoardEvidence((permission) => permission !== "exports:download"), false);

const site = { siteId: "fixture-site", boundaryVersion: "revision-2" };
const source = "https://societyer.example/app/meetings/board-meeting";
const evidence = siteBoardEvidence(site, decision, source);
const exported = encodeSiteEvidence(evidence);
assert.doesNotMatch(exported, /Confidential|https:/);
const roundtrip = decodeSiteEvidence(exported);
assert.equal(roundtrip.kind, "board");
assert.equal(roundtrip.linkBasis, "reviewer_attested");
assert.equal(roundtrip.source.recordId, "board-minutes:selected-motion");
assert.deepEqual(roundtrip.site, site);
assert.equal(decodeSiteEvidence(encodeSiteEvidence(evidence, { includeRestrictedSourceUrl: true })).source.url, source);
console.log("Site board evidence checks passed.");
