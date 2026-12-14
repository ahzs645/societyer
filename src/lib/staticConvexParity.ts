// Static-mirror write parity ledger — the single source of truth shared by the
// static Convex mirror (src/lib/staticConvex.ts) and the CI parity gate
// (scripts/check-static-convex-parity.ts).
//
// Background: the static mirror re-implements the Convex backend for the
// offline/desktop ("static://societyer-demo") runtime. Every mutation/action the
// frontend calls via useMutation/useAction must be accounted for here so a write
// can never *silently* vanish. A frontend write is acceptable only if it is one
// of:
//   1. handled explicitly by StaticConvexClient or a legacy dispatcher (including
//      an explicit capability rejection before dispatch),
//   2. handled by the generic CRUD fallback (create|update|upsert|issue|setStatus|remove),
//   3. listed in STATIC_OFFLINE_NOOP_WRITES below (intentionally a no-op offline),
//   4. listed in STATIC_PENDING_WRITES below (a known, acknowledged gap),
//   5. listed in STATIC_UNSUPPORTED_WRITES below (an explicit capability rejection).
//
// The parity gate FAILS when a frontend write matches none of the above, so new
// silent gaps cannot be introduced. At runtime the mirror surfaces a pending gap
// loudly in dev (throws) and warns (without crashing) in production builds.

// (3) Operations that genuinely cannot run in the offline/desktop runtime:
// network/third-party integrations, AI inference, outbound email, billing,
// storage upload URLs, and seed/backfill maintenance the demo data already
// reflects. These return null (a deliberate no-op) with no error.
export const STATIC_OFFLINE_NOOP_WRITES: ReadonlySet<string> = new Set([
  // Fetches an external RSS/JSON grant feed — no network in the offline runtime.
  "grantSources:discoverFromSource",
  "apiPlatform:revokeToken",
  "apiPlatform:setWebhookSubscriptionStatus",
  "communications:ensureDefaultTemplates",
  // Hosted action only; BillingAutomationPanel routes local delivery through the portable native-capability handler.
  "billingAutomationActions:runDue",
  "communications:sendCampaign",
  "communications:sendMeetingNotice",
  "documentVersions:beginUpload",
  // Seals vault values with the hosted deployment's key; local backups carry no sealed secrets.
  "exportsActions:sealSecrets",
  // Receipt uploads on hosted deployments without a configured version store.
  "files:attachUploadedFileToDocument",
  "filingBot:run",
  // Server-side intake field extraction; the local runtime extracts in a browser worker instead.
  "intakeActions:extractRun",
  // Record-table "Ask AI" through the workspace AI provider. The demo and local
  // runtimes never offer it (local/desktop use a device key in the browser instead).
  "aiFilterActions:suggestRecordFilter",
  "aiFilterActions:extractInsuranceClauses",
  // AI connector tokens for the hosted MCP endpoint. The local runtimes have no endpoint
  // and never show the AI connectors card.
  "agentConnectors:mintToken",
  "agentConnectors:revokeToken",
  "agentConnectors:setEnabled",
  // OAuth consent for the hosted MCP endpoint; the local runtimes have no authorization server.
  "mcpOAuth:approve",
  "mcpOAuth:consentDetails",
  "mcpOAuth:deny",
  // Procurement review reads SharePoint through a hosted route; the local runtimes report it unavailable.
  "procurementReview:setFolder",
  // The workspace's bid triage lives beside the hosted catalog; the snapshot readers show none.
  "procurementTriage:set",
  "procurementCatalogActions:grant",
  "procurementCatalog:setSource",
  "procurementFeeds:select",
  "procurementFeeds:share",
  // The server-side publisher key reaches the hosted HTTP route only; snapshot readers have no publisher.
  "procurementPublisher:configure",
  "procurementPublisher:revoke",
  // Hosted publication-summary scheduling; snapshot readers compute their own analytics.
  "procurementAnalytics:request",
  "financialHub:sync",
  // Meeting source files: hosted-only, behind the transfer broker and private SharePoint
  // storage. MeetingSourcesCard renders nothing in local runtimes or without
  // VITE_MEETING_SOURCE_BROKER_URL, so these are never called offline. Local runtimes
  // import transcripts through transcripts:importTimed and transcribe on the device.
  "meetingSources:appendText",
  "meetingSources:useTranscript",
  "meetingSourceSpeech:start",
  // Hosted processor pairing and queued SharePoint recordings have no offline
  // counterpart. The local meeting UI transcribes on the device instead.
  "meetingTranscription:configure",
  "meetingTranscription:enqueue",
  "meetingTranscription:cancel",
  "meetingTranscription:apply",
  "minutes:generateDraft",
  // The local Notes tab drafts with the on-device model (localNotesDraft.ts).
  "meetings:generateNotesDraft",
  "notifications:sendDigest",
  "paperless:disconnect",
  "paperless:pullSourceDocument",
  "paperless:refreshSync",
  "subscriptions:simulateActivation",
  "transcripts:runPipeline",
  "workflows:inspectPdfTemplate",
  // Hosted cron authority is never granted from the local/demo runtime.
  // WorkflowScheduleAuthorization skips its status query and disables these controls there.
  "workflows:authorizeSchedule",
  "workflows:revokeSchedule",
  "workflows:run",
]);

// (4) Local-data writes that SHOULD persist offline but are not yet mirrored.
// Until a handler is added to staticConvex.ts, these do not persist in
// offline/desktop mode. The runtime throws on these in dev so the gap is
// obvious; production warns instead of crashing. Implementing a handler (or
// covering it via the generic CRUD verbs) and removing the entry here is the
// path to closing each gap — the parity gate flags any entry that has since
// become handled so this list cannot rot.
// Every frontend write now persists offline — either through a portable handler,
// the generic CRUD fallback, or an explicit capability tier (no-op writes below).
// This set is intentionally empty; the parity gate keeps it that way.
export const STATIC_PENDING_WRITES: ReadonlySet<string> = new Set([]);

// Verbs the generic CRUD fallback in staticConvex.ts handles by table convention.
export const STATIC_GENERIC_CRUD_PREFIX = /^(create|update|upsert|issue|setStatus|remove)/;

export function isStaticGenericCrud(name: string): boolean {
  const exportName = name.split(":")[1] ?? "";
  return STATIC_GENERIC_CRUD_PREFIX.test(exportName);
}

/** These hosted capabilities fail explicitly; they must never report a local save. */
export const STATIC_UNSUPPORTED_WRITES: ReadonlyMap<string, string> = new Map([
  ["assets:applyWorkbookRow", "Importing an inventory workbook requires a connected workspace."],
  ["payroll:readProvider", "Payroll provider lookups require a connected workspace."],
  ["paperless:connect", "Connecting a workspace's own Paperless needs a connected workspace. It isn't available in local or demo mode."],
  ["paperless:recordBrowserConnectionTest", "Paperless browser mode needs a connected workspace. It isn't available in local or demo mode."],
  ["paperless:recordBrowserSyncResult", "Paperless browser mode needs a connected workspace. It isn't available in local or demo mode."],
  ["paperless:recordPulledSourceDocument", "Pulling a Paperless file needs a connected workspace. It isn't available in local or demo mode."],
  ["paperless:recordBrowserSyncRefresh", "Paperless browser mode needs a connected workspace. It isn't available in local or demo mode."],
  ["financialHub:saveWaveCredential", "Saving a Wave access token needs a connected workspace. It isn't available in local or demo mode."],
  ["onlinePayments:connect", "Connecting Stripe needs a connected workspace. It isn't available in local or demo mode."],
  ["onlinePayments:disconnect", "Disconnecting Stripe needs a connected workspace. It isn't available in local or demo mode."],
  ["onlinePayments:startCheckout", "Paying by card needs a connected workspace. It isn't available in local or demo mode."],
  ["paymentBatches:savePayeeBanking", "Saving bank details needs a connected workspace, where they are kept encrypted. It isn't available in local or demo mode."],
  ["paymentBatches:saveReturnBanking", "Saving bank details needs a connected workspace, where they are kept encrypted. It isn't available in local or demo mode."],
  ["bills:saveVendorTaxNumber", "Saving a SIN or business number needs a connected workspace, where it is kept encrypted. It isn't available in local or demo mode."],
  ["paymentBatches:generateFile", "Making a bank file needs a connected workspace, where bank details are kept. It isn't available in local or demo mode."],
  ["employeePayBanking:submit", "Sending new bank details needs a connected workspace, where they are kept encrypted. It isn't available in local or demo mode."],
  ["employeePayBanking:approve", "Approving new bank details needs a connected workspace, where they are kept encrypted. It isn't available in local or demo mode."],
  ["payrollSelfServiceActions:sendStatements", "Emailing pay statement notices needs a connected workspace with email. It isn't available in local or demo mode; download the statements instead."],
  ["microsoftMeetingsActions:discover","Teams transcript discovery requires the connected workspace and its Microsoft connector. Import a downloaded transcript locally instead."],
  ["microsoftMeetingsActions:importMeeting", "Teams transcript import requires the connected workspace and its Microsoft connector. Import a downloaded transcript locally instead."],
  ["microsoftMeetings:assignSpeakerToUser", "Verified Teams user links require the connected workspace. Review local transcript speakers using the local people directory instead."],
  ["workspaceMfa:setPolicy", "Workspace two-factor authentication policy requires a connected workspace and a verified Owner session. It cannot be changed in local or demo mode."],
  ["accountLinks:begin", "Linking logins needs a connected workspace with hosted sign-in. It isn't available in local or demo mode."],
  ["accountLinks:confirm", "Linking logins needs a connected workspace with hosted sign-in. It isn't available in local or demo mode."],
  ["accountLinks:cancel", "Linking logins needs a connected workspace with hosted sign-in. It isn't available in local or demo mode."],
  ["accountLinks:unlink", "Linking logins needs a connected workspace with hosted sign-in. It isn't available in local or demo mode."],
  ["accessRequests:submit", "Access requests need a connected workspace with hosted sign-in. They aren't available in local or demo mode."],
  ["accessRequests:withdraw", "Access requests need a connected workspace with hosted sign-in. They aren't available in local or demo mode."],
  ["accessRequests:approve", "Access requests need a connected workspace with hosted sign-in. They aren't available in local or demo mode."],
  ["accessRequests:decline", "Access requests need a connected workspace with hosted sign-in. They aren't available in local or demo mode."],
  ["accessRequests:setSettings", "Access requests need a connected workspace with hosted sign-in. They aren't available in local or demo mode."],
  ["meetingTranscription:editSegment", "Paged transcription edits require the connected workspace. Export a timed transcript there and import a local copy to edit on this device."],
  // "Start from a backup" creates a hosted workspace; a local workspace restores a backup on the device instead (Settings › Workspace storage).
  ...[
    // The engine's batch writes (insertBatch, recordFile, rewriteBatch, completeApply) are only reached after `start`.
    "workspaceImport:start", "workspaceImport:generateUploadUrl", "workspaceImport:generateUploadUrls",
    "workspaceImport:uploadChunkUrls", "workspaceImport:registerChunks", "workspaceImport:startJob",
    "workspaceImport:verifyPage", "workspaceImport:finalize", "workspaceImport:abort", "workspaceImportActions:restoreSecrets",
  ].map((name): [string, string] => [name, "Starting a workspace from a backup needs a connected workspace. On this device, restore the backup instead."]),
  // Receipt capture's server work: the email-in address (a hosted inbound domain), Paperless read
  // through the server, and the AI reading. Receipts are still read on the device (PDF text, emails).
  ["receiptCaptureActions:makeEmailAddress", "Forwarding receipts by email needs a connected workspace on a server with email-in set up."],
  ["receiptCaptureActions:readFromPaperless", "Reading from Paperless through the server needs a connected workspace. It isn't available in local or demo mode."],
  ["receiptCaptureActions:addFromPaperless", "Adding from Paperless through the server needs a connected workspace. It isn't available in local or demo mode."],
  ["receiptCaptureActions:readWithAi", "Reading receipts with AI needs a connected workspace. It isn't available in local or demo mode."],
  // Deleting a workspace is hosted only (a scheduled purge of hosted rows and files); a local workspace is removed with its file.
  ...["workspaceDeletion:request", "workspaceDeletion:restore", "workspaceDeletion:purgeNow"]
    .map((name): [string, string] => [name, "Deleting a workspace needs a connected workspace. A workspace on this device is removed with its file."]),
]);
export function assertLocalWriteCapability(name: string): void {
  const message = STATIC_UNSUPPORTED_WRITES.get(name);
  if (message) throw new Error(message);
}
