// Receipt email-in and the reading workflow: the forwarding address and its
// token, webhook signatures (Svix for Resend, the generic HMAC), payload
// parsing, file sniffing, the sender list and rate limit, bill drafts from a
// reading; then end to end on the portable engine seeded with the demo
// workspace (reading prefills the inbox, confirm, settings, and an inbound
// message through dedup, the allowlist, the storage policy and the rate limit).
import assert from "node:assert/strict";
import { tables, society } from "../src/lib/staticConvexFixtures";
import { MemoryDb } from "../shared/portable/memoryDb";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import { makeCapabilities } from "../shared/portable/capabilities";
import {
  EMAIL_IN_LIMITS,
  emailBodyText,
  emailInProviders,
  htmlToText,
  inboundAddress,
  inboundDomain,
  isInboundToken,
  isResendDownloadUrl,
  newInboundToken,
  normalizeAllowedSender,
  parseGenericInbound,
  parseResendReceived,
  plausibleReceiptAttachment,
  safeAttachmentName,
  senderAllowed,
  sha256Hex,
  signGenericInbound,
  sniffReceiptFile,
  tokenFromRecipients,
  verifyGenericSignature,
  verifySvixSignature,
  withinRateLimit,
} from "../shared/receiptEmailIn";
import { billDraftFromReading, receiptTaxNote } from "../shared/receiptDrafts";
import * as capture from "../shared/functions/receiptCapture";
import * as inbox from "../shared/functions/receiptInbox";

/* ------------------------------------------------ address and token */

const token = newInboundToken();
assert.ok(isInboundToken(token), "a new token has the expected shape");
assert.notEqual(newInboundToken(), token, "tokens are random");
assert.equal(isInboundToken("receipts"), false);
const domain = "receipts.example.org";
const address = inboundAddress(token, domain);
assert.equal(address, `receipts-${token}@${domain}`);
assert.equal(tokenFromRecipients([address], domain), token);
assert.equal(tokenFromRecipients([`"Inbox" <RECEIPTS-${token.toUpperCase()}+march@${domain.toUpperCase()}>`], domain), token, "case and a +tag are ignored");
assert.equal(tokenFromRecipients([`receipts-${token}@other.example`], domain), null, "another domain is not ours");
assert.equal(tokenFromRecipients(["someone@example.org", `receipts-short@${domain}`], domain), null, "only a well-formed token counts");
assert.equal(inboundDomain({ RECEIPTS_INBOUND_DOMAIN: " Receipts.Example.org " }), "receipts.example.org");
assert.equal(inboundDomain({ RECEIPTS_INBOUND_DOMAIN: "not a domain" }), null);
const withDomain = { RECEIPTS_INBOUND_DOMAIN: domain };
assert.deepEqual(emailInProviders({}), [], "nothing configured: no providers");
assert.deepEqual(emailInProviders({ RESEND_API_KEY: "re_x", RESEND_INBOUND_WEBHOOK_SECRET: "whsec_x" }), [], "no inbound domain: off");
assert.deepEqual(emailInProviders({ ...withDomain, RESEND_API_KEY: "re_x", RESEND_INBOUND_WEBHOOK_SECRET: "whsec_x" }), ["resend"]);
assert.deepEqual(emailInProviders({ ...withDomain, RECEIPTS_INBOUND_SECRET: "short" }), [], "a short shared secret is refused");
assert.deepEqual(emailInProviders({ ...withDomain, RECEIPTS_INBOUND_SECRET: "x".repeat(32) }), ["generic"]);

/* ------------------------------------------------ signatures */

const now = Date.parse("2026-11-20T12:00:00Z");
const seconds = String(Math.floor(now / 1000));
const svixKey = Buffer.from("resend-inbound-test-key-0123456789").toString("base64");
const body = JSON.stringify({ type: "email.received", data: { email_id: "abc-123" } });
const { createHmac } = await import("node:crypto");
const svixSig = createHmac("sha256", Buffer.from(svixKey, "base64")).update(`msg_1.${seconds}.${body}`).digest("base64");
assert.ok(await verifySvixSignature(`whsec_${svixKey}`, body, { id: "msg_1", timestamp: seconds, signature: `v1,${svixSig}` }, now));
assert.ok(await verifySvixSignature(`whsec_${svixKey}`, body, { id: "msg_1", timestamp: seconds, signature: `v1,bogus v1,${svixSig}` }, now), "any listed signature may match");
assert.equal(await verifySvixSignature(`whsec_${svixKey}`, `${body} `, { id: "msg_1", timestamp: seconds, signature: `v1,${svixSig}` }, now), false, "a changed body fails");
assert.equal(await verifySvixSignature(`whsec_${svixKey}`, body, { id: "msg_1", timestamp: seconds, signature: `v1,${svixSig}` }, now + 10 * 60_000), false, "a stale timestamp fails");
assert.equal(await verifySvixSignature(`whsec_${svixKey}`, body, { id: "msg_2", timestamp: seconds, signature: `v1,${svixSig}` }, now), false, "the message id is signed");

const shared = "s".repeat(40);
const genericSig = await signGenericInbound(shared, seconds, body);
assert.equal(genericSig, `v1=${createHmac("sha256", shared).update(`${seconds}.${body}`).digest("hex")}`, "the documented HMAC");
assert.ok(await verifyGenericSignature(shared, body, { timestamp: seconds, signature: genericSig }, now));
assert.equal(await verifyGenericSignature(shared, body, { timestamp: seconds, signature: genericSig }, now + 6 * 60_000), false, "replays after 5 minutes fail");
assert.equal(await verifyGenericSignature("short", body, { timestamp: seconds, signature: await signGenericInbound("short", seconds, body) }, now), false, "a short secret never verifies");
assert.equal(await verifyGenericSignature(shared, body, { timestamp: null, signature: genericSig }, now), false);

/* ------------------------------------------------ payloads */

const generic = parseGenericInbound({
  messageId: "<m1@example.org>",
  from: "Pat Treasurer <Pat@Example.org>",
  to: [address],
  subject: "Fwd: Your receipt",
  text: "Total $10.00",
  senderVerified: true,
  attachments: [{ filename: "r.pdf", contentType: "application/pdf", contentBase64: "JVBERi0xLjQK" }],
});
assert.equal(generic.from, "pat@example.org");
assert.equal(generic.fromName, "Pat Treasurer");
assert.equal(generic.senderVerified, true);
assert.equal(generic.attachments.length, 1);
assert.equal(parseGenericInbound({ messageId: "x", senderVerified: "yes" }).senderVerified, false, "only a real true counts");
assert.throws(() => parseGenericInbound({ from: "a@b.c" }), /messageId/);
assert.throws(() => parseGenericInbound([]), /JSON object/);

const resend = parseResendReceived({
  type: "email.received",
  data: { email_id: "4ef9a417-02e9", from: "Shop <orders@shop.example>", to: [address], subject: "Receipt", attachments: [{ id: "a1", filename: "receipt.pdf", content_type: "application/pdf" }] },
});
assert.equal(resend?.resendEmailId, "4ef9a417-02e9");
assert.equal(resend?.from, "orders@shop.example");
assert.equal(tokenFromRecipients(resend!.to, domain), token);
assert.equal(parseResendReceived({ type: "email.sent", data: {} }), null, "other events are ignored");
assert.throws(() => parseResendReceived({ type: "email.received", data: { email_id: "../../x" } }), /email_id/);
assert.ok(isResendDownloadUrl("https://cdn.resend.app/attachments/abc?sig=1"));
assert.equal(isResendDownloadUrl("https://resend.app.evil.example/x"), false);
assert.equal(isResendDownloadUrl("http://cdn.resend.app/x"), false, "https only");
assert.equal(isResendDownloadUrl("https://169.254.169.254/latest"), false);

/* ------------------------------------------------ files and body */

const bytes = (head: string | number[]) => {
  const out = new Uint8Array(32);
  out.set(typeof head === "string" ? new TextEncoder().encode(head) : head);
  return out;
};
assert.equal(sniffReceiptFile(bytes("%PDF-1.7"))?.mimeType, "application/pdf");
assert.equal(sniffReceiptFile(bytes([0x89, 0x50, 0x4e, 0x47]))?.extension, "png");
assert.equal(sniffReceiptFile(bytes([0xff, 0xd8, 0xff, 0xe0]))?.mimeType, "image/jpeg");
assert.equal(sniffReceiptFile(bytes("....ftypheic"))?.mimeType, "image/heic");
assert.equal(sniffReceiptFile(bytes("MZ\x90\x00 an exe")), null, "programs are refused");
assert.equal(sniffReceiptFile(bytes("<html><script>")), null, "HTML is refused whatever it claims");
assert.equal(sniffReceiptFile(new Uint8Array(4)), null, "too short to tell");
assert.ok(plausibleReceiptAttachment("application/pdf", "x.pdf"));
assert.ok(plausibleReceiptAttachment("application/octet-stream", "scan.JPG"));
assert.equal(plausibleReceiptAttachment("application/octet-stream", "invoice.exe"), false);
assert.equal(plausibleReceiptAttachment("text/html", "receipt.pdf"), false);
assert.equal(safeAttachmentName("../../etc/passwd.pdf", { mimeType: "application/pdf", extension: "pdf" }, "receipt"), "passwd.pdf");
assert.equal(safeAttachmentName("photo.exe", { mimeType: "image/jpeg", extension: "jpg" }, "receipt"), "photo.jpg", "the real extension replaces the claimed one");
assert.equal(safeAttachmentName("", { mimeType: "application/pdf", extension: "pdf" }, "receipt-1"), "receipt-1.pdf");
assert.equal(htmlToText("<p>Total&nbsp;<b>$5.00</b></p><script>bad()</script><style>x{}</style>").trim(), "Total $5.00");
assert.ok(emailBodyText("x".repeat(EMAIL_IN_LIMITS.bodyTextChars * 2), undefined).length <= EMAIL_IN_LIMITS.bodyTextChars, "body text is bounded");
assert.match(emailBodyText(undefined, "<div>Subtotal 1.00</div>"), /Subtotal 1\.00/, "HTML-only mail is read");

/* ------------------------------------------------ sender list and rate limit */

assert.equal(normalizeAllowedSender(" Treasurer@Example.org "), "treasurer@example.org");
assert.equal(normalizeAllowedSender("@Example.org"), "@example.org");
assert.throws(() => normalizeAllowedSender("not an address"), /isn't an email address/);
assert.ok(senderAllowed("anyone@x.org", []), "no list: anyone with the address");
assert.ok(senderAllowed("pat@example.org", ["@example.org"]));
assert.ok(senderAllowed("pat@example.org", ["pat@example.org"]));
assert.equal(senderAllowed("pat@evil-example.org", ["@example.org"]), false, "a look-alike domain is not the domain");
assert.equal(senderAllowed("pat@sub.example.org", ["@example.org"]), false, "subdomains must be listed");
assert.equal(senderAllowed(null, ["@example.org"]), false);
const minutesAgo = (n: number) => now - n * 60_000;
assert.ok(withinRateLimit(Array.from({ length: EMAIL_IN_LIMITS.perHour - 1 }, (_, i) => minutesAgo(i)), now).ok);
assert.equal(withinRateLimit(Array.from({ length: EMAIL_IN_LIMITS.perHour }, (_, i) => minutesAgo(i)), now).ok, false);
assert.equal(withinRateLimit(Array.from({ length: EMAIL_IN_LIMITS.perDay }, (_, i) => minutesAgo(61 + i)), now).ok, false, "the daily cap");
assert.ok(withinRateLimit(Array.from({ length: 500 }, () => minutesAgo(60 * 25)), now).ok, "yesterday doesn't count");

/* ------------------------------------------------ drafts */

assert.equal(receiptTaxNote({ subtotalCents: 4800, gstCents: 240, pstCents: 336, totalCents: 5376 }, "CAD"), "From the receipt: Subtotal $48.00, GST $2.40, PST $3.36.");
assert.equal(receiptTaxNote({ totalCents: 100 }), "", "nothing to note without tax lines");
const vendors = [{ _id: "v1", name: "Coastal Hydro", defaultAccountId: "acct-utilities" }, { _id: "v2", name: "Other Co" }];
const draft = billDraftFromReading({ values: { vendor: "COASTAL HYDRO", date: "2026-10-12", totalCents: 16138, gstCents: 768, invoiceNumber: "INV-2231", currency: "CAD" }, suggestion: null, vendors, lineAccountIds: new Set(["acct-utilities"]), today: "2026-11-20" });
assert.equal(draft.vendorId, "v1", "the vendor on file");
assert.equal(draft.billNumber, "INV-2231");
assert.equal(draft.billDate, "2026-10-12");
assert.deepEqual(draft.lines.map((line) => [line.amountCents, line.accountId, line.taxCode, line.taxIncluded]), [[16138, "acct-utilities", "GST", true]], "the GST read becomes the line's tax code, not a note");
assert.deepEqual(draft.checks, [], "5% of the total's pre-tax amount is the GST printed");
const unknownVendor = billDraftFromReading({ values: { vendor: "Brand New Supply" }, suggestion: { source: "history", reason: "", confidence: 0.6, accountingAccountId: "acct-not-allowed" }, vendors, lineAccountIds: new Set(["acct-utilities"]), today: "2026-11-20" });
assert.equal(unknownVendor.vendorId, undefined);
assert.equal(unknownVendor.billDate, "2026-11-20", "no date read: today");
assert.deepEqual(unknownVendor.lines, [], "no total: no line");
assert.equal(unknownVendor.vendorNameOnBill, "Brand New Supply", "offered as a new vendor");

/* ------------------------------------------------ end to end on the demo */

type SeedRow = Record<string, unknown> & { _id: string };
const seed: Record<string, SeedRow[]> = JSON.parse(JSON.stringify(tables));
seed.societies = [JSON.parse(JSON.stringify(society))];
seed.users = seed.users.map((u) => ({ ...u, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${u._id}` }));
const db = new MemoryDb({ seed });
const S = String(seed.users[0].societyId);
const nested = async (): Promise<never> => { throw new Error("nested"); };
const ctxFor = (userId: string): PortableMutationCtx => ({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${userId}`, issuer: "https://issuer.test", userId, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: nested,
  runMutation: nested,
});
const owner = ctxFor(seed.users[0]._id);

// A PDF's text layer prefills a new inbox item; a confirmation wins over later readings.
const documentId = String(await db.insert("documents", { societyId: S, title: "Hillcrest receipt", category: "Receipt", fileName: "scan.pdf" }));
const { ids } = await inbox.addPortable(owner, { societyId: S, items: [{ documentId, fileName: "scan.pdf" }] });
const bcReceipt = [
  "HILLCREST HARDWARE",
  "123 Main St, Victoria BC",
  "Invoice # 55821",
  "Date: 2026-11-03",
  "Subtotal 48.00",
  "GST 5% 2.40",
  "PST 7% 3.36",
  "TOTAL $53.76",
].join("\n");
const reading = await capture.recordReadingPortable(owner, { societyId: S, documentId, source: "pdf-text", text: bcReceipt, fileName: "scan.pdf" });
assert.equal(reading.values.totalCents, 5376);
assert.equal(reading.values.gstCents, 240);
assert.equal(reading.balanced, true);
let item = await db.get(String(ids[0]), "receiptInboxItems");
assert.equal(item?.amountCents, 5376, "the inbox item is prefilled");
assert.equal(item?.date, "2026-11-03");
assert.match(String(item?.merchant), /Hillcrest Hardware/i);
await assert.rejects(capture.recordReadingPortable(owner, { societyId: S, documentId, source: "manual", text: "x" }), /Unknown receipt text source/, "callers can't claim a manual reading");

const confirmed = await capture.confirmPortable(owner, { societyId: S, documentId, values: { vendor: "Hillcrest Hardware Ltd", totalCents: 5376, date: "2026-11-03", gstCents: 240, pstCents: 336, subtotalCents: 4800 } });
assert.ok(confirmed.confirmedAtISO);
assert.equal(confirmed.fields.vendor?.source, "manual");
await capture.recordReadingPortable(owner, { societyId: S, documentId, source: "text", text: "Some Other Store\nTotal $99.99" });
item = await db.get(String(ids[0]), "receiptInboxItems");
assert.equal(item?.merchant, "Hillcrest Hardware Ltd", "a later reading never overrides a confirmation");
assert.equal(item?.amountCents, 5376);
const listed = await inbox.listPortable(owner, { societyId: S });
assert.equal(listed.rows.find((row) => String(row._id) === String(ids[0]))?.reading?.values.vendor, "Hillcrest Hardware Ltd", "the inbox list carries the reading");

// Settings: AI reading is off until an admin turns it on; an address is shown once made.
let settings = await capture.settingsPortable(owner, { societyId: S });
assert.equal(settings.aiReadingEnabled, false, "AI reading is off by default");
assert.equal(settings.address, null);
await capture.setAiReadingPortable(owner, { societyId: S, enabled: true });
assert.deepEqual(await capture.aiReadingInputInternal(owner, { societyId: S, documentId }), { enabled: false, text: null }, "demo workspaces cannot send receipt text");
await db.patch(S, { demoMode: false });
assert.equal((await capture.aiReadingInputInternal(owner, { societyId: S, documentId })).enabled, true);
await capture.setAiReadingPortable(owner, { societyId: S, enabled: false });
await assert.rejects(capture.setAllowedSendersPortable(owner, { societyId: S, senders: ["nope"] }), /isn't an email address/);

const tokenHash = await sha256Hex(token);
await capture.setEmailAddressInternal(owner, { societyId: S, tokenHash, address });
settings = await capture.settingsPortable(owner, { societyId: S });
assert.equal(settings.address, address);

const allowStorage = async () => true;
const begin = (messageId: string, from: string | null, nativeUploadsAllowed = allowStorage) =>
  capture.beginInboundInternal(owner, { tokenHash, provider: "generic", providerMessageId: messageId, from, subject: "Fwd: receipt", attachmentCount: 1, nativeUploadsAllowed });

assert.deepEqual(await capture.beginInboundInternal(owner, { tokenHash: await sha256Hex(newInboundToken()), provider: "generic", providerMessageId: "x", from: null, subject: "", attachmentCount: 0, nativeUploadsAllowed: allowStorage }), { ok: false, reason: "Unknown or turned-off address.", known: false });

const first = await begin("m-1", "pat@example.org");
assert.ok(first.ok, JSON.stringify(first));
assert.equal(first.ok && first.senderListed, false);
const stored = first.ok ? await capture.recordInboundFileInternal(owner, {
  messageId: first.messageId,
  tokenHash,
  storageId: "storage-test-1",
  fileName: "receipt.pdf",
  mimeType: "application/pdf",
  sizeBytes: 1200,
  bodyText: "Thanks for your order from Northshore Books.\nOrder number: 7781\nTotal: $25.20 CAD",
  subject: "Fwd: Your receipt",
}) : null;
assert.ok(stored);
if (first.ok) await capture.finishInboundInternal(owner, { messageId: first.messageId });
const emailed = (await inbox.listPortable(owner, { societyId: S })).rows.find((row) => String(row.documentId) === String(stored!.documentId));
assert.equal(emailed?.amountCents, 2520, "the email body prefills the new inbox item");
assert.match(String(emailed?.uploadedByName), /Email from pat@example.org/);
assert.deepEqual(await begin("m-1", "pat@example.org"), { ok: false, reason: "Already received.", known: true }, "a retried message is processed once");

const refusedStorage = await begin("m-2", "pat@example.org", async () => false);
assert.equal(refusedStorage.ok, false, "no stored files where the workspace's storage policy forbids them");

await capture.setAllowedSendersPortable(owner, { societyId: S, senders: ["@example.org"] });
const listedSender = await begin("m-3", "pat@example.org");
assert.ok(listedSender.ok && listedSender.senderListed, "a listed sender must still pass the provider's sender checks");
if (listedSender.ok) await capture.finishInboundInternal(owner, { messageId: listedSender.messageId, reason: "The sender couldn't be verified" });
assert.equal((await begin("m-4", "mallory@evil.example")).ok, false, "senders off the list are refused");

settings = await capture.settingsPortable(owner, { societyId: S });
const statuses = settings.recentMessages.map((message) => `${message.status}:${message.reason ?? ""}`);
assert.ok(statuses.includes("accepted:"), "the accepted email is logged");
assert.ok(statuses.some((status) => status.startsWith("rejected:This workspace doesn't store")));
assert.ok(statuses.some((status) => status.startsWith("rejected:Sender not on the allowed list")));

// Rate limit: past 30 an hour, further mail is refused and only one refusal is logged.
await capture.setAllowedSendersPortable(owner, { societyId: S, senders: [] });
let accepted = 0;
for (let index = 0; index < EMAIL_IN_LIMITS.perHour + 5; index += 1) {
  const result = await begin(`flood-${index}`, "pat@example.org");
  if (result.ok) {
    accepted += 1;
    await capture.finishInboundInternal(owner, { messageId: result.messageId });
  }
}
const before = (await db.query("receiptEmailMessages").collect()).length;
assert.ok(accepted < EMAIL_IN_LIMITS.perHour, "the hourly limit holds");
const rateLogged = (await db.query<Record<string, unknown>>("receiptEmailMessages").collect()).filter((row) => row.reason === "Rate limit").length;
assert.equal(rateLogged, 1, "only the first refusal of the hour is logged");
await begin("flood-extra", "pat@example.org");
assert.equal((await db.query("receiptEmailMessages").collect()).length, before, "a flood adds no rows");

// Turning email-in off stops the address.
await capture.turnOffEmailInPortable(owner, { societyId: S });
assert.equal((await begin("after-off", "pat@example.org")).ok, false);
assert.equal((await capture.settingsPortable(owner, { societyId: S })).address, null);

console.log("receipt email-in checks passed");

// Exercise the hosted entry points with a Convex oracle, including HTTP
// delivery to test storage. Any attempted provider call fails the check.
const { convexTest } = await import("convex-test");
const { anyApi, httpRouter } = await import("convex/server");
const { default: schema } = await import("../convex/schema");
const { betterAuthIssuer } = await import("../convex/lib/authIdentity");
const { registerReceiptEmailRoutes } = await import("../convex/receiptEmailHttp");
const router = httpRouter();
registerReceiptEmailRoutes(router);
const hosted = convexTest(schema, {
  "./_generated/api.js": () => import("../convex/_generated/api"),
  "./_generated/server.js": () => import("../convex/_generated/server"),
  "./authorization.js": () => import("../convex/authorization"),
  "./society.js": () => import("../convex/society"),
  "./paperless.js": () => import("../convex/paperless"),
  "./aiSettings.js": () => import("../convex/aiSettings"),
  "./receiptCapture.js": () => import("../convex/receiptCapture"),
  "./receiptCaptureActions.js": () => import("../convex/receiptCaptureActions"),
  "./http.js": async () => ({ default: router }),
});
const issuer = betterAuthIssuer();
const hostedSeed = await hosted.run(async (ctx) => {
  const workspace = { name: "Synthetic receipts", isCharity: false, isMemberFunded: false, updatedAt: 0 };
  const societyId = await ctx.db.insert("societies", workspace);
  const otherSocietyId = await ctx.db.insert("societies", workspace);
  for (const [workspaceId, subject, role] of [[societyId, "capture-owner", "Owner"], [societyId, "capture-viewer", "Viewer"], [otherSocietyId, "capture-other", "Owner"]] as const) {
    await ctx.db.insert("users", { societyId: workspaceId, email: `${subject}@example.org`, displayName: subject, role, status: "Active", authSubject: subject, authIssuer: issuer, authProvider: "better-auth", createdAtISO: "2026-11-03T00:00:00Z" });
  }
  const receipt = { title: "Synthetic invoice", category: "Receipt", createdAtISO: "2026-11-03T00:00:00Z", flaggedForDeletion: false, tags: [] };
  const documentId = await ctx.db.insert("documents", { ...receipt, societyId });
  const otherDocumentId = await ctx.db.insert("documents", { ...receipt, societyId: otherSocietyId });
  return { societyId, documentId, otherSocietyId, otherDocumentId };
});
const identity = (subject: string) => hosted.withIdentity({ subject, issuer });
const hostedOwner = identity("capture-owner");
const hostedViewer = identity("capture-viewer");
const otherOwner = identity("capture-other");
const captureArgs = { societyId: hostedSeed.societyId, documentId: hostedSeed.documentId };
await hostedOwner.mutation(anyApi.receiptCapture.recordReading, { ...captureArgs, source: "text", text: bcReceipt });
assert.equal((await hostedOwner.query(anyApi.receiptCapture.forDocument, captureArgs)).values.totalCents, 5376);
await assert.rejects(hostedViewer.query(anyApi.receiptCapture.forDocument, captureArgs), /not found/);
await assert.rejects(hostedOwner.query(anyApi.receiptCapture.forDocument, { ...captureArgs, documentId: hostedSeed.otherDocumentId }), /not found/);
await assert.rejects(hostedViewer.mutation(anyApi.receiptCapture.setAiReading, { societyId: hostedSeed.societyId, enabled: true }), /permission/i);

const realFetch = globalThis.fetch;
let providerCalls = 0;
const webhookEnv = {
  RECEIPTS_INBOUND_DOMAIN: domain,
  RECEIPTS_INBOUND_SECRET: shared,
  SOCIETYER_DISABLE_NATIVE_FILE_STORAGE: "0",
  RESEND_API_KEY: undefined,
  RESEND_INBOUND_WEBHOOK_SECRET: undefined,
};
const savedEnv = new Map(Object.keys(webhookEnv).map((name) => [name, process.env[name]]));
try {
  for (const [name, value] of Object.entries(webhookEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  globalThis.fetch = async () => {
    providerCalls += 1;
    throw new Error("Unexpected external provider call");
  };

  await assert.rejects(hostedViewer.action(anyApi.receiptCaptureActions.makeEmailAddress, { societyId: hostedSeed.societyId }), /permission/i);
  await assert.rejects(hostedOwner.action(anyApi.receiptCaptureActions.readWithAi, captureArgs), /AI reading is off/);
  await hostedOwner.mutation(anyApi.receiptCapture.setAiReading, { societyId: hostedSeed.societyId, enabled: true });
  await assert.rejects(hostedOwner.action(anyApi.receiptCaptureActions.readWithAi, captureArgs), /No AI provider/);
  await assert.rejects(hostedOwner.action(anyApi.receiptCaptureActions.addFromPaperless, { societyId: hostedSeed.societyId, paperlessDocumentId: 3 }), /Connect Paperless/);
  const addressFor = (actor: typeof hostedOwner, societyId: string) => actor.action(anyApi.receiptCaptureActions.makeEmailAddress, { societyId });
  const firstAddress = (await addressFor(hostedOwner, hostedSeed.societyId)).address;
  const secondAddress = (await addressFor(otherOwner, hostedSeed.otherSocietyId)).address;
  assert.equal((await hostedViewer.query(anyApi.receiptCapture.settings, { societyId: hostedSeed.societyId })).address, null);
  assert.equal((await hostedOwner.query(anyApi.receiptCapture.settings, { societyId: hostedSeed.societyId })).address, firstAddress);

  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const encodedPdf = Buffer.from(await pdf.save()).toString("base64");
  const deliver = async (recipient: string, messageId: string, signatureOverride?: string) => {
    const body = JSON.stringify({ messageId, from: "sales@example.org", to: [recipient], subject: "Synthetic PDF", attachments: [
      { filename: "receipt.pdf", contentType: "application/pdf", contentBase64: encodedPdf },
    ] });
    const timestamp = String(Math.floor(Date.now() / 1000));
    return hosted.fetch("/receipts/inbound/generic", { method: "POST", body, headers: {
      "x-societyer-timestamp": timestamp,
      "x-societyer-signature": signatureOverride ?? await signGenericInbound(shared, timestamp, body),
    } });
  };
  assert.equal((await deliver(firstAddress, "shared-id", "invalid")).status, 401);
  assert.equal(await (await deliver(firstAddress, "shared-id")).text(), "Received.");
  assert.equal(await (await deliver(firstAddress, "shared-id")).text(), "Not accepted.");
  assert.equal(await (await deliver(secondAddress, "shared-id")).text(), "Received.");
  const replacement = (await addressFor(hostedOwner, hostedSeed.societyId)).address;
  assert.notEqual(replacement, firstAddress);
  assert.equal(await (await deliver(firstAddress, "after-rotation")).text(), "Not accepted.");
  const logged = await hosted.run((ctx) => ctx.db.query("receiptEmailMessages").collect());
  assert.equal(logged.length, 2);
  assert.ok(logged.every((row) => row.status === "accepted" && row.documentIds.length === 1), JSON.stringify(logged.map(({ status, reason, acceptedCount }) => ({ status, reason, acceptedCount }))));
  assert.equal(providerCalls, 0);
} finally {
  globalThis.fetch = realFetch;
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
console.log("Hosted synthetic receipt authorization and email-in checks passed");
