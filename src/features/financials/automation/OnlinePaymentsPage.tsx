import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "@/hooks/useSociety";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { PageHeader, PageLoading, SeedPrompt } from "@/pages/_helpers";
import type { workspacePortable } from "../../../../shared/functions/onlinePayments";
import { AccountSelect, FinancePanel, useFinanceOperation } from "./financeWorkflow";
import { CreditCard } from "lucide-react";
import { Money } from "@/components/Money";
import { formatDate } from "@/lib/format";

/** Stripe's payout states in plain words. */
const PAYOUT_STATUS: Record<string, string> = { paid: "Paid out", pending: "On its way", in_transit: "On its way", failed: "Failed", canceled: "Canceled" };

type Workspace = Awaited<ReturnType<typeof workspacePortable>>;

export function OnlinePaymentsPage() {
  const society = useSociety();
  const local = isLocalDataRuntime();
  const { canManageIntegration, canWrite } = useFinancePermissions();
  const args = society && !local ? { societyId: society._id } : "skip";
  const data = useQuery(api.onlinePayments.workspace, args) as Workspace | undefined;
  const webhook = useQuery(api.onlinePayments.webhookAddress, canManageIntegration ? args : "skip") as string | null | undefined;
  const connect = useMutation(api.onlinePayments.connect);
  const disconnect = useMutation(api.onlinePayments.disconnect);
  const retry = useMutation(api.onlinePayments.retryPayment);
  const match = useMutation(api.onlinePayments.matchPayout);
  const unmatch = useMutation(api.onlinePayments.unmatchPayout);
  const { busy, run, feedback } = useFinanceOperation();
  if (society === undefined || (!local && society && !data)) return <PageLoading />;
  if (!society) return <SeedPrompt />;
  const connection = data?.connection;
  const connected = connection?.status === "connected";
  const ready = connected && connection.hasSecretKey && connection.hasWebhookSecret;
  return <div className="page finance-workflow__stack online-payments-page">
    <PageHeader
      title="Online payments"
      icon={<CreditCard size={16} />}
      iconColor="green"
      description="Let customers pay invoices by card through Stripe, and match Stripe's payouts to the bank."
    />
    {local ? <FinancePanel title="Stripe">
      <p>Card payments need a hosted workspace, where the Stripe keys are kept encrypted. There, connect Stripe with its secret key and webhook signing secret: each sent invoice then gets a Pay online link, card payments are recorded on the invoice, and Stripe&apos;s payouts can be matched to bank deposits.</p>
    </FinancePanel> : <>
      <FinancePanel title="Stripe connection">
        <p role="status">{ready ? `Connected · ${connection.mode === "test" ? "Test mode" : "Live mode"}` : connected ? "Setup incomplete" : "Disconnected"}</p>
        {connection?.mode === "test" && <p>Save live-mode credentials and a live webhook signing secret to enable public payment links. Stripe test events cannot affect the books.</p>}
        {canManageIntegration && <>
          <form className="finance-workflow__stack" onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const input = new FormData(form);
            const secretKey = String(input.get("secretKey") ?? "").trim();
            const webhookSecret = String(input.get("webhookSecret") ?? "").trim();
            void run(async () => {
              await connect({ societyId: society._id, ...(secretKey && { secretKey }), ...(webhookSecret && { webhookSecret }) });
              form.reset();
            }, "Stripe credentials saved.");
          }}>
            <div className="finance-workflow__grid">
              <label>Stripe secret key<input name="secretKey" type="password" autoComplete="new-password" placeholder={connection?.hasSecretKey ? "Saved · enter to replace" : "sk_test_…"} required={!connection?.hasSecretKey} /></label>
              <label>Webhook signing secret<input name="webhookSecret" type="password" autoComplete="new-password" placeholder={connection?.hasWebhookSecret ? "Saved · enter to replace" : "whsec_…"} /></label>
            </div>
            {webhook && <label>Stripe webhook endpoint<input value={webhook} readOnly onFocus={(event) => event.target.select()} /></label>}
            {webhook && <p>In Stripe, enable <code>checkout.session.completed</code>, <code>checkout.session.async_payment_succeeded</code>, <code>payout.paid</code>, and <code>payout.failed</code>, and <code>payout.canceled</code> for this endpoint. Save its signing secret here.</p>}
            <div className="finance-workflow__actions">
              <button className="btn btn--accent" disabled={busy}>Save Stripe credentials</button>
              {webhook && <button type="button" className="btn" disabled={busy} onClick={() => void run(() => navigator.clipboard.writeText(webhook), "Webhook endpoint copied.")}>Copy webhook endpoint</button>}
              {connected && <button type="button" className="btn" disabled={busy} onClick={() => void run(() => disconnect({ societyId: society._id }), "Stripe disconnected. Public links are paused.")}>Disconnect Stripe</button>}
            </div>
          </form>
          {connected && webhook === null && <p className="notice notice--info">The deployment needs a Convex site URL before Stripe can deliver webhooks.</p>}
        </>}
        {feedback}
      </FinancePanel>
      {data && connection && canManageIntegration && <StripeAccounts key={connection._id} societyId={society._id} data={data} />}
      <FinancePanel title="Card payments">
        {data?.payments.length ? <ul className="finance-workflow__list">{data.payments.map((payment) => <li key={payment._id} className="finance-workflow__stack">
          <span><Link to={`/app/invoices?invoice=${encodeURIComponent(payment.invoiceId)}`}>{payment.invoiceNumber || "Invoice"}</Link> · <Money cents={payment.amountCents} currency={payment.currency} /> · {formatDate(payment.paymentDate)} · {payment.status === "needs_review" ? "Needs review" : "Recorded"}</span>
          {payment.reviewNote && <small>{payment.reviewNote}</small>}
          {canWrite && payment.status === "needs_review" && <div className="finance-workflow__actions"><button className="btn" disabled={busy} onClick={() => void run(() => retry({ id: payment._id }))}>Retry recording payment</button></div>}
        </li>)}</ul> : <p className="muted">No card payments received.</p>}
      </FinancePanel>
      <FinancePanel title="Stripe payouts">
        {data?.payouts.length ? <ul className="finance-workflow__list">{data.payouts.map((payout) => <li key={payout._id} className="finance-workflow__stack">
          <span><Money cents={payout.amountCents} currency={payout.currency} /> · {formatDate(payout.arrivalDate)} · {payout.financialTransactionId ? "Matched" : PAYOUT_STATUS[payout.status] ?? payout.status}</span>
          {canWrite && <div className="finance-workflow__actions">
            {payout.financialTransactionId ? <button className="btn" disabled={busy} onClick={() => void run(() => unmatch({ id: payout._id }), "Payout match removed.")}>Unmatch payout</button> :
              payout.candidates.map((candidate) => <button key={candidate._id} className="btn" disabled={busy} onClick={() => void run(() => match({ id: payout._id, financialTransactionId: candidate._id }), "Payout matched.")}>Match {formatDate(candidate.date)} · {candidate.description || "bank deposit"}</button>)}
          </div>}
        </li>)}</ul> : <p className="muted">No payouts received.</p>}
      </FinancePanel>
    </>}
  </div>;
}

type Account = { _id: string; name: string; code?: string; currency: string; accountType: string; mergedIntoAccountId?: string };

function StripeAccounts({ societyId, data }: { societyId: string; data: Workspace }) {
  const chart = useQuery(api.accounting.chartAccounts, { societyId }) as Account[] | undefined;
  const save = useMutation(api.onlinePayments.saveAccounts);
  const [clearing, setClearing] = useState(data.connection?.clearingAccountId ?? "");
  const [fee, setFee] = useState(data.connection?.feeAccountId ?? "");
  const { busy, run, feedback } = useFinanceOperation();
  const accounts = (chart ?? []).filter((account) => account.currency === data.currency && !account.mergedIntoAccountId);
  return <FinancePanel title="Stripe ledger accounts">
    <form className="finance-workflow__stack" onSubmit={(event) => {
      event.preventDefault();
      void run(() => save({ societyId, ...(clearing && { clearingAccountId: clearing }), ...(fee && { feeAccountId: fee }) }), "Stripe ledger accounts saved.");
    }}>
      <div className="finance-workflow__grid">
        <AccountSelect label="Stripe clearing account" value={clearing} onChange={setClearing} accounts={accounts.filter((account) => account.accountType === "Asset")} placeholder="Use system Stripe clearing" disabled={!chart} />
        <AccountSelect label="Processing fee expense account" value={fee} onChange={setFee} accounts={accounts.filter((account) => account.accountType === "Expense")} placeholder="Use system processing fees" disabled={!chart} />
      </div>
      <div className="finance-workflow__actions"><button className="btn" disabled={busy || !chart}>Save ledger accounts</button></div>
      {feedback}
    </form>
  </FinancePanel>;
}
