import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Check, Copy, Inbox, KeyRound, Link2, RotateCw, ShieldOff, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import { appRouteAbsoluteHref } from "@/lib/appRouteHref";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Badge, Field } from "../../components/ui";
import { DatePicker } from "../../components/DatePicker";
import { Money } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { useConfirm, usePrompt } from "../../components/Modal";
import { formatDate, formatDateTime } from "../../lib/format";
import { EMPLOYEE_PAY_ROUTE } from "../../../shared/payrollSelfService";
import type { employeeAccessPortable, EmployeeRequestView, pendingRequestsPortable } from "../../../shared/functions/payrollSelfService";

type EmployeeAccess = Awaited<ReturnType<typeof employeeAccessPortable>>;
type PendingRequests = Awaited<ReturnType<typeof pendingRequestsPortable>>;

const LINK_STATE: Record<string, { label: string; tone: "success" | "warn" | "danger" | "neutral" }> = {
  active: { label: "Active", tone: "success" },
  expired: { label: "Expired", tone: "warn" },
  revoked: { label: "Revoked", tone: "neutral" },
  locked: { label: "Locked", tone: "danger" },
};

function payPageUrl(token: string) {
  return appRouteAbsoluteHref(`${EMPLOYEE_PAY_ROUTE}/${token}`);
}

/** What the employee asked for, in plain words. Bank details are masked. */
export function EmployeeRequestDetails({ request }: { request: EmployeeRequestView }) {
  if (request.kind === "address" && request.address) {
    const a = request.address;
    return <p className="employee-request__detail">{[a.line1, a.line2, `${a.city} ${a.province} ${a.postalCode}`, a.country].filter(Boolean).join(", ")}</p>;
  }
  if (request.kind === "bank" && request.bankMasked) {
    const b = request.bankMasked;
    return <p className="employee-request__detail">Institution {b.institution} · transit {b.transitMasked} · account {b.accountMasked}</p>;
  }
  if (request.kind === "td1" && request.td1) {
    const t = request.td1;
    return (
      <dl className="employee-request__td1">
        {t.federal && (
          <div>
            <dt>Federal TD1 ({t.year})</dt>
            <dd>
              Total claim <Money cents={t.federal.totalClaimCents} /> · more than one employer: {t.federal.multipleEmployers ? "yes" : "no"} · income below claim: {t.federal.totalIncomeLessThanClaims ? "yes" : "no"}
              {t.federal.additionalTaxCents > 0 && <> · extra tax per pay <Money cents={t.federal.additionalTaxCents} /></>}
            </dd>
          </div>
        )}
        {t.bc && (
          <div>
            <dt>B.C. TD1BC ({t.year})</dt>
            <dd>
              Total claim <Money cents={t.bc.totalClaimCents} /> · more than one employer: {t.bc.multipleEmployers ? "yes" : "no"} · income below claim: {t.bc.totalIncomeLessThanClaims ? "yes" : "no"}
            </dd>
          </div>
        )}
        <div>
          <dt>Signed</dt>
          <dd>{t.signedName}, a resident of Canada</dd>
        </div>
      </dl>
    );
  }
  return null;
}

/** One pending request with approve and decline. */
function RequestReview({ societyId, request }: { societyId: string; request: EmployeeRequestView }) {
  const approve = useMutation(api.payrollSelfService.approveRequest);
  const approveBank = useMutation(api.employeePayBanking.approve);
  const decline = useMutation(api.payrollSelfService.declineRequest);
  const toast = useToast();
  const prompt = usePrompt();
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const local = isLocalDataRuntime();
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(done);
    } catch (error) {
      toast.error("That didn't work", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  const onApprove = () =>
    run(
      () =>
        request.kind === "bank"
          ? approveBank({ societyId, requestId: request._id })
          : approve({ societyId, requestId: request._id, ...(request.kind === "td1" ? { reviewed, ...(effectiveFrom ? { effectiveFrom } : {}) } : {}) }),
      request.kind === "td1" ? "TD1 applied from its effective date" : request.kind === "bank" ? "Direct deposit account updated" : "Address updated",
    );
  const onDecline = async () => {
    const reason = await prompt({ title: "Decline this request?", message: "The employee sees that it was declined. Add a note for your records if you like.", placeholder: "Reason (optional)", confirmLabel: "Decline" });
    if (reason === null) return;
    await run(() => decline({ societyId, requestId: request._id, ...(reason.trim() ? { reason: reason.trim() } : {}) }), "Request declined");
  };
  return (
    <li className="employee-request">
      <div className="employee-request__head">
        <strong>{request.kindLabel}</strong>
        <span className="muted">sent {formatDateTime(request.submittedAtISO)}</span>
      </div>
      <EmployeeRequestDetails request={request} />
      {request.kind === "td1" && (
        <div className="employee-request__td1-review">
          <Field label="Effective payment date" hint="Leave blank for today. Paydays on or after this date use the new claim.">
            <DatePicker value={effectiveFrom} onChange={setEffectiveFrom} />
          </Field>
          <label className="checkbox">
            <input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} /> I reviewed the employee's signed declaration and every amount.
          </label>
        </div>
      )}
      {request.kind === "bank" && local && <p className="field__hint">Bank details can be approved only on the hosted workspace, where they are kept encrypted.</p>}
      <div className="employee-request__actions">
        <button type="button" className="btn btn--accent btn--sm" disabled={busy || (request.kind === "td1" && !reviewed) || (request.kind === "bank" && local)} onClick={() => void onApprove()}>
          <Check size={12} aria-hidden="true" /> Approve
        </button>
        <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void onDecline()}>
          <X size={12} aria-hidden="true" /> Decline
        </button>
      </div>
    </li>
  );
}

/**
 * The employee drawer's pay page section: invite, resend, renew and revoke
 * the personal link, when it was last opened, what happened with it, and the
 * employee's requests waiting for approval.
 */
export function EmployeePayAccessPanel({
  societyId,
  employeeId,
  former = false,
  focus = false,
}: {
  societyId: string;
  employeeId: string;
  /** Their employment has ended: say whether the link still lets them fetch their final statement and T4. */
  former?: boolean;
  /** Scroll this section into view once loaded (the row menu's "Invite to view pay"). */
  focus?: boolean;
}) {
  const data = useQuery(api.payrollSelfService.employeeAccess, { societyId, employeeId }) as EmployeeAccess | undefined;
  const sectionRef = useRef<HTMLElement | null>(null);
  const loaded = data !== undefined;
  useEffect(() => {
    if (focus && loaded) sectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [focus, loaded]);
  const invite = useMutation(api.payrollSelfService.invite);
  const renew = useMutation(api.payrollSelfService.renewLink);
  const revoke = useMutation(api.payrollSelfService.revokeLink);
  const toast = useToast();
  const confirm = useConfirm();
  const [issued, setIssued] = useState<{ url: string; emailed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const local = isLocalDataRuntime();

  if (data === undefined) return <section className="employee-pay-access" aria-busy="true" ref={sectionRef}><h3>Pay page</h3><p className="muted" role="status">Loading pay page access…</p></section>;
  const link = data.link;
  const state = link ? LINK_STATE[link.state] : null;
  const activeLink = link?.state === "active";

  const onInvite = async () => {
    if (activeLink) {
      const ok = await confirm({ title: "Send a new link?", message: <p>The current link stops working at once. {data.employeeName} will need the new one.</p>, confirmLabel: "Send a new link" });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const result = await invite({ societyId, employeeId, sendEmail: !local });
      setIssued({ url: payPageUrl(result.token), emailed: Boolean(result.emailQueued) });
      toast.success(result.emailQueued ? `Link emailed to ${result.emailTo}` : "Pay page link created");
    } catch (error) {
      toast.error("Couldn't create the link", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  const onRenew = async () => {
    if (!link) return;
    setBusy(true);
    try {
      const result = await renew({ societyId, linkId: link._id });
      toast.success("Link renewed", `It now works until ${formatDate(result.expiresAtISO)}.`);
    } catch (error) {
      toast.error("Couldn't renew the link", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  const onRevoke = async () => {
    if (!link) return;
    const ok = await confirm({ title: "Revoke this link?", message: <p>{data.employeeName} won't be able to open their pay page until you send a new link.</p>, confirmLabel: "Revoke", tone: "danger" });
    if (!ok) return;
    setBusy(true);
    try {
      await revoke({ societyId, linkId: link._id });
      setIssued(null);
      toast.success("Link revoked");
    } catch (error) {
      toast.error("Couldn't revoke the link", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  const copy = async (url: string) => {
    const copied = await navigator.clipboard.writeText(url).then(() => true, () => false);
    if (copied) toast.success("Link copied");
    else toast.error("Couldn't copy the link", "Select it and copy it yourself.");
  };
  const pending = data.requests.filter((request) => request.status === "pending");
  const decided = data.requests.filter((request) => request.status !== "pending").slice(0, 5);

  return (
    <section className="employee-pay-access" aria-labelledby={`pay-page-${employeeId}`} ref={sectionRef}>
      <div className="employee-pay-access__head">
        <h3 id={`pay-page-${employeeId}`}><KeyRound size={14} aria-hidden="true" /> Pay page</h3>
        {state && <Badge tone={state.tone}>{state.label}</Badge>}
      </div>
      <p className="muted">
        A personal link where {data.employeeName} sees their own pay statements and T4 slips, and can send a TD1, a new address or new direct deposit details for you to approve. It asks for their date of birth first.
      </p>
      {former && (
        <p className="field__hint" role="note">
          {activeLink
            ? `${data.employeeName} has left. Ending their employment doesn't close this link, so they can still get their final statement and T4 slips until it expires.`
            : `${data.employeeName} has left. ${link ? "Their link no longer works; send a new one" : "Invite them"} if they need their final statement or T4 slips.`}
        </p>
      )}
      {!data.hasBirthDate && <p className="field__hint">Add a birth date above and save before inviting. The pay page asks for it.</p>}
      {link ? (
        <dl className="employee-pay-access__facts">
          <div><dt>Created</dt><dd>{formatDate(link.createdAtISO)}</dd></div>
          <div><dt>{link.state === "expired" ? "Expired" : "Works until"}</dt><dd>{formatDate(link.expiresAtISO)}</dd></div>
          <div><dt>Last opened</dt><dd>{link.lastOpenedAtISO ? formatDateTime(link.lastOpenedAtISO) : "Not yet"}</dd></div>
          {link.emailTo && (
            <div>
              <dt>Email</dt>
              <dd>
                {link.emailStatus === "sent" && link.emailSentAtISO ? `Sent to ${link.emailTo} on ${formatDateTime(link.emailSentAtISO)}` : link.emailStatus === "queued" ? `Sending to ${link.emailTo}…` : link.emailStatus === "failed" ? `Couldn't be sent to ${link.emailTo}` : "Not emailed"}
              </dd>
            </div>
          )}
          {link.state === "locked" && <div><dt>Locked</dt><dd>After {link.failedAttempts} wrong dates of birth. Send a new link if it was them.</dd></div>}
        </dl>
      ) : (
        <p className="muted">No link yet.</p>
      )}
      <div className="employee-pay-access__actions">
        <button type="button" className="btn btn--accent btn--sm" disabled={busy || !data.hasBirthDate} onClick={() => void onInvite()}>
          <Link2 size={12} aria-hidden="true" /> {link ? "Send a new link" : "Invite to view pay"}
        </button>
        {link && (link.state === "active" || link.state === "expired") && (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void onRenew()}>
            <RotateCw size={12} aria-hidden="true" /> Renew for 90 days
          </button>
        )}
        {link && link.state !== "revoked" && (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void onRevoke()}>
            <ShieldOff size={12} aria-hidden="true" /> Revoke
          </button>
        )}
      </div>
      {issued && (
        <div className="employee-pay-access__issued" role="status">
          {issued.emailed ? (
            <p>We're emailing the link. You can also copy it below; it's shown only now.</p>
          ) : (
            <p>
              Copy this link and give it only to {data.employeeName}; it's shown only now.
              {local ? " In this workspace the link opens only in this browser on this device." : !data.hasEmail ? " There's no email address on file, so it wasn't emailed." : ""}
            </p>
          )}
          <div className="employee-pay-access__link">
            <input className="input" readOnly value={issued.url} aria-label="Pay page link" onFocus={(event) => event.target.select()} />
            <button type="button" className="btn btn--sm" onClick={() => void copy(issued.url)}><Copy size={12} aria-hidden="true" /> Copy</button>
          </div>
        </div>
      )}

      <h4>Requests</h4>
      {pending.length === 0 && decided.length === 0 && <p className="muted">Nothing sent yet. Requests from the pay page appear here for you to approve.</p>}
      {pending.length > 0 && (
        <ul className="employee-request-list" aria-label="Waiting for approval">
          {pending.map((request) => <RequestReview key={request._id} societyId={societyId} request={request} />)}
        </ul>
      )}
      {decided.length > 0 && (
        <ul className="employee-pay-access__history">
          {decided.map((request) => (
            <li key={request._id}>
              {request.kindLabel}: {request.status === "approved" ? "approved" : "declined"}{request.decidedAtISO ? ` on ${formatDate(request.decidedAtISO)}` : ""}
              {request.decisionNote ? ` · ${request.decisionNote}` : ""}
            </li>
          ))}
        </ul>
      )}

      <h4>Activity</h4>
      {data.activity.length === 0 ? (
        <p className="muted">No activity yet.</p>
      ) : (
        <ul className="employee-pay-access__history">
          {data.activity.map((event) => (
            <li key={event._id}><span className="num">{formatDateTime(event.atISO)}</span> · {event.detail}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

type RequestRecord = { _id: string; employeeId: string; employeeName: string; kindLabel: string; submittedAtISO: string; summary: string };

const REQUESTS_TABLE = staticRecordTable({
  id: "employees:pay-page-requests",
  nameSingular: "employeeRequest",
  namePlural: "employeeRequests",
  labelSingular: "Request",
  labelPlural: "Requests",
  labelIdentifierFieldName: "employeeName",
  viewName: "Waiting for approval",
  fields: [
    { name: "employeeName", label: "Employee", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
    { name: "kindLabel", label: "Request", fieldType: FIELD_TYPES.TEXT, size: 190 },
    { name: "submittedAtISO", label: "Sent", fieldType: FIELD_TYPES.DATE_TIME, size: 170 },
    { name: "summary", label: "Details", fieldType: FIELD_TYPES.TEXT, size: 320, config: { groupable: false } },
  ],
});

function requestSummary(request: EmployeeRequestView): string {
  if (request.kind === "address" && request.address) return `${request.address.line1}, ${request.address.city}`;
  if (request.kind === "bank" && request.bankMasked) return `Account ${request.bankMasked.accountMasked} at institution ${request.bankMasked.institution}`;
  if (request.kind === "td1" && request.td1) return [request.td1.federal ? "Federal" : "", request.td1.bc ? "B.C." : ""].filter(Boolean).join(" and ") + ` ${request.td1.year}`;
  return "";
}

/**
 * Employee requests waiting for approval, across the workspace (Employees
 * page). Opening one opens the employee, where it is approved or declined.
 * Shows nothing when nothing is waiting.
 */
export function EmployeeRequestsPanel({ societyId, onOpenEmployee }: { societyId: string; onOpenEmployee: (employeeId: string) => void }) {
  const data = useQuery(api.payrollSelfService.pendingRequests, { societyId }) as PendingRequests | undefined;
  if (!data || data.requests.length === 0) return null;
  const records: RequestRecord[] = data.requests.map((request) => ({ _id: request._id, employeeId: request.employeeId, employeeName: request.employeeName, kindLabel: request.kindLabel, submittedAtISO: request.submittedAtISO, summary: requestSummary(request) }));
  return (
    <section className="card employee-requests" aria-labelledby="employee-requests-title">
      <div className="card__head">
        <h2 className="card__title" id="employee-requests-title"><Inbox size={14} aria-hidden="true" /> Requests from employees</h2>
        <Badge tone="warn">{data.more ? "200+" : records.length} waiting</Badge>
      </div>
      <div className="card__body">
        <p className="muted">Sent from employees' pay pages. Nothing changes until you approve. Open one to review it.</p>
        <RecordListTable<RequestRecord>
          variant="card"
          table={REQUESTS_TABLE}
          tableId="employee-pay-page-requests"
          label="Requests from employees"
          icon={<Inbox size={14} />}
          records={records}
          rememberState={false}
          onOpen={(record) => onOpenEmployee(record.employeeId)}
          renderCell={({ record, field }) => (field.name === "submittedAtISO" ? <span className="num">{formatDateTime(record.submittedAtISO)}</span> : undefined)}
          renderPhoneCard={(record, { selecting }) => (
            <RecordTablePhoneCard
              title={record.employeeName}
              badge={<Badge tone="warn">{record.kindLabel}</Badge>}
              meta={[formatDateTime(record.submittedAtISO)]}
              detail={record.summary ? [record.summary] : []}
              onOpen={() => onOpenEmployee(record.employeeId)}
              selecting={selecting}
            />
          )}
        />
      </div>
    </section>
  );
}
