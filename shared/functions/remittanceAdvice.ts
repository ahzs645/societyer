/**
 * PORTABLE FUNCTIONS: remittance advice to payees (shared/remittanceAdvice.ts
 * for the content).
 *
 * When a payment is confirmed (a bill payment recorded, a payment batch or
 * manual run confirmed sent, a claim reimbursed), an advice is offered for
 * it: one per payee per batch, keyed by the payment so it is never offered
 * twice. The vendor's setting decides what happens (send automatically, ask
 * each time, never), with a workspace default of ask. Sending uses the
 * invoice delivery pipeline and its sender settings (an email with the PDF,
 * accepted by the provider), or drafts it in the Outbox when no sender is set
 * up. Each send is recorded on the advice (to, when, by whom); the advice is
 * linked from the payment, so it can be re-sent or downloaded.
 *
 * forRecord / get (queries), send, skip, setDefault, setVendorSetting.
 * The offer* helpers are called by bills, payment batches and claims.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, principalUserId, requireOwnedRow, requireSocietyMembership } from "./access";
import { holdsFinancePermission, requireFinancePermission } from "./financeAccess";
import { organizationDate } from "./ledgerOps";
import { senderStatus } from "./invoiceReminders";
import { resolutionTimeZone } from "../writtenResolutionEvidence";
import { billTotalCents } from "../bills";
import { cleanBillingEmail } from "../billingAutomation";
import {
  DEFAULT_REMITTANCE_SETTING,
  REMITTANCE_SETTING_LABEL,
  accountEnding,
  effectiveRemittanceSetting,
  isRemittanceSetting,
  remittanceEmail,
  remittanceMethodLabel,
  remittanceReport,
  type RemittanceContent,
  type RemittanceLine,
  type RemittanceSetting,
} from "../remittanceAdvice";

type Row = PortableDoc & { societyId: string };
const nowISO = () => new Date().toISOString();

export type OfferResult = { id: string; status: string; payeeName: string; to?: string; setting: RemittanceSetting };

type OfferInput = {
  societyId: string;
  source: "bill_payment" | "payment_run" | "claim";
  sourceKey: string;
  payeeName: string;
  payeeKind: "vendor" | "claimant" | "payee";
  vendorId?: string;
  claimantUserId?: string;
  payeeId?: string;
  paymentDate: string;
  method: string;
  reference?: string;
  totalCents: number;
  currency: string;
  lines: RemittanceLine[];
  billIds?: string[];
  expenseReportId?: string;
  batchId?: string;
  chequeId?: string;
  accountLastDigits?: string;
  email?: string;
};

async function workspaceDefault(ctx: PortableQueryCtx, societyId: string): Promise<RemittanceSetting> {
  const settings = await ctx.db.query("paymentBatchSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
  return isRemittanceSetting(settings?.remittanceDefault) ? settings.remittanceDefault : DEFAULT_REMITTANCE_SETTING;
}

async function organizationName(ctx: PortableQueryCtx, societyId: string) {
  const society = await ctx.db.get(societyId, "societies");
  return String(society?.name ?? "Our organization");
}

function validEmail(value: unknown): string | undefined {
  try {
    return value ? cleanBillingEmail(value) : undefined;
  } catch {
    return undefined;
  }
}

/** Where the advice goes by default: the vendor's email, the payee's, or the claimant's. */
async function payeeEmail(ctx: PortableQueryCtx, input: Pick<OfferInput, "societyId" | "vendorId" | "payeeId" | "claimantUserId" | "email">): Promise<string | undefined> {
  if (validEmail(input.email)) return validEmail(input.email);
  if (input.payeeId) {
    const payee = await ctx.db.get(input.payeeId, "paymentPayees");
    if (payee?.societyId === input.societyId && validEmail(payee.email)) return validEmail(payee.email);
  }
  if (input.vendorId) {
    const vendor = await ctx.db.get(input.vendorId, "accountingCounterparties");
    if (vendor?.societyId === input.societyId && validEmail(vendor.email)) return validEmail(vendor.email);
  }
  if (input.claimantUserId) {
    const user = await ctx.db.get(input.claimantUserId, "users");
    if (user?.societyId === input.societyId && validEmail(user.email)) return validEmail(user.email);
  }
  return undefined;
}

async function contentOf(ctx: PortableQueryCtx, advice: Row): Promise<RemittanceContent> {
  return {
    organizationName: await organizationName(ctx, advice.societyId),
    payeeName: String(advice.payeeName),
    payeeKind: advice.payeeKind as RemittanceContent["payeeKind"],
    paymentDate: String(advice.paymentDate),
    method: String(advice.method),
    ...(advice.reference ? { reference: String(advice.reference) } : {}),
    totalCents: Number(advice.totalCents),
    currency: String(advice.currency),
    lines: (advice.lines ?? []) as RemittanceLine[],
    ...(advice.accountLastDigits ? { accountLastDigits: String(advice.accountLastDigits) } : {}),
  };
}

/**
 * Offer an advice for a payment (idempotent by its key). With the setting
 * "auto" and an address it is sent at once; "never" records it as skipped.
 */
export async function offerRemittance(ctx: PortableMutationCtx, input: OfferInput): Promise<OfferResult> {
  const existing = await ctx.db.query("remittanceAdvices").withIndex("by_society_source", (q) => q.eq("societyId", input.societyId).eq("sourceKey", input.sourceKey)).first();
  const vendor = input.vendorId ? await ctx.db.get(input.vendorId, "accountingCounterparties") : null;
  const setting = effectiveRemittanceSetting(vendor?.societyId === input.societyId ? vendor.remittanceAdvice : undefined, await workspaceDefault(ctx, input.societyId));
  if (existing) return { id: existing._id, status: String(existing.status), payeeName: String(existing.payeeName), setting };
  const to = await payeeEmail(ctx, input);
  const at = nowISO();
  const id = await ctx.db.insert("remittanceAdvices", {
    societyId: input.societyId,
    payeeName: input.payeeName.slice(0, 160),
    payeeKind: input.payeeKind,
    ...(input.vendorId ? { vendorId: input.vendorId } : {}),
    ...(input.claimantUserId ? { claimantUserId: input.claimantUserId } : {}),
    ...(input.payeeId ? { payeeId: input.payeeId } : {}),
    source: input.source,
    sourceKey: input.sourceKey,
    paymentDate: input.paymentDate,
    method: input.method,
    ...(input.reference ? { reference: input.reference.slice(0, 100) } : {}),
    totalCents: input.totalCents,
    currency: input.currency,
    lines: input.lines.slice(0, 100).map((line) => ({ kind: line.kind, label: line.label.slice(0, 200), ...(line.number ? { number: line.number.slice(0, 60) } : {}), ...(line.date ? { date: line.date } : {}), amountCents: line.amountCents })),
    ...(input.billIds?.length ? { billIds: input.billIds.slice(0, 50) } : {}),
    ...(input.expenseReportId ? { expenseReportId: input.expenseReportId } : {}),
    ...(input.batchId ? { batchId: input.batchId } : {}),
    ...(input.chequeId ? { chequeId: input.chequeId } : {}),
    ...(accountEnding(input.accountLastDigits) ? { accountLastDigits: accountEnding(input.accountLastDigits) } : {}),
    status: setting === "never" ? "skipped" : "offered",
    deliveries: [],
    createdAtISO: at,
    updatedAtISO: at,
  });
  if (setting === "auto" && to) {
    const status = await sendAdvice(ctx, id, to);
    return { id, status, payeeName: input.payeeName, to, setting };
  }
  return { id, status: setting === "never" ? "skipped" : "offered", payeeName: input.payeeName, ...(to ? { to } : {}), setting };
}

/** Send (or draft in the Outbox) one advice to one address, recorded on the advice. */
async function sendAdvice(ctx: PortableMutationCtx, id: string, to: string): Promise<string> {
  const advice = (await ctx.db.get(id, "remittanceAdvices")) as Row | null;
  if (!advice) throw new Error("That remittance advice is gone.");
  const societyId = advice.societyId;
  const content = await contentOf(ctx, advice);
  const email = remittanceEmail(content);
  const settings = await ctx.db.query("billingAutomationSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
  const sender = senderStatus(settings as Row | null);
  const userId = await principalUserId(ctx, societyId).catch(() => undefined);
  const actorRow = userId ? await ctx.db.get(userId, "users") : null;
  const byName = String(actorRow?.displayName ?? actorRow?.name ?? "Workspace owner");
  const at = nowISO();
  let delivery: Record<string, unknown>;
  let status: string;
  if (sender.ready && userId) {
    const society = await ctx.db.get(societyId, "societies");
    const today = await organizationDate(ctx, societyId);
    const scheduleId = await ctx.db.insert("billingAutomationSchedules", {
      societyId, name: `Remittance advice · ${advice.payeeName}`, kind: "remittance_advice", sourceId: id,
      recipients: [to], recipientsConfirmed: true, active: true,
      timezone: resolutionTimeZone(society as Parameters<typeof resolutionTimeZone>[0]), localTime: "09:00", cadence: "daily",
      anchorDay: Number(today.slice(8, 10)), nextLocalDate: today, nextRunAtISO: at,
      emailSubject: email.subject, emailMessage: email.text, createdByUserId: userId, createdAtISO: at, updatedAtISO: at,
    });
    delivery = { to, atISO: at, byName, ...(userId ? { byUserId: userId } : {}), channel: "email", scheduleId };
    status = "queued";
  } else {
    const pendingEmailId = await ctx.db.insert("pendingEmails", {
      societyId,
      fromName: content.organizationName,
      ...(settings?.replyTo ? { replyTo: settings.replyTo } : {}),
      to,
      subject: email.subject,
      body: email.text,
      attachments: [],
      status: "draft",
      createdAtISO: at,
      ...(userId ? { createdByUserId: userId } : {}),
      notes: `Remittance advice for ${advice.payeeName}. Download its PDF from the payment and attach it before sending. ${sender.hint ?? ""}`.trim().slice(0, 500),
    });
    delivery = { to, atISO: at, byName, ...(userId ? { byUserId: userId } : {}), channel: "outbox", pendingEmailId };
    status = "drafted";
  }
  await ctx.db.patch(id, {
    status,
    deliveries: [...((advice.deliveries ?? []) as Array<Record<string, unknown>>), delivery].slice(-20),
    lastSentTo: to,
    lastSentAtISO: at,
    lastSentByName: byName,
    updatedAtISO: at,
  });
  return status;
}

/* ----------------------------------------------------- offers from payments */

/** One advice for bill payments of one vendor (a payment, or several bills paid together). */
export async function offerForBillPayments(ctx: PortableMutationCtx, societyId: string, paid: ReadonlyArray<{ billId: string; paymentKey: string }>, extra: { chequeId?: string } = {}): Promise<OfferResult | null> {
  const rows: Array<{ bill: Row; payment: Row }> = [];
  for (const row of paid.slice(0, 50)) {
    const bill = await getOwned<Row>(ctx, "bills", row.billId, societyId);
    const payment = ((bill.payments ?? []) as Row[]).find((entry) => entry.key === row.paymentKey);
    if (payment) rows.push({ bill, payment });
  }
  if (!rows.length) return null;
  const first = rows[0];
  const result = await offerRemittance(ctx, {
    societyId,
    source: "bill_payment",
    sourceKey: `billpay:${first.bill._id}:${first.payment.key}`,
    payeeName: String(first.bill.vendorName ?? "Vendor"),
    payeeKind: "vendor",
    ...(first.bill.vendorId ? { vendorId: String(first.bill.vendorId) } : {}),
    paymentDate: String(first.payment.date),
    method: String(first.payment.method),
    ...(first.payment.reference ? { reference: String(first.payment.reference) } : {}),
    totalCents: rows.reduce((sum, row) => sum + Number(row.payment.amountCents), 0),
    currency: String(first.bill.currency ?? "CAD"),
    lines: rows.map(({ bill, payment }) => ({ kind: "bill" as const, label: Number(payment.amountCents) < billTotalCents(bill.lines) ? "Bill (part payment)" : "Bill", ...(bill.billNumber ? { number: String(bill.billNumber) } : {}), date: String(bill.billDate), amountCents: Number(payment.amountCents) })),
    billIds: rows.map((row) => String(row.bill._id)),
    ...(extra.chequeId ? { chequeId: extra.chequeId } : {}),
  });
  for (const { bill, payment } of rows) {
    const fresh = await getOwned<Row>(ctx, "bills", String(bill._id), societyId);
    await ctx.db.patch(String(bill._id), { payments: ((fresh.payments ?? []) as Row[]).map((entry) => (entry.key === payment.key ? { ...entry, remittanceAdviceId: result.id } : entry)) });
  }
  return result;
}

/** The lines of a reimbursement: each claim item, or the claim itself. */
function claimLines(claim: Row): RemittanceLine[] {
  const items = (claim.lines ?? []) as Array<{ description?: string; merchant?: string; incurredAtISO?: string; amountCents?: number }>;
  if (items.length > 1 && !claim.originalExpense) {
    return items.map((item, index) => ({ kind: "claim_item" as const, number: String(index + 1), label: [item.description, item.merchant].filter(Boolean).join(" · ") || String(claim.title), ...(item.incurredAtISO ? { date: String(item.incurredAtISO).slice(0, 10) } : {}), amountCents: Math.abs(Number(item.amountCents ?? 0)) }));
  }
  return [{ kind: "claim" as const, label: String(claim.title), date: String(claim.incurredAtISO ?? "").slice(0, 10) || undefined, amountCents: Math.abs(Number(claim.amountCents ?? 0)) }];
}

/** An advice for a claim reimbursed on its own (not in a payment run). */
export async function offerForClaim(ctx: PortableMutationCtx, claimId: string, payment: { method?: string; reference?: string; date: string; chequeId?: string }): Promise<OfferResult | null> {
  const claim = (await ctx.db.get(claimId, "expenseReports")) as Row | null;
  if (!claim || claim.status !== "Paid") return null;
  const result = await offerRemittance(ctx, {
    societyId: claim.societyId,
    source: "claim",
    sourceKey: `claim:${claim._id}:${claim.paidAtISO ?? payment.date}`,
    payeeName: String(claim.claimantName),
    payeeKind: "claimant",
    ...(claim.claimantUserId ? { claimantUserId: String(claim.claimantUserId) } : {}),
    paymentDate: payment.date,
    method: payment.method ?? String(claim.paymentMethod ?? "other"),
    ...(payment.reference ? { reference: payment.reference } : {}),
    totalCents: Math.abs(Number(claim.amountCents ?? 0)),
    currency: String(claim.currency ?? "CAD"),
    lines: claimLines(claim),
    expenseReportId: String(claim._id),
    ...(payment.chequeId ? { chequeId: payment.chequeId } : {}),
  });
  await ctx.db.patch(String(claim._id), { remittanceAdviceId: result.id });
  return result;
}

type RunItem = { key: string; kind: string; billId?: string; billPaymentKey?: string; expenseReportId?: string; payeeId?: string; payeeName: string; amountCents: number; status: string; method?: string; paymentReference?: string; approvedBankingMask?: { accountMasked?: string } };

/** One advice per payee for the payments a batch or run just sent (net pay is never covered). */
export async function offerForBatch(ctx: PortableMutationCtx, batch: Row, paidKeys: ReadonlySet<string>, paymentDate: string): Promise<OfferResult[]> {
  const items = ((batch.items ?? []) as RunItem[]).filter((item) => paidKeys.has(item.key) && item.kind !== "payroll");
  const groups = new Map<string, RunItem[]>();
  for (const item of items) {
    const key = `${item.kind === "bill" ? "vendor" : "claimant"}:${item.payeeId ?? item.payeeName.trim().toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const results: OfferResult[] = [];
  const adviceByItem = new Map<string, string>();
  const manual = batch.format === "manual";
  for (const [groupKey, group] of groups) {
    const lines: RemittanceLine[] = [];
    let vendorId: string | undefined;
    let claimantUserId: string | undefined;
    const billIds: string[] = [];
    for (const item of group) {
      if (item.kind === "bill" && item.billId) {
        const bill = await getOwned<Row>(ctx, "bills", item.billId, batch.societyId);
        vendorId ??= bill.vendorId as string | undefined;
        billIds.push(String(bill._id));
        lines.push({ kind: "bill", label: "Bill", ...(bill.billNumber ? { number: String(bill.billNumber) } : {}), date: String(bill.billDate), amountCents: item.amountCents });
      } else if (item.expenseReportId) {
        const claim = await getOwned<Row>(ctx, "expenseReports", item.expenseReportId, batch.societyId);
        claimantUserId ??= claim.claimantUserId as string | undefined;
        lines.push(...claimLines(claim));
      }
    }
    const references = [...new Set(group.map((item) => (manual ? item.paymentReference : String(batch.number))).filter((value): value is string => Boolean(value)))];
    const method = manual ? String(group[0].method ?? "e_transfer") : "eft";
    const result = await offerRemittance(ctx, {
      societyId: batch.societyId,
      source: "payment_run",
      sourceKey: `run:${batch._id}:${groupKey}`,
      payeeName: group[0].payeeName,
      payeeKind: groupKey.startsWith("vendor:") ? "vendor" : "claimant",
      ...(vendorId ? { vendorId } : {}),
      ...(claimantUserId ? { claimantUserId } : {}),
      ...(group[0].payeeId ? { payeeId: group[0].payeeId } : {}),
      paymentDate,
      method,
      ...(references.length ? { reference: references.join(", ") } : {}),
      totalCents: group.reduce((sum, item) => sum + item.amountCents, 0),
      currency: String(batch.currency ?? "CAD"),
      lines,
      ...(billIds.length ? { billIds } : {}),
      batchId: String(batch._id),
      ...(!manual && group[0].approvedBankingMask?.accountMasked ? { accountLastDigits: group[0].approvedBankingMask.accountMasked } : {}),
    });
    results.push(result);
    for (const item of group) adviceByItem.set(item.key, result.id);
  }
  if (adviceByItem.size) {
    const fresh = await getOwned<Row>(ctx, "paymentBatches", String(batch._id), batch.societyId);
    await ctx.db.patch(String(batch._id), { items: ((fresh.items ?? []) as RunItem[]).map((item) => (adviceByItem.has(item.key) ? { ...item, remittanceAdviceId: adviceByItem.get(item.key) } : item)) });
  }
  return results;
}

/** The delivery pipeline accepted the email: the advice is sent. */
export async function markAdviceAccepted(ctx: PortableMutationCtx, adviceId: string) {
  const advice = await ctx.db.get(adviceId, "remittanceAdvices");
  if (!advice) return;
  await ctx.db.patch(adviceId, { status: "sent", updatedAtISO: nowISO() });
}

/** What the delivery pipeline freezes and renders for an advice (the PDF's content and the email). */
export async function remittanceSnapshot(ctx: PortableQueryCtx, adviceId: string, societyId: string) {
  const advice = (await ctx.db.get(adviceId, "remittanceAdvices")) as Row | null;
  if (!advice || advice.societyId !== societyId) return null;
  return { kind: "remittance", report: remittanceReport(await contentOf(ctx, advice)), adviceId };
}

/* ---------------------------------------------------------------- reads */

async function adviceView(ctx: PortableQueryCtx, advice: Row) {
  const content = await contentOf(ctx, advice);
  const suggested = advice.lastSentTo ?? await payeeEmail(ctx, { societyId: advice.societyId, vendorId: advice.vendorId, payeeId: advice.payeeId, claimantUserId: advice.claimantUserId });
  return {
    _id: String(advice._id),
    payeeName: String(advice.payeeName),
    payeeKind: String(advice.payeeKind),
    paymentDate: String(advice.paymentDate),
    method: String(advice.method),
    methodLabel: remittanceMethodLabel(String(advice.method)),
    reference: advice.reference as string | undefined,
    totalCents: Number(advice.totalCents),
    currency: String(advice.currency),
    lines: content.lines,
    status: String(advice.status) as "offered" | "queued" | "sent" | "drafted" | "skipped",
    suggestedTo: suggested as string | undefined,
    deliveries: (advice.deliveries ?? []) as Array<{ to: string; atISO: string; byName: string; channel: string }>,
    lastSentTo: advice.lastSentTo as string | undefined,
    lastSentAtISO: advice.lastSentAtISO as string | undefined,
    lastSentByName: advice.lastSentByName as string | undefined,
    report: remittanceReport(content),
    fileName: `Remittance advice ${advice.payeeName} ${advice.paymentDate}`.replace(/[^a-z0-9 _.,-]/gi, "_").slice(0, 120),
  };
}

export type RemittanceAdviceView = Awaited<ReturnType<typeof adviceView>>;

async function readerExtras(ctx: PortableQueryCtx, societyId: string) {
  const [canWrite, settings] = await Promise.all([
    holdsFinancePermission(ctx, societyId, "financials:write"),
    ctx.db.query("billingAutomationSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first(),
  ]);
  return { canWrite, sender: senderStatus(settings as Row | null) };
}

/** The advice for a bill's payments, a claim, a batch or a cheque, newest first. */
export async function forRecordPortable(ctx: PortableQueryCtx, args: { billId?: string; expenseReportId?: string; batchId?: string }) {
  const ids = new Set<string>();
  let societyId = "";
  if (args.billId) {
    const bill = await requireOwnedRow<Row>(ctx, "bills", args.billId);
    societyId = bill.societyId;
    for (const payment of (bill.payments ?? []) as Row[]) if (payment.remittanceAdviceId) ids.add(String(payment.remittanceAdviceId));
  } else if (args.expenseReportId) {
    const claim = await requireOwnedRow<Row>(ctx, "expenseReports", args.expenseReportId);
    societyId = claim.societyId;
    if (claim.remittanceAdviceId) ids.add(String(claim.remittanceAdviceId));
  } else if (args.batchId) {
    const batch = await requireOwnedRow<Row>(ctx, "paymentBatches", args.batchId);
    societyId = batch.societyId;
    for (const item of (batch.items ?? []) as Row[]) if (item.remittanceAdviceId) ids.add(String(item.remittanceAdviceId));
  } else {
    throw new Error("Choose a bill, claim or batch.");
  }
  await requireFinancePermission(ctx, societyId, "financials:read");
  const advices: RemittanceAdviceView[] = [];
  for (const id of [...ids].slice(0, 30)) {
    const advice = await ctx.db.get(id, "remittanceAdvices");
    if (advice && advice.societyId === societyId) advices.push(await adviceView(ctx, advice as Row));
  }
  return { ...(await readerExtras(ctx, societyId)), advices: advices.sort((a, b) => b.paymentDate.localeCompare(a.paymentDate)) };
}

/** Advice just offered after a payment, for the "Send remittance advice?" prompt. */
export async function getPortable(ctx: PortableQueryCtx, { ids }: { ids: string[] }) {
  if (!ids.length) return { canWrite: false, sender: { ready: false, hint: null }, advices: [] };
  const advices: Row[] = [];
  let societyId = "";
  for (const id of ids.slice(0, 30)) {
    const advice = await requireOwnedRow<Row>(ctx, "remittanceAdvices", id);
    if (societyId && advice.societyId !== societyId) throw new Error("remittanceAdvices not found.");
    societyId = advice.societyId;
    advices.push(advice);
  }
  await requireFinancePermission(ctx, societyId, "financials:read");
  return { ...(await readerExtras(ctx, societyId)), advices: await Promise.all(advices.map((advice) => adviceView(ctx, advice))) };
}

/** The workspace default and the sender, for the setting on Payment batches. */
export async function settingsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  await requireFinancePermission(ctx, societyId, "financials:read");
  return { defaultSetting: await workspaceDefault(ctx, societyId), labels: REMITTANCE_SETTING_LABEL, ...(await readerExtras(ctx, societyId)) };
}

/* ------------------------------------------------------------- changes */

export async function sendPortable(ctx: PortableMutationCtx, { id, to }: { id: string; to: string }) {
  const advice = await requireOwnedRow<Row>(ctx, "remittanceAdvices", id);
  await requireFinancePermission(ctx, advice.societyId, "financials:write");
  let address: string;
  try {
    address = cleanBillingEmail(to);
  } catch {
    throw new Error(`Enter ${advice.payeeName}'s email address.`);
  }
  return { status: await sendAdvice(ctx, String(advice._id), address) };
}

export async function skipPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const advice = await requireOwnedRow<Row>(ctx, "remittanceAdvices", id);
  await requireFinancePermission(ctx, advice.societyId, "financials:write");
  if (advice.status === "offered") await ctx.db.patch(String(advice._id), { status: "skipped", updatedAtISO: nowISO() });
  return null;
}

export async function setDefaultPortable(ctx: PortableMutationCtx, { societyId, setting }: { societyId: string; setting: string }) {
  await requireFinancePermission(ctx, societyId, "financials:manage");
  if (!isRemittanceSetting(setting)) throw new Error("Choose send automatically, ask each time or never.");
  const settings = await ctx.db.query("paymentBatchSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
  if (settings) await ctx.db.patch(settings._id, { remittanceDefault: setting, updatedAtISO: nowISO() });
  else await ctx.db.insert("paymentBatchSettings", { societyId, nextFileCreationNumber: 1, remittanceDefault: setting, updatedAtISO: nowISO() });
  return null;
}

export async function setVendorSettingPortable(ctx: PortableMutationCtx, { vendorId, setting }: { vendorId: string; setting: string }) {
  const vendor = await requireOwnedRow<Row>(ctx, "accountingCounterparties", vendorId);
  await requireFinancePermission(ctx, vendor.societyId, "financials:write");
  if (setting !== "" && !isRemittanceSetting(setting)) throw new Error("Choose send automatically, ask each time or never.");
  await ctx.db.patch(String(vendor._id), { remittanceAdvice: setting || undefined, updatedAtISO: nowISO() });
  return null;
}

