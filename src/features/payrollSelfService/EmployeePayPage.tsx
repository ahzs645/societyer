import { useEffect, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { useParams } from "react-router-dom";
import { CalendarDays, Download, FileText, Landmark, LogOut, MapPin, Receipt, ShieldCheck } from "lucide-react";
import { api } from "@/lib/convexApi";
import { HIDE_AMOUNTS_ATTRIBUTE } from "../../lib/hideAmounts";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { Money } from "../../components/Money";
import { formatDate } from "../../lib/format";
import { parseMoneyInput } from "../../lib/money";
import { payrollStatementReport, type PayrollStatement } from "../../../shared/payrollReporting";
import {
  isEmployeePayToken,
  maskedSin,
  statementFileName,
  t4CopyFileName,
  t4EmployeeCopyReport,
  type EmployeeStatementSummary,
  type T4EmployeeCopySlip,
} from "../../../shared/payrollSelfService";
import type { pagePortable } from "../../../shared/functions/payrollSelfService";

type PageResult = Awaited<ReturnType<typeof pagePortable>>;
type OpenPage = Extract<PageResult, { state: "ok" }>;
type Older = { statements: EmployeeStatementSummary[]; olderBefore: string | null };

function errorText(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  // Convex wraps handler messages; show only the sentence meant for people.
  const match = error.message.match(/Uncaught (?:ConvexError|Error): ([^\n]+)/);
  return (match?.[1] ?? error.message).replace(/^\[.*?\]\s*/, "") || fallback;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="employee-pay">
      <meta name="robots" content="noindex, nofollow" />
      <meta name="referrer" content="no-referrer" />
      <main className="employee-pay__column">{children}</main>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Shell>
      <section className="employee-pay__card employee-pay__notice">
        <h1>{title}</h1>
        <p>{children}</p>
      </section>
    </Shell>
  );
}

async function downloadReport(report: ReturnType<typeof payrollStatementReport>, organization: { name: string; address?: string }, filename: string) {
  const { downloadBrandedReportPdf } = await import("../financials/reports/reportPdf");
  await downloadBrandedReportPdf({ report, organization, includeGraphs: false }, filename);
}

/* --------------------------------------------------------- second question */

const BIRTH_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "1991-06-14" from the three fields, or "" until they make a real date. */
function birthDateFrom(birth: { day: string; month: string; year: string }) {
  const day = Number(birth.day), month = Number(birth.month), year = Number(birth.year);
  if (!/^\d{4}$/.test(birth.year) || !month || !Number.isInteger(day) || day < 1) return "";
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > last) return "";
  return `${birth.year}-${birth.month}-${String(day).padStart(2, "0")}`;
}

function VerifyForm({ token, onVerified, ended }: { token: string; onVerified: (session: string) => void; ended: boolean }) {
  const verify = useMutation(api.employeePay.verify);
  // Day, month and year as three fields: quicker on a phone than scrolling a
  // calendar back decades. They make the same YYYY-MM-DD the check expects.
  const [birth, setBirth] = useState({ day: "", month: "", year: "" });
  const birthDate = birthDateFrom(birth);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(ended ? "Your session ended. Enter your date of birth again to continue." : "");
  const [locked, setLocked] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!birthDate || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = (await verify({ token, birthDate })) as { ok: true; session: string } | { ok: false; state: "wrong"; attemptsLeft: number } | { ok: false; state: "locked" | "unavailable" };
      if (result.ok) onVerified(result.session);
      else if (result.state === "wrong") setMessage(`That date doesn't match our records. ${result.attemptsLeft} ${result.attemptsLeft === 1 ? "try" : "tries"} left before this link locks.`);
      else if (result.state === "locked") setLocked(true);
      else setMessage("This link no longer works. Ask your payroll administrator for a new one.");
    } catch (error) {
      setMessage(errorText(error, "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  };
  if (locked) return <LockedNotice />;
  return (
    <Shell>
      <form className="employee-pay__card employee-pay__verify" onSubmit={(event) => void submit(event)}>
        <ShieldCheck size={28} aria-hidden="true" className="employee-pay__verify-icon" />
        <h1>Your pay page</h1>
        <p>To keep your pay private, enter your date of birth.</p>
        <fieldset className="employee-pay__birth">
          <legend>Date of birth</legend>
          <label className="employee-pay__field employee-pay__birth-day">
            <span>Day</span>
            <input inputMode="numeric" pattern="[0-9]*" maxLength={2} autoComplete="bday-day" placeholder="DD" value={birth.day} onChange={(event) => setBirth((old) => ({ ...old, day: event.target.value.replace(/\D/g, "") }))} required />
          </label>
          <label className="employee-pay__field employee-pay__birth-month">
            <span>Month</span>
            <select autoComplete="bday-month" value={birth.month} onChange={(event) => setBirth((old) => ({ ...old, month: event.target.value }))} required>
              <option value="">Month</option>
              {BIRTH_MONTHS.map((name, index) => <option key={name} value={String(index + 1).padStart(2, "0")}>{name}</option>)}
            </select>
          </label>
          <label className="employee-pay__field employee-pay__birth-year">
            <span>Year</span>
            <input inputMode="numeric" pattern="[0-9]*" maxLength={4} autoComplete="bday-year" placeholder="YYYY" value={birth.year} onChange={(event) => setBirth((old) => ({ ...old, year: event.target.value.replace(/\D/g, "") }))} required />
          </label>
        </fieldset>
        {message && <p className="employee-pay__error" role="alert">{message}</p>}
        <button type="submit" className="btn btn--accent employee-pay__primary" disabled={!birthDate || busy}>{busy ? "Checking…" : "Open my pay page"}</button>
        <p className="employee-pay__fine">After five wrong tries this link locks, and your payroll administrator can send you a new one.</p>
      </form>
    </Shell>
  );
}

function LockedNotice() {
  return <Notice title="This link is locked">The wrong date of birth was entered too many times. Ask your payroll administrator to send you a new link.</Notice>;
}

/* ------------------------------------------------------------------ parts */

function Section({ icon, title, children, id }: { icon: ReactNode; title: string; children: ReactNode; id: string }) {
  return (
    <section className="employee-pay__card" aria-labelledby={id}>
      <h2 id={id} className="employee-pay__heading">{icon}{title}</h2>
      {children}
    </section>
  );
}

function StatementRow({ statement, onDownload, busy }: { statement: EmployeeStatementSummary; onDownload: () => void; busy: boolean }) {
  return (
    <li className="employee-pay__statement">
      <div className="employee-pay__statement-main">
        <strong>{formatDate(statement.payDate)}</strong>
        <span className="employee-pay__muted">{formatDate(statement.periodStart)} – {formatDate(statement.periodEnd)}</span>
        <span className="employee-pay__muted">Gross <Money cents={statement.grossCents} currency={statement.currency} /> · deductions <Money cents={statement.deductionsCents} currency={statement.currency} /></span>
      </div>
      <div className="employee-pay__statement-side">
        <span className="employee-pay__net"><Money cents={statement.netCents} currency={statement.currency} /></span>
        <button type="button" className="btn employee-pay__download" onClick={onDownload} disabled={busy} aria-label={`Download the pay statement for ${formatDate(statement.payDate)}`}>
          <Download size={16} aria-hidden="true" /> {busy ? "Preparing…" : "PDF"}
        </button>
      </div>
    </li>
  );
}

function OlderStatements({ token, session, before, render }: { token: string; session: string; before: string; render: (page: Older) => ReactNode }) {
  const page = useQuery(api.employeePay.olderStatements, { token, session, before }) as Older | undefined;
  if (!page) return <p className="employee-pay__muted" role="status">Loading older statements…</p>;
  return <>{render(page)}</>;
}

function Statements({ token, session, data, onSessionError }: { token: string; session: string; data: OpenPage; onSessionError: (error: unknown) => void }) {
  const open = useMutation(api.employeePay.openStatement);
  const [busy, setBusy] = useState<string | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [error, setError] = useState("");
  const download = async (ref: string) => {
    setBusy(ref);
    setError("");
    try {
      const { statement } = (await open({ token, session, ref })) as { statement: PayrollStatement };
      await downloadReport(payrollStatementReport(statement, { audience: "employee" }), { name: statement.employer.name, address: statement.employer.address }, statementFileName(statement));
    } catch (caught) {
      setError(errorText(caught, "Couldn't open that statement."));
      onSessionError(caught);
    } finally {
      setBusy(null);
    }
  };
  const renderList = (statements: EmployeeStatementSummary[]) => (
    <ul className="employee-pay__list">
      {statements.map((statement) => <StatementRow key={statement.ref} statement={statement} busy={busy === statement.ref} onDownload={() => void download(statement.ref)} />)}
    </ul>
  );
  const renderPages = (index: number, nextBefore: string | null): ReactNode => {
    if (index < cursors.length) {
      return (
        <OlderStatements
          token={token}
          session={session}
          before={cursors[index]}
          render={(page) => (
            <>
              {renderList(page.statements)}
              {renderPages(index + 1, page.olderBefore)}
            </>
          )}
        />
      );
    }
    return nextBefore ? (
      <button type="button" className="btn employee-pay__more" onClick={() => setCursors((old) => [...old, nextBefore])}>Show older statements</button>
    ) : null;
  };
  return (
    <Section icon={<Receipt size={18} aria-hidden="true" />} title="Pay statements" id="employee-pay-statements">
      {data.statements.length === 0 && !data.olderBefore ? (
        <p className="employee-pay__muted">Your statements appear here after each payday.</p>
      ) : (
        <>
          {renderList(data.statements)}
          {renderPages(0, data.olderBefore)}
        </>
      )}
      {error && <p className="employee-pay__error" role="alert">{error}</p>}
    </Section>
  );
}

function T4Slips({ token, session, data, onSessionError }: { token: string; session: string; data: OpenPage; onSessionError: (error: unknown) => void }) {
  const open = useMutation(api.employeePay.openT4);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const download = async (copyId: string) => {
    setBusy(copyId);
    setError("");
    try {
      const { slip, sinLast3 } = (await open({ token, session, copyId })) as { slip: T4EmployeeCopySlip; sinLast3: string | null };
      const multiple = data.t4Copies.filter((copy) => copy.year === slip.year).length > 1;
      await downloadReport(t4EmployeeCopyReport(slip, maskedSin(sinLast3)), { name: slip.employerName, address: slip.employerAddressLines.join(", ") }, t4CopyFileName(slip, multiple));
    } catch (caught) {
      setError(errorText(caught, "Couldn't open that T4."));
      onSessionError(caught);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Section icon={<FileText size={18} aria-hidden="true" />} title="T4 slips" id="employee-pay-t4">
      {data.t4Copies.length === 0 ? (
        <p className="employee-pay__muted">Your T4 for each year appears here once your employer prepares it, usually by the end of February.</p>
      ) : (
        <ul className="employee-pay__list">
          {data.t4Copies.map((copy) => (
            <li key={copy._id} className="employee-pay__statement">
              <div className="employee-pay__statement-main">
                <strong>T4 {copy.year}</strong>
                <span className="employee-pay__muted">Province of employment {copy.provinceOfEmployment}</span>
              </div>
              <div className="employee-pay__statement-side">
                <button type="button" className="btn employee-pay__download" disabled={busy === copy._id} onClick={() => void download(copy._id)} aria-label={`Download your ${copy.year} T4`}>
                  <Download size={16} aria-hidden="true" /> {busy === copy._id ? "Preparing…" : "PDF"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="employee-pay__fine">This copy shows only the last three digits of your social insurance number. Ask your payroll administrator if you need the copy with your full number.</p>
      {error && <p className="employee-pay__error" role="alert">{error}</p>}
    </Section>
  );
}

/* --------------------------------------------------------------- requests */

function useSubmit(onSessionError: (error: unknown) => void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ tone: "ok", text: done });
      return true;
    } catch (error) {
      setMessage({ tone: "error", text: errorText(error, "That didn't go through. Try again.") });
      onSessionError(error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const feedback = message ? <p className={message.tone === "ok" ? "employee-pay__ok" : "employee-pay__error"} role={message.tone === "ok" ? "status" : "alert"}>{message.text}</p> : null;
  return { busy, run, feedback };
}

function cents(value: string): number {
  const parsed = parseMoneyInput(value.trim() || "0");
  if (parsed === undefined || !Number.isFinite(parsed) || parsed < 0) throw new Error("Enter amounts as dollars, like 16452.00.");
  return parsed;
}

function Td1Form({ token, session, today, onSessionError }: { token: string; session: string; today: string; onSessionError: (error: unknown) => void }) {
  const submit = useMutation(api.employeePay.submitTd1);
  const year = Number(today.slice(0, 4));
  const [taxYear, setTaxYear] = useState(year);
  const [federal, setFederal] = useState({ on: true, claim: "", multiple: false, lowIncome: false, extraTax: "" });
  const [bc, setBc] = useState({ on: true, claim: "", multiple: false, lowIncome: false });
  const [resident, setResident] = useState(false);
  const [signedName, setSignedName] = useState("");
  const { busy, run, feedback } = useSubmit(onSessionError);
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await run(async () => {
      const td1 = {
        year: taxYear,
        ...(federal.on ? { federal: { totalClaimCents: cents(federal.claim), multipleEmployers: federal.multiple, totalIncomeLessThanClaims: federal.lowIncome, additionalTaxCents: cents(federal.extraTax) } } : {}),
        ...(bc.on ? { bc: { totalClaimCents: cents(bc.claim), multipleEmployers: bc.multiple, totalIncomeLessThanClaims: bc.lowIncome } } : {}),
        residentOfCanada: resident as true,
        signedName,
      };
      await submit({ token, session, td1 });
    }, "Sent. Your payroll administrator will review it; your tax deductions change only after they approve it.");
    if (ok) setSignedName("");
  };
  return (
    <form className="employee-pay__form" onSubmit={(event) => void onSubmit(event)}>
      <p className="employee-pay__muted">
        Work out your amounts on the CRA's{" "}
        <a className="text-link" href="https://www.canada.ca/en/revenue-agency/services/forms-publications/td1-personal-tax-credits-returns.html" target="_blank" rel="noreferrer">TD1 and TD1BC forms</a>, then enter the totals here.
      </p>
      <label className="employee-pay__field">
        <span>Tax year</span>
        <select value={taxYear} onChange={(event) => setTaxYear(Number(event.target.value))}>
          <option value={year}>{year}</option>
          <option value={year + 1}>{year + 1}</option>
        </select>
      </label>
      <fieldset className="employee-pay__fieldset">
        <legend><label className="employee-pay__check"><input type="checkbox" checked={federal.on} onChange={(event) => setFederal({ ...federal, on: event.target.checked })} /> Federal TD1</label></legend>
        {federal.on && (
          <>
            <label className="employee-pay__field"><span>Total claim amount</span><input inputMode="decimal" value={federal.claim} onChange={(event) => setFederal({ ...federal, claim: event.target.value })} placeholder="0.00" /></label>
            <label className="employee-pay__check"><input type="checkbox" checked={federal.multiple} onChange={(event) => setFederal({ ...federal, multiple: event.target.checked })} /> I have more than one employer or payer at the same time and claimed my amounts with another one</label>
            <label className="employee-pay__check"><input type="checkbox" checked={federal.lowIncome} onChange={(event) => setFederal({ ...federal, lowIncome: event.target.checked })} /> My total income this year will be less than my total claim amount</label>
            <label className="employee-pay__field"><span>Extra tax to deduct from each pay (optional)</span><input inputMode="decimal" value={federal.extraTax} onChange={(event) => setFederal({ ...federal, extraTax: event.target.value })} placeholder="0.00" /></label>
          </>
        )}
      </fieldset>
      <fieldset className="employee-pay__fieldset">
        <legend><label className="employee-pay__check"><input type="checkbox" checked={bc.on} onChange={(event) => setBc({ ...bc, on: event.target.checked })} /> B.C. TD1BC</label></legend>
        {bc.on && (
          <>
            <label className="employee-pay__field"><span>Total claim amount</span><input inputMode="decimal" value={bc.claim} onChange={(event) => setBc({ ...bc, claim: event.target.value })} placeholder="0.00" /></label>
            <label className="employee-pay__check"><input type="checkbox" checked={bc.multiple} onChange={(event) => setBc({ ...bc, multiple: event.target.checked })} /> I have more than one employer or payer at the same time and claimed my amounts with another one</label>
            <label className="employee-pay__check"><input type="checkbox" checked={bc.lowIncome} onChange={(event) => setBc({ ...bc, lowIncome: event.target.checked })} /> My total income this year will be less than my total claim amount</label>
          </>
        )}
      </fieldset>
      <label className="employee-pay__check"><input type="checkbox" checked={resident} onChange={(event) => setResident(event.target.checked)} /> I live in Canada</label>
      <label className="employee-pay__field">
        <span>Type your full name to sign</span>
        <input value={signedName} onChange={(event) => setSignedName(event.target.value)} autoComplete="name" />
      </label>
      <p className="employee-pay__fine">By signing, you certify that the information you give is correct and complete.</p>
      {feedback}
      <button type="submit" className="btn btn--accent employee-pay__primary" disabled={busy || !resident || !signedName.trim() || (!federal.on && !bc.on)}>{busy ? "Sending…" : "Send my TD1"}</button>
    </form>
  );
}

function AddressForm({ token, session, current, onSessionError }: { token: string; session: string; current: OpenPage["address"]; onSessionError: (error: unknown) => void }) {
  const submit = useMutation(api.employeePay.submitAddress);
  const [address, setAddress] = useState({ line1: "", line2: "", city: "", province: "BC", postalCode: "", country: "CA" });
  const { busy, run, feedback } = useSubmit(onSessionError);
  const field = (key: keyof typeof address, label: string, extra: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="employee-pay__field">
      <span>{label}</span>
      <input value={address[key]} onChange={(event) => setAddress({ ...address, [key]: event.target.value })} {...extra} />
    </label>
  );
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await run(() => submit({ token, session, address: { ...address, ...(address.line2.trim() ? {} : { line2: undefined }) } }), "Sent. Your address changes once your payroll administrator approves it.");
    if (ok) setAddress({ line1: "", line2: "", city: "", province: "BC", postalCode: "", country: "CA" });
  };
  const currentText = [current.line1, current.line2, [current.city, current.province, current.postalCode].filter(Boolean).join(" "), current.country].filter(Boolean).join(", ");
  return (
    <form className="employee-pay__form" onSubmit={(event) => void onSubmit(event)}>
      <p className="employee-pay__muted">On file: {currentText || "no address yet"}.</p>
      {field("line1", "Street address", { autoComplete: "address-line1", required: true })}
      {field("line2", "Unit (optional)", { autoComplete: "address-line2" })}
      {field("city", "City", { autoComplete: "address-level2", required: true })}
      {field("province", "Province", { autoComplete: "address-level1", required: true })}
      {field("postalCode", "Postal code", { autoComplete: "postal-code", required: true })}
      {feedback}
      <button type="submit" className="btn btn--accent employee-pay__primary" disabled={busy}>{busy ? "Sending…" : "Send new address"}</button>
    </form>
  );
}

function BankForm({ token, session, onFile, onSessionError }: { token: string; session: string; onFile: OpenPage["bankOnFile"]; onSessionError: (error: unknown) => void }) {
  const submit = useMutation(api.employeePayBanking.submit);
  const [bank, setBank] = useState({ institution: "", transit: "", account: "" });
  const [own, setOwn] = useState(false);
  const { busy, run, feedback } = useSubmit(onSessionError);
  const local = isLocalDataRuntime();
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await run(() => submit({ token, session, ...bank, ownAccountConfirmed: own }), "Sent for review. Your pay goes to the new account only after your payroll administrator approves it.");
    // Never keep the numbers on screen after sending.
    if (ok) {
      setBank({ institution: "", transit: "", account: "" });
      setOwn(false);
    }
  };
  const field = (key: keyof typeof bank, label: string, hint: string, maxLength: number) => (
    <label className="employee-pay__field">
      <span>{label}</span>
      <input inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={maxLength} value={bank[key]} onChange={(event) => setBank({ ...bank, [key]: event.target.value.replace(/[^\d]/g, "") })} />
      <small className="employee-pay__muted">{hint}</small>
    </label>
  );
  return (
    <form className="employee-pay__form" onSubmit={(event) => void onSubmit(event)}>
      <p className="employee-pay__muted">
        {onFile ? <>On file: institution {onFile.institution}, transit {onFile.transitMasked}, account {onFile.accountMasked}.</> : "No direct deposit account on file."}
      </p>
      {local ? (
        <p className="employee-pay__muted">Bank details can’t be sent from this page yet. Give your new account details to your payroll administrator directly.</p>
      ) : (
        <>
          {field("institution", "Institution number", "Three digits, from a void cheque or your bank's app.", 3)}
          {field("transit", "Transit (branch) number", "Five digits.", 5)}
          {field("account", "Account number", "Up to 12 digits, no spaces.", 12)}
          <label className="employee-pay__check"><input type="checkbox" checked={own} onChange={(event) => setOwn(event.target.checked)} /> This account is in my name</label>
          {feedback}
          <button type="submit" className="btn btn--accent employee-pay__primary" disabled={busy || !own}>{busy ? "Sending…" : "Send new bank details"}</button>
        </>
      )}
    </form>
  );
}

function Change({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <details className="employee-pay__change">
      <summary>{icon}<span>{title}</span></summary>
      {children}
    </details>
  );
}

const REQUEST_STATUS: Record<string, string> = { pending: "Waiting for approval", approved: "Approved", declined: "Declined" };

/* ------------------------------------------------------------------ page */

function OpenPayPage({ token, session, data, onSignOut, onSessionError }: { token: string; session: string; data: OpenPage; onSignOut: () => void; onSessionError: (error: unknown) => void }) {
  return (
    <Shell>
      <header className="employee-pay__header">
        <div>
          <p className="employee-pay__muted">{data.organizationName}</p>
          <h1>{data.firstName ? `Hi ${data.firstName}` : "Your pay"}</h1>
        </div>
        <button type="button" className="btn employee-pay__signout" onClick={onSignOut}><LogOut size={16} aria-hidden="true" /> Close</button>
      </header>

      <section className="employee-pay__summary" aria-label="Summary">
        {/* Next pay date and vacation share the first row; alone, the pay date takes it. */}
        <div className={data.vacation ? "employee-pay__tile" : "employee-pay__tile employee-pay__tile--wide"}>
          <span className="employee-pay__tile-label"><CalendarDays size={14} aria-hidden="true" /> Next pay date</span>
          <strong>{data.nextPayDate ? formatDate(data.nextPayDate) : "Not scheduled yet"}</strong>
        </div>
        {data.vacation && (
          <div className="employee-pay__tile">
            <span className="employee-pay__tile-label">Vacation left</span>
            <strong>{data.vacation.remainingHours} hours</strong>
            <span className="employee-pay__muted">{data.vacation.phase === "before_entitlement" ? `Earned on ${formatDate(data.vacation.earnedOn)}` : `Take by ${formatDate(data.vacation.takeBy)}`}</span>
          </div>
        )}
        {data.yearToDate && (
          <div className="employee-pay__tile employee-pay__tile--wide">
            <span className="employee-pay__tile-label">{data.yearToDate.year} so far</span>
            <dl className="employee-pay__ytd">
              <div><dt>Gross</dt><dd><Money cents={data.yearToDate.grossCents} /></dd></div>
              <div><dt>Deductions</dt><dd><Money cents={data.yearToDate.deductionsCents} /></dd></div>
              <div><dt>Net</dt><dd><Money cents={data.yearToDate.netCents} /></dd></div>
            </dl>
            <span className="employee-pay__muted">As of {formatDate(data.yearToDate.asOfPayDate)}</span>
          </div>
        )}
      </section>

      <Statements token={token} session={session} data={data} onSessionError={onSessionError} />
      <T4Slips token={token} session={session} data={data} onSessionError={onSessionError} />

      <Section icon={<FileText size={18} aria-hidden="true" />} title="Send a change" id="employee-pay-changes">
        <p className="employee-pay__muted">Changes go to your payroll administrator. Nothing changes until they approve.</p>
        <Change title="New TD1 (tax credits)" icon={<FileText size={16} aria-hidden="true" />}><Td1Form token={token} session={session} today={data.today} onSessionError={onSessionError} /></Change>
        <Change title="Change of address" icon={<MapPin size={16} aria-hidden="true" />}><AddressForm token={token} session={session} current={data.address} onSessionError={onSessionError} /></Change>
        <Change title="Direct deposit account" icon={<Landmark size={16} aria-hidden="true" />}><BankForm token={token} session={session} onFile={data.bankOnFile} onSessionError={onSessionError} /></Change>
        {data.requests.length > 0 && (
          <>
            <h3 className="employee-pay__subheading">Your requests</h3>
            <ul className="employee-pay__requests">
              {data.requests.map((request) => (
                <li key={request._id}>
                  <span>{request.kindLabel}</span>
                  <span className="employee-pay__muted">{formatDate(request.submittedAtISO)} · {REQUEST_STATUS[request.status] ?? request.status}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Section>

      <p className="employee-pay__fine employee-pay__footer">
        This page is private to you. Your link works until {formatDate(data.linkExpiresAtISO)}; for your safety the page closes after 30 minutes.
      </p>
    </Shell>
  );
}

/**
 * The employee's personal pay page at /my-pay/:token: no account, a phone-
 * first single column. The token alone shows nothing; the date of birth opens
 * a 30-minute session kept only in this tab's memory.
 */
export function EmployeePayPage() {
  const { token = "" } = useParams();
  const valid = isEmployeePayToken(token);
  const [session, setSession] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const endSession = useMutation(api.employeePay.endSession);
  // "Hide amounts" is the administrator's screen-sharing switch; an employee
  // looking at their own pay always sees it, even in a browser where it's on.
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.getAttribute(HIDE_AMOUNTS_ATTRIBUTE);
    root.removeAttribute(HIDE_AMOUNTS_ATTRIBUTE);
    return () => {
      if (previous !== null) root.setAttribute(HIDE_AMOUNTS_ATTRIBUTE, previous);
    };
  }, []);
  const data = useQuery(api.employeePay.page, valid ? { token, ...(session ? { session } : {}) } : "skip") as PageResult | undefined;

  useEffect(() => {
    // The link is in the address: no request from this page names it to another site.
    // (The <meta> in Shell sits in the body, where not every browser reads it.)
    const meta = document.createElement("meta");
    meta.name = "referrer";
    meta.content = "no-referrer";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  useEffect(() => {
    // A session that ended (time, revoked link) falls back to the question.
    if (session && data && data.state !== "ok") {
      setSession(null);
      setEnded(data.state === "verify");
    }
  }, [session, data]);
  const expiresAtISO = data?.state === "ok" ? data.sessionExpiresAtISO : null;
  useEffect(() => {
    // The server stops answering after 30 minutes; close the page here too.
    if (!session || !expiresAtISO) return;
    const timer = window.setTimeout(() => { setSession(null); setEnded(true); }, Math.max(0, Date.parse(expiresAtISO) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [session, expiresAtISO]);

  if (!valid) return <Notice title="This link isn't valid">Check that you opened the whole link from your email, or ask your payroll administrator for a new one.</Notice>;
  if (data === undefined) return <Shell><p className="employee-pay__muted employee-pay__loading" role="status">Loading…</p></Shell>;
  if (data.state === "unavailable") return <Notice title="This link no longer works">It may have expired or been replaced. Ask your payroll administrator to send you a new one.</Notice>;
  if (data.state === "locked") return <LockedNotice />;
  if (data.state !== "ok" || !session) {
    return <VerifyForm token={token} ended={ended} onVerified={(next) => { setEnded(false); setSession(next); }} />;
  }
  const onSignOut = () => {
    void endSession({ token, session }).catch(() => undefined);
    setSession(null);
  };
  const onSessionError = (error: unknown) => {
    if (error instanceof Error && /session ended|no longer works/i.test(error.message)) setSession(null);
  };
  return <OpenPayPage token={token} session={session} data={data} onSignOut={onSignOut} onSessionError={onSessionError} />;
}

export default EmployeePayPage;
