/**
 * PORTABLE FUNCTIONS: paying invoices online by card through the workspace's
 * own Stripe account.
 *
 * - A "Pay online" link per invoice (`invoicePayLinks`) opens the public pay
 *   page (`publicPayPage`), which starts a Stripe Checkout session for the
 *   balance due (convex/onlinePayments.ts `startCheckout`, hosted only).
 * - Stripe's webhook (convex/http.ts → `applyStripeEvent`) records the
 *   payment on the invoice once per payment intent: Dr Stripe clearing / Cr
 *   Accounts receivable through the invoice's own settlement path, and the fee
 *   Stripe kept as Dr Payment processing fees / Cr Stripe clearing. A payment
 *   for less than the balance leaves the invoice partly paid. Every event id
 *   is recorded, so a retried or repeated delivery changes nothing.
 * - Stripe's payout to the bank is matched to the bank deposit: Dr the bank
 *   account / Cr Stripe clearing, the deposit marked matched.
 *
 * The Stripe secret key and webhook signing secret never pass through here:
 * they live in the access vault and are read by the hosted server only.
 */
import { isDeletionPending } from "../workspaceDeletionLock";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "./access";
import { actorFor } from "./expenseReports";
import { cashLedgerAccountId } from "./bankAccounts";
import { claimDeposit, restoreDepositEntry } from "./invoiceLedger";
import { recordPaymentPortable as recordInvoicePayment } from "./invoices";
import { computeInvoiceTotals, isIssuedInvoice, paidCents } from "../invoicing";
import { cleanInvoiceTemplate } from "../invoiceCommerce";
import { ensureNamedAccount, organizationDate, postJournalOnce, postingBlock, randomToken, voidJournalEntry, workspaceCurrency } from "./ledgerOps";
import { feePostingLines, payoutDepositCandidates, payoutPostingLines, type StripeInvoicePaymentEvent, type StripePayoutEvent } from "../stripeInvoiceEvents";

const FEE_SOURCE = "stripe_fee";
const PAYOUT_SOURCE = "stripe_payout";
const EVENT_RESOURCE = "invoice_event";

const nowISO = () => new Date().toISOString();

async function connectionFor(ctx: PortableQueryCtx, societyId: string): Promise<PortableDoc | null> {
  const rows = await ctx.db.query("stripeConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return rows.sort((a, b) => String(b.updatedAtISO).localeCompare(String(a.updatedAtISO)))[0] ?? null;
}

/** Connected with both the secret key and the webhook signing secret, so payments get recorded. */
function isReady(connection: PortableDoc | null): boolean {
  return connection?.status === "connected" && connection.mode === "live" && Boolean(connection.secretKeyVaultItemId) && Boolean(connection.webhookSecretVaultItemId);
}

function balanceOf(invoice: PortableDoc): { totalCents: number; paidCents: number; balanceCents: number } {
  const totalCents = computeInvoiceTotals(invoice.lines ?? [], invoice.discount, invoice.money).totalCents;
  const paid = paidCents(invoice.payments ?? []);
  return { totalCents, paidCents: paid, balanceCents: Math.max(0, totalCents - paid) };
}

/** Why this invoice can't be paid online right now, or null. */
export function payOnlineBlock(invoice: PortableDoc, currency: string, connected: boolean): string | null {
  if (!connected) return "Finish connecting Stripe in Online payments first (secret key and webhook signing secret).";
  if (currency !== "CAD" && currency !== "USD") return "Card payment is available in CAD and USD.";
  if (invoice.status === "void") return "This invoice is void.";
  if (!isIssuedInvoice(String(invoice.status))) return "Issue the invoice before sharing a payment link.";
  if (String(invoice.currency).toUpperCase() !== currency) return `Online payment is available for invoices in ${currency}.`;
  const { balanceCents } = balanceOf(invoice);
  if (balanceCents <= 0) return "This invoice is paid.";
  if (balanceCents < 50) return "The balance needs to be at least 0.50 to pay by card.";
  return null;
}

function connectionView(connection: PortableDoc | null) {
  if (!connection) return null;
  return {
    _id: connection._id,
    status: connection.status as "connected" | "disconnected",
    label: String(connection.label),
    mode: connection.mode as "live" | "test",
    hasSecretKey: Boolean(connection.secretKeyVaultItemId),
    hasWebhookSecret: Boolean(connection.webhookSecretVaultItemId),
    clearingAccountId: connection.clearingAccountId as string | undefined,
    feeAccountId: connection.feeAccountId as string | undefined,
    connectedAtISO: String(connection.connectedAtISO),
    lastEventAtISO: connection.lastEventAtISO as string | undefined,
  };
}

export async function workspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [connection, links, payments, payouts, invoices, currency] = await Promise.all([
    connectionFor(ctx, societyId),
    ctx.db.query("invoicePayLinks").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("stripeInvoicePayments").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("stripePayouts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("invoices").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    workspaceCurrency(ctx, societyId),
  ]);
  const invoiceById = new Map(invoices.map((row) => [String(row._id), row]));
  const unmatched = payouts.filter((payout) => payout.status === "paid" && !payout.financialTransactionId);
  const deposits = unmatched.length
    ? (await ctx.db.query("financialTransactions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()).filter((txn) => txn.amountCents > 0)
    : [];
  return {
    currency,
    connection: connectionView(connection),
    payLinks: links
      .filter((link) => link.status === "active")
      .map((link) => ({ _id: link._id, invoiceId: link.invoiceId, token: link.token, createdAtISO: link.createdAtISO, invoiceNumber: invoiceById.get(String(link.invoiceId))?.number ?? "", billToName: invoiceById.get(String(link.invoiceId))?.billToName ?? "" })),
    payments: payments
      .sort((a, b) => String(b.createdAtISO).localeCompare(String(a.createdAtISO)))
      .map((payment) => ({
        _id: payment._id,
        invoiceId: payment.invoiceId,
        invoiceNumber: invoiceById.get(String(payment.invoiceId))?.number ?? "",
        billToName: invoiceById.get(String(payment.invoiceId))?.billToName ?? "",
        amountCents: payment.amountCents,
        feeCents: payment.feeCents as number | undefined,
        netCents: payment.netCents as number | undefined,
        currency: payment.currency,
        paymentDate: payment.paymentDate,
        status: payment.status as "recorded" | "needs_review",
        reviewNote: payment.reviewNote as string | undefined,
        payoutId: payment.payoutId as string | undefined,
      })),
    payouts: payouts
      .sort((a, b) => String(b.arrivalDate).localeCompare(String(a.arrivalDate)))
      .map((payout) => ({
        _id: payout._id,
        stripePayoutId: payout.stripePayoutId,
        amountCents: payout.amountCents,
        currency: payout.currency,
        arrivalDate: payout.arrivalDate,
        status: payout.status,
        financialTransactionId: payout.financialTransactionId as string | undefined,
        matchedAtISO: payout.matchedAtISO as string | undefined,
        candidates: payout.financialTransactionId || payout.status !== "paid"
          ? []
          : payoutDepositCandidates({ amountCents: Number(payout.amountCents), arrivalDate: String(payout.arrivalDate) }, deposits as Array<{ _id: string; date: string; amountCents: number; matchedKind?: string; description?: string }>)
              .slice(0, 5)
              .map((txn) => ({ _id: txn._id, date: txn.date, amountCents: txn.amountCents, description: String((txn as PortableDoc).description ?? "") })),
      })),
  };
}

/** The pay link and online payments of one invoice (the invoice drawer). */
export async function forInvoicePortable(ctx: PortableQueryCtx, { invoiceId }: { invoiceId: string }) {
  const invoice = await requireOwnedRow(ctx, "invoices", invoiceId);
  const societyId = String(invoice.societyId);
  const [connection, links, payments, currency] = await Promise.all([
    connectionFor(ctx, societyId),
    ctx.db.query("invoicePayLinks").withIndex("by_invoice", (q) => q.eq("invoiceId", invoiceId)).collect(),
    ctx.db.query("stripeInvoicePayments").withIndex("by_invoice", (q) => q.eq("invoiceId", invoiceId)).collect(),
    workspaceCurrency(ctx, societyId),
  ]);
  const link = links.find((row) => row.status === "active") ?? null;
  return {
    connected: isReady(connection),
    block: payOnlineBlock(invoice, currency, isReady(connection)),
    link: link ? { _id: link._id, token: String(link.token), createdAtISO: String(link.createdAtISO) } : null,
    payments: payments.map((payment) => ({ _id: payment._id, amountCents: payment.amountCents, feeCents: payment.feeCents as number | undefined, paymentDate: payment.paymentDate, status: payment.status })),
  };
}

export async function createPayLinkPortable(ctx: PortableMutationCtx, { invoiceId }: { invoiceId: string }) {
  const invoice = await requireOwnedRow(ctx, "invoices", invoiceId);
  const societyId = String(invoice.societyId);
  const connection = await connectionFor(ctx, societyId);
  const block = payOnlineBlock(invoice, await workspaceCurrency(ctx, societyId), isReady(connection));
  if (block) throw new Error(block);
  const existing = (await ctx.db.query("invoicePayLinks").withIndex("by_invoice", (q) => q.eq("invoiceId", invoiceId)).collect()).find((row) => row.status === "active");
  if (existing) return { _id: existing._id, token: String(existing.token) };
  const actor = await actorFor(ctx, societyId);
  const token = randomToken();
  const id = await ctx.db.insert("invoicePayLinks", {
    societyId,
    invoiceId,
    token,
    status: "active",
    ...(actor.id ? { createdByUserId: actor.id } : {}),
    createdAtISO: nowISO(),
  });
  await ctx.db.patch(invoiceId, { timeline: [...(invoice.timeline ?? []), { atISO: nowISO(), kind: "pay_link", label: "Online payment link created", actorName: actor.name }], updatedAtISO: nowISO() });
  return { _id: id, token };
}

export async function revokePayLinkPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const link = await requireOwnedRow(ctx, "invoicePayLinks", id);
  if (link.status === "revoked") return null;
  await ctx.db.patch(id, { status: "revoked", revokedAtISO: nowISO() });
  return null;
}

export async function saveAccountsPortable(ctx: PortableMutationCtx, args: { societyId: string; clearingAccountId?: string; feeAccountId?: string }) {
  const connection = await connectionFor(ctx, args.societyId);
  if (!connection) throw new Error("Connect a Stripe account first.");
  const currency = await workspaceCurrency(ctx, args.societyId);
  const [clearing, fee] = await Promise.all([
    args.clearingAccountId ? getOwned(ctx, "financialAccounts", args.clearingAccountId, args.societyId) : null,
    args.feeAccountId ? getOwned(ctx, "financialAccounts", args.feeAccountId, args.societyId) : null,
  ]);
  if ([clearing, fee].some((account) => account && (account.currency ?? "CAD") !== currency)) throw new Error(`Choose accounts in ${currency}.`);
  if (clearing && clearing.accountType !== "Asset") throw new Error("Choose an asset account for Stripe clearing.");
  if (fee && fee.accountType !== "Expense") throw new Error("Choose an expense account for Stripe fees.");
  await ctx.db.patch(connection._id, { clearingAccountId: args.clearingAccountId, feeAccountId: args.feeAccountId, updatedAtISO: nowISO() });
  return null;
}

/**
 * The public pay page: what the customer sees from the link in their email.
 * Anyone with the token may read it, so it carries only the invoice summary.
 */
export async function publicPayPagePortable(ctx: PortableQueryCtx, { token }: { token: string }) {
  if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) return null;
  const link = await ctx.db.query("invoicePayLinks").withIndex("by_token", (q) => q.eq("token", token)).first();
  if (!link || link.status !== "active") return null;
  const invoice = await ctx.db.get(String(link.invoiceId), "invoices");
  const society = await ctx.db.get(String(link.societyId), "societies");
  if (!invoice || !society || invoice.societyId !== link.societyId) return null;
  if (isDeletionPending(society)) return null;
  const connection = await connectionFor(ctx, String(link.societyId));
  const currency = await workspaceCurrency(ctx, String(link.societyId));
  const { totalCents, paidCents: paid, balanceCents } = balanceOf(invoice);
  const block = payOnlineBlock(invoice, currency, isReady(connection));
  const totals = computeInvoiceTotals(invoice.lines ?? [], invoice.discount, invoice.money);
  const template = cleanInvoiceTemplate(invoice.documentTemplate);
  const issuer = (invoice.issuerSnapshot ?? {}) as PortableDoc;
  const logoStorageId = issuer.logoStorageId ?? society.logoStorageId;
  let logoUrl: string | undefined;
  if (logoStorageId && template.showLogo !== false) {
    try {
      logoUrl = (await ctx.capabilities.storage.getDownloadUrl({ storageKey: String(logoStorageId) })).url ?? undefined;
    } catch {
      logoUrl = undefined;
    }
  }
  const organization = {
    name: String(issuer.name ?? society.name ?? ""),
    address: issuer.address ?? society.mailingAddress ?? society.registeredOfficeAddress,
    email: issuer.email ?? society.publicContactEmail ?? society.officialEmail,
    registrationNumber: issuer.registrationNumber ?? society.incorporationNumber,
    logoUrl,
  };
  const lines = (invoice.lines ?? []).slice(0, 100) as PortableDoc[];
  return {
    organizationName: organization.name,
    // The invoice's own branding, so the page looks like the document the customer received.
    organization: { ...organization, accentColor: template.accentColor, logoSvg: template.brand?.logoSvg, customLogo: template.customLogo },
    invoice: {
      number: String(invoice.number),
      issueDate: String(invoice.issueDate),
      dueDate: String(invoice.dueDate),
      billToName: String(invoice.billToName),
      currency: String(invoice.currency),
      reference: invoice.reference ? String(invoice.reference) : undefined,
      memo: invoice.memo ? String(invoice.memo) : undefined,
      totalCents,
      paidCents: paid,
      balanceCents,
      subtotalCents: totals.subtotalCents,
      discountCents: totals.discountCents,
      shippingCents: totals.shippingCents,
      withholdingCents: totals.withholdingCents,
      taxes: totals.taxes.filter((tax) => tax.cents !== 0).map((tax) => ({ label: String(tax.label), ratePercent: Number(tax.ratePercent), cents: tax.cents })),
      lines: lines.map((line, index) => ({ item: String(line.item ?? ""), description: line.description ? String(line.description) : undefined, quantity: Number(line.quantity ?? 0), unitPriceCents: Number(line.unitPriceCents ?? 0), amountCents: totals.lineAmounts[index] ?? Math.round(Number(line.quantity ?? 0) * Number(line.unitPriceCents ?? 0)) })),
    },
    // How the organization takes payment for this invoice, as printed on it.
    paymentMethods: ((invoice.paymentMethods ?? []) as PortableDoc[]).filter((method) => method.type !== "card").map((method) => ({ type: String(method.type), name: String(method.name), details: String(method.details) })),
    paymentInstructions: invoice.paymentInstructions ? String(invoice.paymentInstructions) : undefined,
    // The frozen document fields the PDF is built from (no payment or bookkeeping history).
    document: invoice.status === "void" ? null : {
      number: invoice.number, issueDate: invoice.issueDate, dueDate: invoice.dueDate, terms: invoice.terms, reference: invoice.reference,
      currency: invoice.currency, billToName: invoice.billToName, billToAddress: invoice.billToAddress,
      shipToName: invoice.shipToName, shipToAddress: invoice.shipToAddress, lines: invoice.lines ?? [], discount: invoice.discount, memo: invoice.memo,
      money: invoice.money, documentExtras: invoice.documentExtras, documentTemplate: invoice.documentTemplate,
      paymentMethods: invoice.paymentMethods, paymentInstructions: invoice.paymentInstructions, askPaymentReference: invoice.askPaymentReference,
      issuerSnapshot: invoice.issuerSnapshot, issuerTaxRegistrationsSnapshot: invoice.issuerTaxRegistrationsSnapshot, issuerLogoUrl: logoUrl ?? null,
      lifecycle: invoice.status, issuedAtISO: invoice.issuedAtISO, sentAtISO: invoice.sentAtISO,
    },
    paid: balanceCents <= 0 && invoice.status !== "void",
    voided: invoice.status === "void",
    canPay: block === null,
    reason: block && balanceCents > 0 && invoice.status !== "void" ? "Card payment isn't available for this invoice. Use one of the ways to pay below, or contact the organization." : null,
    testMode: connection?.mode === "test",
  };
}

/* ------------------------------------------------------------ webhooks */

type EventResult = { outcome: "recorded" | "duplicate" | "needs_review" | "payout" | "ignored"; note?: string };

async function alreadyProcessed(ctx: PortableQueryCtx, societyId: string, eventId: string): Promise<boolean> {
  return Boolean(await ctx.db.query("integrationSyncStates")
    .withIndex("by_society_provider_resourceType_resourceId", (q) => q.eq("societyId", societyId).eq("provider", "stripe").eq("resourceType", EVENT_RESOURCE).eq("resourceId", eventId))
    .first());
}

async function markProcessed(ctx: PortableMutationCtx, societyId: string, eventId: string, externalResourceId: string, status: string) {
  const at = nowISO();
  await ctx.db.insert("integrationSyncStates", { societyId, provider: "stripe", resourceType: EVENT_RESOURCE, resourceId: eventId, externalResourceId, status, createdAtISO: at, updatedAtISO: at });
}

/**
 * Apply one verified Stripe event for the workspace that owns `connectionId`.
 * Idempotent on the event id and, for payments, on the payment intent.
 */
export async function applyStripeEvent(
  ctx: PortableMutationCtx,
  args: { connectionId: string; event: StripeInvoicePaymentEvent | StripePayoutEvent; fee?: { feeCents: number; netCents: number } | null },
): Promise<EventResult> {
  const connection = await ctx.db.get(args.connectionId, "stripeConnections");
  if (!connection || connection.status !== "connected" || connection.mode !== "live") return { outcome: "ignored", note: "Live Stripe connection is unavailable." };
  const societyId = String(connection.societyId);
  const event = args.event;
  if (await alreadyProcessed(ctx, societyId, event.eventId)) return { outcome: "duplicate" };
  await ctx.db.patch(connection._id, { lastEventAtISO: nowISO() });

  if (event.kind === "payout") {
    const existing = await ctx.db.query("stripePayouts").withIndex("by_society_payout", (q) => q.eq("societyId", societyId).eq("stripePayoutId", event.payoutId)).first();
    const at = nowISO();
    if (existing) await ctx.db.patch(existing._id, { status: event.status, amountCents: event.amountCents, arrivalDate: event.arrivalDate, updatedAtISO: at });
    else await ctx.db.insert("stripePayouts", { societyId, stripePayoutId: event.payoutId, amountCents: event.amountCents, currency: event.currency, arrivalDate: event.arrivalDate, status: event.status, createdAtISO: at, updatedAtISO: at });
    await markProcessed(ctx, societyId, event.eventId, event.payoutId, "processed");
    return { outcome: "payout" };
  }

  // The invoice must belong to the workspace whose Stripe account took the money.
  if (event.societyId !== societyId) {
    await markProcessed(ctx, societyId, event.eventId, event.paymentIntentId, "ignored");
    return { outcome: "ignored", note: "The checkout belongs to another workspace." };
  }
  const duplicate = await ctx.db.query("stripeInvoicePayments").withIndex("by_society_intent", (q) => q.eq("societyId", societyId).eq("paymentIntentId", event.paymentIntentId)).first();
  if (duplicate) {
    await markProcessed(ctx, societyId, event.eventId, event.paymentIntentId, "duplicate");
    return { outcome: "duplicate" };
  }
  const invoice = await ctx.db.get(event.invoiceId, "invoices");
  const at = nowISO();
  const paymentDate = await organizationDate(ctx, societyId, event.createdISO);
  const base = {
    societyId,
    invoiceId: event.invoiceId,
    checkoutSessionId: event.checkoutSessionId,
    paymentIntentId: event.paymentIntentId,
    amountCents: event.amountCents,
    currency: event.currency,
    ...(args.fee ? { feeCents: args.fee.feeCents, netCents: args.fee.netCents } : {}),
    paymentDate,
    createdAtISO: at,
    updatedAtISO: at,
  };
  if (!invoice || invoice.societyId !== societyId) {
    await markProcessed(ctx, societyId, event.eventId, event.paymentIntentId, "ignored");
    return { outcome: "ignored", note: "Invoice not found." };
  }
  const payLink = event.payLinkId ? await ctx.db.get(event.payLinkId, "invoicePayLinks") : null;
  const payLinkId = payLink && payLink.invoiceId === invoice._id ? { payLinkId: payLink._id } : {};
  const result = await recordStripePayment(ctx, { invoice, connection, amountCents: event.amountCents, currency: event.currency, paymentDate, paymentIntentId: event.paymentIntentId, fee: args.fee ?? null });
  await ctx.db.insert("stripeInvoicePayments", { ...base, ...payLinkId, ...result.fields });
  await markProcessed(ctx, societyId, event.eventId, event.paymentIntentId, result.fields.status);
  if (result.fields.status === "needs_review") {
    await ctx.db.insert("notifications", {
      societyId,
      kind: "billing",
      severity: "warn",
      title: `Card payment for ${invoice.number} needs a look`,
      body: String(result.fields.reviewNote ?? ""),
      linkHref: "/app/financials/online-payments",
      createdAtISO: at,
    });
  }
  return { outcome: result.fields.status === "recorded" ? "recorded" : "needs_review", note: result.fields.reviewNote };
}

async function recordStripePayment(
  ctx: PortableMutationCtx,
  input: { invoice: PortableDoc; connection: PortableDoc; amountCents: number; currency: string; paymentDate: string; paymentIntentId: string; fee: { feeCents: number; netCents: number } | null },
): Promise<{ fields: { status: "recorded" | "needs_review"; reviewNote?: string; invoicePaymentKey?: string; feeJournalEntryId?: string } }> {
  const { invoice, connection } = input;
  const societyId = String(invoice.societyId);
  const currency = await workspaceCurrency(ctx, societyId);
  const notes: string[] = [];
  if (input.currency !== currency || String(invoice.currency).toUpperCase() !== currency) {
    return { fields: { status: "needs_review", reviewNote: `Stripe paid in ${input.currency}; record it on the invoice by hand with the exchange rate.` } };
  }
  const clearing = connection.clearingAccountId ? await ctx.db.get(String(connection.clearingAccountId), "financialAccounts") : await ensureNamedAccount(ctx, societyId, "stripeClearing", currency);
  if (!clearing) return { fields: { status: "needs_review", reviewNote: "The Stripe clearing account is missing. Choose one in Online payments." } };
  const { balanceCents } = balanceOf(invoice);
  const idempotencyKey = `stripe:${input.paymentIntentId}`.slice(0, 100);
  const previous = (invoice.payments ?? []).find((row: PortableDoc) => row.idempotencyKey === idempotencyKey);
  if (previous?.reversedDate) return { fields: { status: "needs_review", reviewNote: "The invoice payment was reversed. Review the Stripe payment and any refund manually." } };
  const applied = previous ? Number(previous.amountCents) : Math.min(balanceCents, input.amountCents);
  let invoicePaymentKey: string | undefined = previous?.key;
  if (!invoicePaymentKey && applied > 0 && invoice.status !== "void") {
    try {
      invoicePaymentKey = String(await recordInvoicePayment(ctx, {
        id: String(invoice._id),
        date: input.paymentDate,
        amountCents: applied,
        method: "card",
        idempotencyKey,
        reference: input.paymentIntentId.slice(0, 100),
        note: "Paid online by card (Stripe)",
        depositAccountId: String(clearing._id),
      }));
    } catch (error) {
      notes.push(`Stripe took ${(input.amountCents / 100).toFixed(2)} but it couldn't be recorded on the invoice: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (!invoicePaymentKey) {
    notes.push(invoice.status === "void" ? "The invoice was void when Stripe took the payment. Refund it in Stripe or record it elsewhere." : "The invoice was already paid when Stripe took this payment. Refund it in Stripe or apply it elsewhere.");
  }
  if (input.amountCents > applied && applied > 0) notes.push(`Stripe took ${((input.amountCents - applied) / 100).toFixed(2)} more than the balance. Refund the difference in Stripe or apply it to another invoice.`);
  let feeJournalEntryId: string | undefined;
  if (input.fee && input.fee.feeCents > 0) {
    const feeAccount = connection.feeAccountId ? await ctx.db.get(String(connection.feeAccountId), "financialAccounts") : await ensureNamedAccount(ctx, societyId, "processingFees", currency);
    const block = await postingBlock(ctx, societyId, input.paymentDate);
    if (!feeAccount) notes.push("The fee account is missing; the Stripe fee wasn't posted.");
    else if (block) notes.push(`The Stripe fee wasn't posted: ${block}`);
    else {
      feeJournalEntryId = (await postJournalOnce(ctx, {
        societyId,
        source: FEE_SOURCE,
        key: `stripe:${input.paymentIntentId}:fee`,
        date: input.paymentDate,
        memo: `Stripe fee: invoice ${invoice.number}`,
        lines: feePostingLines({ feeCents: input.fee.feeCents, feeAccountId: String(feeAccount._id), clearingAccountId: String(clearing._id), label: `invoice ${invoice.number}` }),
        counterpartyId: invoice.counterpartyId,
      })).entryId;
    }
  } else if (!input.fee) {
    notes.push("Stripe's fee wasn't available yet; it will be part of the payout difference.");
  }
  const blocking = !invoicePaymentKey || input.amountCents > applied || Boolean(input.fee?.feeCents && !feeJournalEntryId);
  return {
    fields: {
      status: blocking ? "needs_review" : "recorded",
      ...(notes.length ? { reviewNote: notes.join(" ") } : {}),
      ...(invoicePaymentKey ? { invoicePaymentKey } : {}),
      ...(feeJournalEntryId ? { feeJournalEntryId } : {}),
    },
  };
}

/** Try a payment that needed review again (after the books reopened, an account was chosen…). */
export async function retryPaymentPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const payment = await requireOwnedRow(ctx, "stripeInvoicePayments", id);
  if (payment.status === "recorded") return null;
  const societyId = String(payment.societyId);
  const invoice = await getOwned(ctx, "invoices", String(payment.invoiceId), societyId);
  const connection = await connectionFor(ctx, societyId);
  if (!connection) throw new Error("Connect a Stripe account first.");
  const fee = typeof payment.feeCents === "number" ? { feeCents: payment.feeCents, netCents: Number(payment.netCents ?? payment.amountCents - payment.feeCents) } : null;
  const result = await recordStripePayment(ctx, { invoice, connection, amountCents: payment.amountCents, currency: payment.currency, paymentDate: payment.paymentDate, paymentIntentId: payment.paymentIntentId, fee });
  await ctx.db.patch(id, { ...result.fields, reviewNote: result.fields.reviewNote, updatedAtISO: nowISO() });
  return result.fields.status;
}

/* --------------------------------------------------------------- payouts */

export async function matchPayoutPortable(ctx: PortableMutationCtx, { id, financialTransactionId }: { id: string; financialTransactionId: string }) {
  const payout = await requireOwnedRow(ctx, "stripePayouts", id);
  const societyId = String(payout.societyId);
  if (payout.financialTransactionId) throw new Error("This payout is already matched.");
  if (payout.status !== "paid") throw new Error("Only a payout Stripe sent can be matched.");
  if (payout.currency !== await workspaceCurrency(ctx, societyId)) throw new Error("Match this payout in the books currency.");
  const txn = await getOwned(ctx, "financialTransactions", financialTransactionId, societyId);
  if (txn.amountCents !== payout.amountCents) throw new Error(`Match a deposit of exactly ${(payout.amountCents / 100).toFixed(2)}.`);
  if (txn.matchedKind) throw new Error("That deposit is already matched to something else.");
  const connection = await connectionFor(ctx, societyId);
  const currency = await workspaceCurrency(ctx, societyId);
  const clearing = connection?.clearingAccountId ? await getOwned(ctx, "financialAccounts", String(connection.clearingAccountId), societyId) : await ensureNamedAccount(ctx, societyId, "stripeClearing", currency);
  const bankAccountId = await cashLedgerAccountId(ctx, societyId, String(txn.accountId));
  const bankAccount = await getOwned(ctx, "financialAccounts", bankAccountId, societyId);
  if (bankAccount.currency !== currency) throw new Error("Match a bank deposit in the payout currency.");
  const actor = await actorFor(ctx, societyId);
  const block = await postingBlock(ctx, societyId, txn.date);
  if (block) throw new Error(block);
  const voidedTransactionEntryId = await claimDeposit(ctx, societyId, txn._id);
  const { entryId } = await postJournalOnce(ctx, {
    societyId,
    source: PAYOUT_SOURCE,
    key: `stripe:${payout.stripePayoutId}:${txn._id}`,
    date: String(txn.date),
    memo: `Stripe payout ${payout.stripePayoutId}`,
    lines: payoutPostingLines({ amountCents: payout.amountCents, bankAccountId, clearingAccountId: String(clearing._id), financialTransactionId: txn._id, label: "Stripe payout" }),
    ...(actor.id ? { createdByUserId: actor.id } : {}),
  });
  const at = nowISO();
  await ctx.db.patch(txn._id, {
    matchedKind: "stripe_payout",
    matchedId: payout._id,
    category: String(clearing.name),
    accountingAccountId: clearing._id,
    reconciledAtISO: txn.reconciledAtISO ?? at,
    reconciledByName: txn.reconciledByName ?? actor.name,
    reconciliationNote: `Stripe payout ${payout.stripePayoutId}`,
  });
  await ctx.db.patch(payout._id, { financialTransactionId: txn._id, journalEntryId: entryId, ...(voidedTransactionEntryId ? { voidedTransactionEntryId } : {}), matchedAtISO: at, matchedByName: actor.name, updatedAtISO: at });
  return entryId;
}

export async function unmatchPayoutPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const payout = await requireOwnedRow(ctx, "stripePayouts", id);
  const societyId = String(payout.societyId);
  if (!payout.financialTransactionId) return null;
  await voidJournalEntry(ctx, societyId, payout.journalEntryId);
  await restoreDepositEntry(ctx, societyId, payout.voidedTransactionEntryId);
  const txn = await ctx.db.get(String(payout.financialTransactionId), "financialTransactions");
  if (txn && txn.societyId === societyId && txn.matchedKind === "stripe_payout") {
    await ctx.db.patch(txn._id, { matchedKind: undefined, matchedId: undefined, reconciledAtISO: undefined, reconciledByName: undefined, reconciliationNote: undefined, category: undefined, accountingAccountId: undefined });
  }
  await ctx.db.patch(payout._id, { financialTransactionId: undefined, journalEntryId: undefined, voidedTransactionEntryId: undefined, matchedAtISO: undefined, matchedByName: undefined, updatedAtISO: nowISO() });
  return null;
}
