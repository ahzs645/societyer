import { pickableAccounts } from "../../../../shared/accountPicker";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { FileText, FileUp, Search, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Modal } from "../../../components/Modal";
import { Banner, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { DatePicker } from "../../../components/DatePicker";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { formatDate, pluralize } from "../../../lib/format";
import { formatMoney, parseMoneyInput } from "../../../lib/money";
import { useIsMobile } from "../../../lib/useIsMobile";
import type { ReconAccount } from "./types";
import { looksLikeOfx, parseOfx } from "../../../../shared/financeImport/ofx";
import { statementFileFigures, statementRangeLabel, statementWindowCheck } from "../../../../shared/reconciliationPeriods";
import {
  checkStatementArithmetic,
  MAX_STORED_STATEMENT_LINES,
  readStatementPdf,
  type ReadValue,
  type StatementFieldKey,
  type StatementKind,
  type StatementPageInput,
  type StatementReadInput,
  type StatementReading,
} from "../../../../shared/statementPdf";
import { isPdfFile, statementPdfPages } from "./statementPdfText";
import { StatementPdfViewer, type StatementPdfLocator } from "./StatementPdfViewer";
import { isStatementDocument, useStatementPdfSource, type StatementDocumentOption } from "./useStatementPdfSource";

function lastDayOfMonth(dateOnly: string): string {
  const [y, m] = dateOnly.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}

const centsText = (cents: number | undefined) => (cents === undefined ? "" : (cents / 100).toFixed(2));

/** A statement PDF chosen for this reconciliation: read in this browser, saved only when the reconciliation starts. */
type PdfSource = { name: string; blob: Blob; file?: File; documentId?: string; pages: StatementPageInput[] };

const accountKind = (account: Pick<ReconAccount, "accountType"> | undefined): StatementKind =>
  String(account?.accountType ?? "").toLowerCase() === "credit" ? "card" : "bank";

/**
 * Start a statement reconciliation: statement end date, ending balance and an
 * optional statement document. A bank's statement file (OFX, QFX or QBO, the
 * files the statement import reads) or the statement PDF itself fills in the
 * dates and balances and warns when they don't follow on from the previous
 * statement. A PDF is read in this browser and shown beside the fields, each
 * value with the text it was read from; it is saved to Documents (filed as a
 * financial statement) and linked to the reconciliation only when it starts.
 */
export function StartReconciliationModal({
  open,
  accounts,
  initialAccountId,
  initialEndDate,
  suggestedEndingCents,
  societyId,
  onClose,
  onStarted,
}: {
  open: boolean;
  accounts: ReconAccount[];
  initialAccountId?: string;
  /** Statement end date to start from, e.g. the end of the month chosen on the month strip. */
  initialEndDate?: string;
  /** The bank feed's balance on that date, offered as a starting point for the ending balance. */
  suggestedEndingCents?: number;
  societyId: string;
  onClose: () => void;
  onStarted: (periodId: string, accountId: string) => void;
}) {
  const startPeriod = useMutation(api.reconciliation.startPeriod);
  const documents = useQuery(api.documents.list, open ? { societyId: societyId as Id<"societies"> } : "skip") as StatementDocumentOption[] | undefined;
  const toast = useToast();
  const isMobile = useIsMobile();
  const source = useStatementPdfSource(societyId);
  const [accountId, setAccountId] = useState(initialAccountId ?? "");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [opening, setOpening] = useState("");
  const [ending, setEnding] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [fileNote, setFileNote] = useState<{ tone: "info" | "warn" | "danger"; text: string } | null>(null);
  // The statement PDF: its pages, the statement's own start and opening balance (when the reconciliation carries on from an earlier one).
  const [pdf, setPdf] = useState<PdfSource | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const [statementStart, setStatementStart] = useState("");
  const [statementOpening, setStatementOpening] = useState("");
  const [locator, setLocator] = useState<StatementPdfLocator | null>(null);
  const [viewerOpen, setViewerOpen] = useState(true);
  const [pickDocument, setPickDocument] = useState(false);
  const [accountMatchNote, setAccountMatchNote] = useState("");
  // The PDF uploaded on a first try that then failed to start: a retry links it rather than uploading again.
  const uploaded = useRef<{ blob: Blob; documentId: string } | null>(null);

  // Archived accounts are not offered for a new statement, unless the page opened this one for that account.
  const pickable = useMemo(() => pickableAccounts(accounts, initialAccountId), [accounts, initialAccountId]);
  const account = pickable.find((row) => row._id === accountId);
  const openPeriod = Boolean(account?.openPeriodId);
  const kind = accountKind(account);
  const reading = useMemo<StatementReading | null>(() => (pdf ? readStatementPdf(pdf.pages, { accountKind: kind }) : null), [pdf, kind]);
  const statementDocuments = useMemo(() => (documents ?? []).filter(isStatementDocument), [documents]);

  useEffect(() => {
    if (!open) return;
    setAccountId(initialAccountId ?? pickable.find((row) => !row.openPeriodId)?._id ?? pickable[0]?._id ?? "");
  }, [open, initialAccountId, pickable]);

  useEffect(() => {
    if (!account) return;
    // An opening balance from the Accounts page seeds the first statement.
    const start = account.nextStartDate ?? account.suggestedStartDate ?? "";
    setStartDate(start);
    setEndDate(initialEndDate && (!start || initialEndDate >= start) ? initialEndDate : start ? lastDayOfMonth(start) : "");
    setOpening(account.needsOpeningBalance && account.suggestedOpeningBalanceCents !== undefined ? (account.suggestedOpeningBalanceCents / 100).toFixed(2) : "");
    setEnding(initialEndDate && suggestedEndingCents !== undefined ? (suggestedEndingCents / 100).toFixed(2) : "");
    setErrors({});
    setFileNote(null);
  }, [account?._id, account?.nextStartDate]); // eslint-disable-line react-hooks/exhaustive-deps

  // The PDF's figures fill the fields (again after the account changes, since that resets them).
  useEffect(() => {
    if (!reading || !account) return;
    const { periodStart, periodEnd, openingBalanceCents, closingBalanceCents } = reading.fields;
    if (periodEnd) setEndDate(periodEnd.value);
    if (closingBalanceCents) setEnding(centsText(closingBalanceCents.value));
    if (account.needsOpeningBalance) {
      if (periodStart) setStartDate(periodStart.value);
      if (openingBalanceCents) setOpening(centsText(openingBalanceCents.value));
    }
    setStatementStart(periodStart?.value ?? "");
    setStatementOpening(centsText(openingBalanceCents?.value));
  }, [reading, account?._id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Read the statement file in the browser; nothing is uploaded. */
  const readStatementFile = async (file: File | undefined) => {
    if (!file) return;
    if (isPdfFile(file.name, file.type)) {
      await readPdf({ file });
      return;
    }
    try {
      const text = await file.text();
      if (!looksLikeOfx(text)) {
        setFileNote({ tone: "danger", text: "This file isn't a bank statement file Societyer can read. Use the statement PDF or an OFX, QFX or QBO download from your bank, or type the figures from the statement." });
        return;
      }
      const figures = statementFileFigures(parseOfx(text).statements);
      if (!figures || (!figures.endDate && figures.endingBalanceCents === undefined)) {
        setFileNote({ tone: "warn", text: "The file has no ending balance or statement date. Type them from the statement." });
        return;
      }
      if (figures.endDate) setEndDate(figures.endDate);
      if (figures.endingBalanceCents !== undefined) setEnding((figures.endingBalanceCents / 100).toFixed(2));
      if (account?.needsOpeningBalance && figures.startDate) setStartDate(figures.startDate);
      const check = account && !account.needsOpeningBalance ? statementWindowCheck(account.nextStartDate, figures.startDate) : null;
      setFileNote(
        check
          ? { tone: "warn", text: check.message }
          : { tone: "info", text: `Filled in from ${file.name}${figures.endDate ? `: ending ${formatDate(figures.endDate)}` : ""}${figures.endingBalanceCents !== undefined ? `, balance ${formatMoney(figures.endingBalanceCents)}` : ""}. Check them against the statement.` },
      );
    } catch (error) {
      setFileNote({ tone: "danger", text: error instanceof Error ? error.message : "The file couldn't be read." });
    }
  };

  /** Read a statement PDF (a new file, or one already in Documents) in this browser. */
  const readPdf = async (input: { file: File } | { documentId: string }) => {
    setPdfBusy(true);
    setPdfError("");
    setFileNote(null);
    setAccountMatchNote("");
    try {
      const loaded = "file" in input
        ? { bytes: await input.file.arrayBuffer(), name: input.file.name, mimeType: input.file.type }
        : { ...(await source.readStored(input.documentId)), mimeType: "application/pdf" };
      if (!isPdfFile(loaded.name, loaded.mimeType, new Uint8Array(loaded.bytes.slice(0, 5)))) throw new Error("This file isn't a PDF.");
      const { pages } = await statementPdfPages(loaded.bytes);
      const next: PdfSource = {
        name: loaded.name,
        blob: "file" in input ? input.file : new Blob([loaded.bytes], { type: "application/pdf" }),
        ...("file" in input ? { file: input.file } : { documentId: input.documentId }),
        pages,
      };
      // The account the statement is for, from its last digits, when the page didn't open one.
      const digits = readStatementPdf(pages, { accountKind: kind }).fields.accountDigits?.value;
      const matches = digits ? pickable.filter((row) => row.lastFour === digits) : [];
      if (!initialAccountId && matches.length === 1 && matches[0]._id !== accountId) {
        setAccountId(matches[0]._id);
        setAccountMatchNote(`Chose ${matches[0].name}: its number ends ${digits}, as the statement's does.`);
      }
      setPdf(next);
      setPickDocument(false);
      setLocator(null);
      setViewerOpen(!isMobile);
      if (!("file" in input)) setDocumentId(input.documentId);
    } catch (error) {
      setPdfError(`The statement couldn't be read${error instanceof Error && error.message ? `: ${error.message.replace(/\.$/, "")}` : ""}. Choose another PDF, or type the figures from the statement.`);
    } finally {
      setPdfBusy(false);
    }
  };

  const clearPdf = () => {
    setPdf(null);
    setPdfError("");
    setLocator(null);
    setAccountMatchNote("");
    setStatementStart("");
    setStatementOpening("");
    setDocumentId("");
  };

  const locate = (key: StatementFieldKey | string, value: ReadValue<unknown> | undefined, quote?: string) => {
    if (!value) return;
    setLocator({ page: value.page, quote: quote ?? value.text.split(" / ")[0], key: `${key}:${Date.now()}` });
    if (isMobile) setViewerOpen(true);
  };

  // What the statement says against the figures as now typed.
  const firstStatement = Boolean(account?.needsOpeningBalance);
  const pdfStart = firstStatement ? startDate : statementStart;
  const openingCents = parseMoneyInput(firstStatement ? opening : statementOpening);
  const endingCents = parseMoneyInput(ending);
  const check = reading
    ? checkStatementArithmetic({
        openingBalanceCents: openingCents,
        closingBalanceCents: endingCents,
        depositsTotalCents: reading.fields.depositsTotalCents?.value,
        withdrawalsTotalCents: reading.fields.withdrawalsTotalCents?.value,
        lines: reading.lines,
      }, reading.kind)
    : null;
  const windowCheck = reading && account && !firstStatement && pdfStart ? statementWindowCheck(account.nextStartDate, pdfStart) : null;
  const carriedDiffers = reading && account && !firstStatement && openingCents !== undefined && account.nextBeginningBalanceCents !== undefined && openingCents !== account.nextBeginningBalanceCents;
  const digits = reading?.fields.accountDigits?.value;
  const digitsMatch = digits ? pickable.filter((row) => row.lastFour === digits) : [];
  const wrongAccount = Boolean(digits && account?.lastFour && account.lastFour !== digits);
  const kindMismatch = Boolean(reading?.detectedKind && account && reading.detectedKind !== kind);

  const submit = async () => {
    const next: Record<string, string> = {};
    if (!accountId) next.account = "Choose an account.";
    if (openPeriod) next.account = "Finish or discard the open reconciliation for this account first.";
    if (account?.needsOpeningBalance && !startDate) next.startDate = "Enter the statement start date.";
    if (!endDate) next.endDate = "Enter the statement end date.";
    else if (startDate && endDate < startDate) next.endDate = "The end date must be on or after the start date.";
    if (endingCents === undefined) next.ending = "Enter the ending balance from the statement.";
    const openingBalanceCents = account?.needsOpeningBalance ? parseMoneyInput(opening || "0") : undefined;
    if (account?.needsOpeningBalance && openingBalanceCents === undefined) next.opening = "Enter the opening balance.";
    if (pdf && !firstStatement && statementOpening.trim() && parseMoneyInput(statementOpening) === undefined) next.statementOpening = "Enter the opening balance as an amount, or leave it empty.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      let statementDocumentId = documentId || undefined;
      let statementRead: StatementReadInput | undefined;
      if (pdf && reading && account) {
        // The PDF goes into Documents as the statement only now, with the confirmed figures.
        if (pdf.documentId) statementDocumentId = pdf.documentId;
        else if (uploaded.current?.blob === pdf.blob) statementDocumentId = uploaded.current.documentId;
        else if (pdf.file) {
          statementDocumentId = await source.upload(pdf.file, `${account.name} statement, ${statementRangeLabel(pdfStart || startDate, endDate)}`, kind);
          uploaded.current = { blob: pdf.blob, documentId: statementDocumentId };
        }
        const { fields } = reading;
        statementRead = {
          fileName: pdf.name,
          kind: reading.kind,
          ...(fields.institution ? { institution: fields.institution.value } : {}),
          ...(fields.accountDigits ? { accountDigits: fields.accountDigits.value } : {}),
          ...(pdfStart ? { periodStart: pdfStart } : {}),
          periodEnd: endDate,
          ...(openingCents !== undefined ? { openingBalanceCents: openingCents } : {}),
          closingBalanceCents: endingCents,
          ...(fields.depositsTotalCents ? { depositsTotalCents: fields.depositsTotalCents.value } : {}),
          ...(fields.withdrawalsTotalCents ? { withdrawalsTotalCents: fields.withdrawalsTotalCents.value } : {}),
          // The server checks the lines again and keeps them only when they add up (it counts them either way).
          lines: reading.lines.slice(0, MAX_STORED_STATEMENT_LINES).map(({ date, description, amountCents, balanceCents }) => ({ date, description, amountCents, ...(balanceCents !== undefined ? { balanceCents } : {}) })),
        };
      }
      const id = await startPeriod({
        societyId: societyId as Id<"societies">,
        accountId: accountId as Id<"financialAccounts">,
        startDate: account?.needsOpeningBalance ? startDate : undefined,
        endDate,
        endingBalanceCents: endingCents!,
        openingBalanceCents,
        statementDocumentId: statementDocumentId as Id<"documents"> | undefined,
        ...(statementRead ? { statementRead } : {}),
      });
      toast.success("Reconciliation started", `${account?.name}: ${formatDate(startDate)} to ${formatDate(endDate)}${pdf ? ". The statement PDF is saved with it." : ""}`);
      onStarted(String(id), accountId);
    } catch (error) {
      toast.error("Could not start the reconciliation", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const sourceNote = (key: StatementFieldKey, value: ReadValue<unknown> | undefined, edited: boolean, quote?: string) => (
    <ReadSource
      value={value}
      unread={reading?.unread[key]}
      edited={edited}
      onShow={() => locate(key, value, quote)}
    />
  );

  const readSection = reading && pdf && (
    <section className="recon-pdf__read" aria-label="What the statement says">
      {reading.scanned && (
        <Banner tone="warn" title="This PDF is a scan">
          It has no text layer, so nothing could be read from it here. Type the figures from the statement; the PDF is still saved with the reconciliation.
        </Banner>
      )}
      {accountMatchNote && <Banner tone="info">{accountMatchNote}</Banner>}
      {wrongAccount && account && (
        <Banner tone="warn" title="This may be a different account's statement">
          The statement's account ends {digits}, but {account.name} ends {account.lastFour}.
          {digitsMatch[0] && digitsMatch[0]._id !== account._id && (
            <>
              {" "}
              <button type="button" className="btn btn--sm" onClick={() => setAccountId(digitsMatch[0]._id)}>Use {digitsMatch[0].name}</button>
            </>
          )}
        </Banner>
      )}
      {!wrongAccount && digits && account && !account.lastFour && digitsMatch[0] && digitsMatch[0]._id !== account._id && (
        <Banner tone="info">
          The statement's account ends {digits}, which matches {digitsMatch[0].name}.{" "}
          <button type="button" className="btn btn--sm" onClick={() => setAccountId(digitsMatch[0]._id)}>Use {digitsMatch[0].name}</button>
        </Banner>
      )}
      {kindMismatch && account && (
        <Banner tone="warn">
          {reading.detectedKind === "card" ? `This looks like a credit card statement, but ${account.name} is a bank account.` : `This looks like a bank account statement, but ${account.name} is a credit card.`} Check that you chose the right account.
        </Banner>
      )}
      <dl className="recon-pdf__facts">
        <ReadFact label="Issued by" value={reading.fields.institution?.value} unread={reading.unread.institution} onShow={() => locate("institution", reading.fields.institution)} />
        <ReadFact
          label={reading.kind === "card" ? "Card" : "Account"}
          value={digits ? `•••• ${digits}` : undefined}
          unread={reading.unread.accountDigits}
          onShow={() => locate("accountDigits", reading.fields.accountDigits, digits)}
        />
        <ReadFact
          label="Period"
          value={reading.fields.periodEnd ? (reading.fields.periodStart ? statementRangeLabel(reading.fields.periodStart.value, reading.fields.periodEnd.value) : `Ends ${formatDate(reading.fields.periodEnd.value)}`) : undefined}
          unread={reading.unread.periodEnd}
          onShow={() => locate("periodEnd", reading.fields.periodEnd)}
        />
        {reading.fields.depositsTotalCents && (
          <ReadFact label={reading.kind === "card" ? "Payments and credits" : "Deposits"} value={<Money cents={reading.fields.depositsTotalCents.value} currency={account?.currency} />} onShow={() => locate("depositsTotalCents", reading.fields.depositsTotalCents)} />
        )}
        {reading.fields.withdrawalsTotalCents && (
          <ReadFact label={reading.kind === "card" ? "Purchases and charges" : "Withdrawals"} value={<Money cents={reading.fields.withdrawalsTotalCents.value} currency={account?.currency} />} onShow={() => locate("withdrawalsTotalCents", reading.fields.withdrawalsTotalCents)} />
        )}
        <ReadFact label="Lines" value={reading.lines.length ? pluralize(reading.lines.length, "transaction") : undefined} unread="No transaction lines could be read." />
      </dl>
      {windowCheck && <Banner tone="warn">{windowCheck.message}</Banner>}
      {carriedDiffers && account && (
        <Banner tone="warn">
          The statement's opening balance (<Money cents={openingCents!} currency={account.currency} />) isn't the previous statement's ending balance (
          <Money cents={account.nextBeginningBalanceCents!} currency={account.currency} />). The reconciliation starts from the previous statement's figure; check both statements.
        </Banner>
      )}
      {check && check.status !== "no_lines" && (
        <Banner tone={check.status === "balanced" ? "success" : "warn"} title={check.status === "balanced" ? "The statement's lines add up" : check.status === "off" ? "The statement's lines don't add up" : "The lines can't be checked"}>
          {check.message}
          {check.status === "balanced" && " Once started, they are compared with the bank lines in this account. Nothing is ticked off for you."}
        </Banner>
      )}
      {reading.notes.filter((note) => !/looks like a (credit card|bank account)/.test(note)).map((note, index) => <p key={index} className="muted recon-pdf__note">{note}</p>)}
    </section>
  );

  const pdfPicker = (
    <div className="recon-start__source">
      <div className="recon-start__source-head">
        <span className="recon-start__source-label">Fill in from the statement PDF</span>
        <span className="muted recon-start__source-hint">Read in this browser. It's saved to Documents as the statement when you start.</span>
      </div>
      {pdf ? (
        <div className="recon-start__file">
          <FileText size={14} aria-hidden="true" />
          <span className="recon-start__file-name">{pdf.name}</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={clearPdf} aria-label="Remove the statement PDF">
            <X size={12} aria-hidden="true" /> Remove
          </button>
        </div>
      ) : (
        <div className="recon-start__file-actions">
          <label className="btn recon-start__file-button">
            <FileUp size={14} aria-hidden="true" />
            <span>{pdfBusy ? "Reading…" : "Choose PDF"}</span>
            <DocumentFileInput
              className="finance-import__file-input"
              type="file"
              accept=".pdf,application/pdf"
              disabled={pdfBusy}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void readPdf({ file });
              }}
            />
          </label>
          <button type="button" className="btn" disabled={pdfBusy} aria-expanded={pickDocument} onClick={() => setPickDocument((value) => !value)}>
            <Search size={14} aria-hidden="true" /> From Documents
          </button>
        </div>
      )}
      {!pdf && (
        <div
          className="recon-start__drop"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files?.[0];
            if (file) void readStatementFile(file);
          }}
        >
          Or drop the PDF (or an OFX, QFX or QBO file) here
        </div>
      )}
      {pickDocument && !pdf && (
        <Field label="Statement in Documents" hint={documents && !statementDocuments.length ? "No bank or card statements in Documents yet." : "Bank and card statements filed in Documents."}>
          <Select
            value=""
            onChange={(value) => value && void readPdf({ documentId: value })}
            placeholder={documents ? "Choose a statement" : "Loading documents…"}
            searchable
            options={statementDocuments.map((doc) => ({ value: doc._id, label: doc.title ?? doc.fileName ?? "Statement", hint: doc.createdAtISO ? formatDate(doc.createdAtISO.slice(0, 10)) : undefined }))}
          />
        </Field>
      )}
      {pdfBusy && <p className="muted" role="status">Reading the statement…</p>}
      {pdfError && <Banner tone="danger">{pdfError}</Banner>}
    </div>
  );

  const form = (
    <>
      <p className="muted recon-start__intro">Use the figures printed on the bank statement. You'll match its transactions next.</p>
      <Field label="Account" required error={errors.account}>
        <Select
          value={accountId}
          onChange={setAccountId}
          placeholder="Choose account"
          options={pickable.map((row) => ({ value: row._id, label: row.code ? `${row.code} · ${row.name}` : row.name, hint: row.openPeriodId ? "Has an open reconciliation" : row.lastFour ? `Ends ${row.lastFour}` : undefined }))}
        />
      </Field>
      {pdfPicker}
      {readSection}
      {account && (
        account.needsOpeningBalance ? (
          <div className="recon-start__row">
            <Field label="Statement start date" required error={errors.startDate}>
              <DatePicker value={startDate} onChange={setStartDate} clearable={false} />
              {reading && sourceNote("periodStart", reading.fields.periodStart, Boolean(reading.fields.periodStart && reading.fields.periodStart.value !== startDate))}
            </Field>
            <Field label="Opening balance" hint={reading ? undefined : "The balance at the start of this first statement."} error={errors.opening}>
              <input className="input" inputMode="decimal" placeholder="$0.00" value={opening} onChange={(event) => setOpening(event.target.value)} />
              {reading && sourceNote("openingBalanceCents", reading.fields.openingBalanceCents, Boolean(reading.fields.openingBalanceCents && parseMoneyInput(opening) !== reading.fields.openingBalanceCents.value))}
            </Field>
          </div>
        ) : (
          <>
            <p className="recon-start__carry">
              Starts {formatDate(startDate)}, the day after the previous statement, with a beginning balance of{" "}
              <strong>{formatMoney(account.nextBeginningBalanceCents ?? 0)}</strong>.
            </p>
            {reading && (
              <div className="recon-start__row">
                <Field label="Statement starts (on the PDF)">
                  <DatePicker value={statementStart} onChange={setStatementStart} />
                  {sourceNote("periodStart", reading.fields.periodStart, Boolean(reading.fields.periodStart && reading.fields.periodStart.value !== statementStart))}
                </Field>
                <Field label="Opening balance (on the PDF)" error={errors.statementOpening}>
                  <input className="input" inputMode="decimal" placeholder="$0.00" value={statementOpening} onChange={(event) => setStatementOpening(event.target.value)} />
                  {sourceNote("openingBalanceCents", reading.fields.openingBalanceCents, Boolean(reading.fields.openingBalanceCents && parseMoneyInput(statementOpening) !== reading.fields.openingBalanceCents.value))}
                </Field>
              </div>
            )}
          </>
        )
      )}
      {!pdf && (
        <Field label="Or fill in from a statement file" hint="Optional. An OFX, QFX or QBO download from your bank fills in the end date and ending balance.">
          <input
            className="input"
            type="file"
            accept=".ofx,.qfx,.qbo,application/x-ofx"
            onChange={(event) => void readStatementFile(event.target.files?.[0])}
          />
        </Field>
      )}
      {fileNote && <Banner tone={fileNote.tone}>{fileNote.text}</Banner>}
      <div className="recon-start__row">
        <Field label="Statement end date" required error={errors.endDate}>
          <DatePicker value={endDate} onChange={setEndDate} min={startDate || undefined} clearable={false} />
          {reading && sourceNote("periodEnd", reading.fields.periodEnd, Boolean(reading.fields.periodEnd && reading.fields.periodEnd.value !== endDate))}
        </Field>
        <Field
          label="Statement ending balance"
          required
          error={errors.ending}
          hint={reading ? (kind === "card" ? "A balance owed is negative." : undefined) : initialEndDate && suggestedEndingCents !== undefined ? "Filled in from the bank feed. Check it against the statement." : kind === "card" ? "A balance owed is negative." : undefined}
        >
          <input className="input" inputMode="decimal" placeholder="$0.00" value={ending} onChange={(event) => setEnding(event.target.value)} />
          {reading && sourceNote("closingBalanceCents", reading.fields.closingBalanceCents, Boolean(reading.fields.closingBalanceCents && endingCents !== reading.fields.closingBalanceCents.value))}
        </Field>
      </div>
      {!pdf && (
        <Field label="Statement document" hint="Optional. Link the statement PDF from Documents.">
          <Select
            value={documentId}
            onChange={setDocumentId}
            clearable
            clearLabel="No document"
            placeholder="No document"
            searchable
            options={(documents ?? []).map((doc) => ({ value: doc._id, label: doc.title ?? doc.fileName ?? "Document" }))}
          />
        </Field>
      )}
    </>
  );

  return (
    <Modal
      // The PDF beside the fields needs a wide dialog: a fresh frame is measured at that width.
      key={pdf ? "with-pdf" : "plain"}
      open={open}
      onClose={onClose}
      title="Start reconciliation"
      size="md"
      width={pdf ? 1180 : undefined}
      resizeKey={pdf ? "start-reconciliation-pdf" : "start-reconciliation"}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn--accent" type="button" disabled={busy || pdfBusy} onClick={() => void submit()}>{busy ? "Starting…" : "Start reconciliation"}</button>
        </>
      }
    >
      {pdf ? (
        <div className="recon-pdf">
          <StatementPdfViewer blob={pdf.blob} name={pdf.name} locator={locator} collapsible={isMobile} open={viewerOpen} onToggle={setViewerOpen} />
          <div className="recon-pdf__form">{form}</div>
        </div>
      ) : form}
    </Modal>
  );
}

/** Under a filled-in field: where on the statement the value came from (click to see it), or why it couldn't be read. */
function ReadSource({ value, unread, edited, onShow }: { value: ReadValue<unknown> | undefined; unread?: string; edited: boolean; onShow: () => void }) {
  if (!value) return <span className="recon-pdf__source recon-pdf__source--unread">Could not read from the PDF{unread ? `: ${unread.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}` : ""}.</span>;
  return (
    <span className={`recon-pdf__source${value.confidence < 0.8 ? " recon-pdf__source--check" : ""}`}>
      {edited ? "Changed from what the PDF says. " : value.confidence < 0.8 ? "Check this against the statement. " : "Read from the PDF. "}
      <button type="button" className="recon-pdf__source-link" onClick={onShow} title={value.text}>
        Page {value.page}: “{value.text.length > 70 ? `${value.text.slice(0, 68)}…` : value.text}”
      </button>
    </span>
  );
}

function ReadFact({ label, value, unread, onShow }: { label: string; value?: ReactNode; unread?: string; onShow?: () => void }) {
  return (
    <div className="recon-pdf__fact">
      <dt>{label}</dt>
      <dd>
        {value ?? <span className="muted" title={unread}>Could not read</span>}
        {value !== undefined && onShow && (
          <button type="button" className="recon-pdf__show" onClick={onShow} aria-label={`Show ${label.toLowerCase()} in the PDF`}>Show</button>
        )}
      </dd>
    </div>
  );
}
