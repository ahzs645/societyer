import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarCheck,
  CheckCircle2,
  Circle,
  FileDown,
  PiggyBank,
  Plus,
  Printer,
  Trash2,
} from "lucide-react";
import { Link } from "react-router-dom";
import { BooksNav } from "../components/BooksNav";
import { useSociety } from "../../../hooks/useSociety";
import { useUrlTab } from "../../../hooks/useUrlTab";
import { organizationVocabulary } from "../../../lib/organizationVocabulary";
import { PageHeader, PageLoading, SeedPrompt } from "../../../pages/_helpers";
import { Badge, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { centsToDollarInput, dollarInputToCents, formatDate } from "../../../lib/format";
import { formatMoney } from "../../../lib/money";
import { OrgStatementTable, RestrictedFundsTable } from "../components/YearEndStatementTables";
import { Tabs } from "../../../components/primitives";
import { exportPdfDownload, printPdfDocument } from "../../../lib/pdf";
import { exportWordDocx } from "../../../lib/docx";
import { ReportPdfDownload, type BrandedReportData } from "../reports/ReportPdfDownload";
import { annualReportDocument, organizationReportDocument, programReportDocument, readinessReportDocument, restrictedReportDocument } from "../reports/yearEndReportDocuments";
import {
  EXPENSE_CATEGORIES,
  REVENUE_CATEGORIES,
  blankProgramStatement,
  buildStatementFromGrant,
  computeStatementTotals,
  type ProgramStatement,
  type ProgramStatementLine,
} from "../../../../shared/programStatement";
import {
  renderAnnualStatementHtml,
  renderOrgStatementHtml,
  renderProgramStatementHtml,
  renderReadinessHtml,
  renderRestrictedFundsHtml,
} from "../lib/yearEndRenderers";

const TAB_IDS = ["readiness", "annual", "restricted", "org", "programs"] as const;
type TabId = (typeof TAB_IDS)[number];

type EditLine = { key: string; label: string; actual: string; budget: string; notes?: string };
type EditState = {
  _id?: string;
  grantId?: string;
  programName: string;
  funderName: string;
  priorFiscalYearLabel: string;
  currentFiscalYearLabel: string;
  status: string;
  narrative: string;
  revenues: EditLine[];
  expenses: EditLine[];
};

function toEditLine(line: ProgramStatementLine): EditLine {
  return {
    key: line.key,
    label: line.label,
    actual: centsToDollarInput(line.actualCents),
    budget: centsToDollarInput(line.budgetCents),
    notes: line.notes,
  };
}

function editFromStatement(statement: ProgramStatement & { _id?: string }): EditState {
  return {
    _id: statement._id,
    grantId: statement.grantId,
    programName: statement.programName ?? "",
    funderName: statement.funderName ?? "",
    priorFiscalYearLabel: statement.priorFiscalYearLabel,
    currentFiscalYearLabel: statement.currentFiscalYearLabel,
    status: statement.status ?? "Draft",
    narrative: statement.narrative ?? "",
    revenues: statement.revenues.map(toEditLine),
    expenses: statement.expenses.map(toEditLine),
  };
}

function editLineToLine(line: EditLine): ProgramStatementLine {
  return {
    key: line.key,
    label: line.label,
    actualCents: dollarInputToCents(line.actual) ?? 0,
    budgetCents: dollarInputToCents(line.budget) ?? 0,
    ...(line.notes ? { notes: line.notes } : {}),
  };
}

function statementFromEdit(edit: EditState): ProgramStatement {
  return {
    _id: edit._id,
    grantId: edit.grantId,
    programName: edit.programName,
    funderName: edit.funderName || undefined,
    priorFiscalYearLabel: edit.priorFiscalYearLabel,
    currentFiscalYearLabel: edit.currentFiscalYearLabel,
    status: edit.status,
    narrative: edit.narrative || undefined,
    revenues: edit.revenues.map(editLineToLine),
    expenses: edit.expenses.map(editLineToLine),
  };
}

function ToneBadge({ tone }: { tone: string }) {
  if (tone === "complete") return <Badge tone="success">Complete</Badge>;
  if (tone === "upcoming") return <Badge tone="neutral">Upcoming</Badge>;
  return <Badge tone="warn">Needs attention</Badge>;
}

function ReportActions({ title, filenameBase, bodyHtml, report }: { title: string; filenameBase: string; bodyHtml: string; report?: BrandedReportData }) {
  const { canExport } = useFinancePermissions();
  const society = useSociety();
  return (
    <div className="year-end-actions">
      {report && society ? <ReportPdfDownload societyId={society._id} report={report} filename={filenameBase} disabled={!canExport} /> : <button className="btn-action" onClick={() => void exportPdfDownload({ filename: `${filenameBase}.pdf`, title, bodyHtml })} disabled={!canExport}>
        <FileDown size={12} /> Download PDF
      </button>}
      <button className="btn-action btn-action--primary" onClick={() => void exportWordDocx({ filename: `${filenameBase}.docx`, title, bodyHtml })} disabled={!canExport}>
        <FileDown size={12} /> <span><span className="finance-label-wide">Export </span>Word</span>
      </button>
      <button className="btn-action" onClick={() => void printPdfDocument({ title, bodyHtml })} disabled={!canExport}>
        <Printer size={12} /> <span className="year-end-actions__print">Print</span>
      </button>
    </div>
  );
}

/** The exported document, collapsed under the in-app statement table. */
function DocumentPreview({ bodyHtml }: { bodyHtml: string }) {
  return (
    <details className="year-end-preview">
      <summary>Preview Word and print layout</summary>
      <PreviewBox bodyHtml={bodyHtml} />
    </details>
  );
}

function PreviewBox({ bodyHtml }: { bodyHtml: string }) {
  return (
    <div
      className="card year-end-preview__sheet"
      dangerouslySetInnerHTML={{ __html: bodyHtml }}
    />
  );
}

export function YearEndReportsPage() {
  const { canEditSettings } = useFinancePermissions();
  const society = useSociety();
  const [tab, setTab] = useUrlTab<TabId>(TAB_IDS, "readiness");
  const financials = useQuery(api.financials.list, society ? { societyId: society._id } : "skip");
  const branding = useQuery(api.invoices.documentTemplates, society ? { societyId: society._id } : "skip") as { currency: string; currencies: string[] } | undefined;
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null);
  const baseCurrency = branding?.currency ?? "CAD";
  const currency = selectedCurrency && branding?.currencies.includes(selectedCurrency) ? selectedCurrency : baseCurrency;

  const fiscalYears = useMemo(() => {
    const years = new Set<string>((financials ?? []).map((f: any) => String(f.fiscalYear)).filter(Boolean));
    if (years.size === 0) years.add("2024-2025");
    return Array.from(years).sort().reverse();
  }, [financials]);
  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const fiscalYear = selectedYear ?? fiscalYears[0];

  const readiness = useQuery(api.yearEnd.readiness, society && fiscalYear ? { societyId: society._id, fiscalYear } : "skip");
  const annual = useQuery(api.yearEnd.annualStatement, society && fiscalYear && branding ? { societyId: society._id, fiscalYear, currency } : "skip");
  const restricted = useQuery(api.yearEnd.restrictedFundStatement, society && branding ? { societyId: society._id, currency } : "skip");
  const statements = useQuery(api.programStatements.list, society ? { societyId: society._id } : "skip");
  const grants = useQuery(api.grants.list, society ? { societyId: society._id } : "skip");
  const grantTxns = useQuery(api.grants.transactions, society ? { societyId: society._id } : "skip");

  const orgStatement = useQuery(
    api.yearEnd.orgRevenueExpense,
    society && fiscalYear && branding ? { societyId: society._id, fiscalYear, currency } : "skip",
  );

  const createStatement = useMutation(api.programStatements.create);
  const updateStatement = useMutation(api.programStatements.update);
  const removeStatement = useMutation(api.programStatements.remove);

  const [edit, setEdit] = useState<EditState | null>(null);
  const [grantPick, setGrantPick] = useState<string>("");

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const priorLabel = fiscalYear ?? "Previous fiscal year";
  const currentLabel = (() => {
    const m = /^(\d{4})-(\d{4})$/.exec(fiscalYear ?? "");
    if (m) return `${Number(m[1]) + 1}-${Number(m[2]) + 1}`;
    return "Current fiscal year";
  })();

  const startNew = () => {
    setEdit(
      editFromStatement(
        blankProgramStatement({ priorFiscalYearLabel: priorLabel, currentFiscalYearLabel: currentLabel }),
      ),
    );
  };

  const startFromGrant = (grantId: string) => {
    const grant = (grants ?? []).find((g: any) => String(g._id) === grantId);
    const scope = restricted?.programGrantScopes?.find((row: any) => row.grantId === grantId);
    if (!grant || !scope || scope.currency !== baseCurrency) return;
    const txns = (grantTxns ?? []).filter((t: any) => String(t.grantId) === grantId && scope.transactionIds.includes(String(t._id)));
    const built = buildStatementFromGrant(grant, txns, { priorFiscalYearLabel: priorLabel, currentFiscalYearLabel: currentLabel, currency: baseCurrency });
    built.grantId = grantId;
    setEdit(editFromStatement(built));
  };

  const saveEdit = async () => {
    if (!edit) return;
    const statement = statementFromEdit(edit);
    if (edit._id) {
      await updateStatement({
        id: edit._id as any,
        patch: {
          grantId: edit.grantId as any,
          programName: statement.programName,
          funderName: statement.funderName,
          priorFiscalYearLabel: statement.priorFiscalYearLabel,
          currentFiscalYearLabel: statement.currentFiscalYearLabel,
          revenues: statement.revenues,
          expenses: statement.expenses,
          narrative: statement.narrative,
          status: statement.status,
        },
      });
    } else {
      await createStatement({
        societyId: society._id,
        grantId: edit.grantId as any,
        programName: statement.programName,
        funderName: statement.funderName,
        priorFiscalYearLabel: statement.priorFiscalYearLabel,
        currentFiscalYearLabel: statement.currentFiscalYearLabel,
        revenues: statement.revenues,
        expenses: statement.expenses,
        narrative: statement.narrative,
        status: statement.status,
      });
    }
    setEdit(null);
  };

  const deleteStatement = async (id: string) => {
    await removeStatement({ id: id as any });
    if (edit?._id === id) setEdit(null);
  };

  const updateLine = (kind: "revenues" | "expenses", index: number, patch: Partial<EditLine>) => {
    setEdit((prev) => {
      if (!prev) return prev;
      const lines = prev[kind].slice();
      lines[index] = { ...lines[index], ...patch };
      return { ...prev, [kind]: lines };
    });
  };
  const addOtherLine = (kind: "revenues" | "expenses") => {
    setEdit((prev) => {
      if (!prev) return prev;
      const line: EditLine = { key: `custom:${kind}:${Date.now()}`, label: "Other", actual: "", budget: "" };
      return { ...prev, [kind]: [...prev[kind], line] };
    });
  };
  const removeLine = (kind: "revenues" | "expenses", index: number) => {
    setEdit((prev) => {
      if (!prev) return prev;
      return { ...prev, [kind]: prev[kind].filter((_, i) => i !== index) };
    });
  };

  const TABS: Array<{ id: TabId; label: string }> = [
    { id: "readiness", label: "Readiness checklist" },
    { id: "annual", label: "Annual statement" },
    { id: "restricted", label: "Restricted funds" },
    { id: "org", label: "Organization revenue & expenses" },
    { id: "programs", label: "Program actuals & budget" },
  ];

  return (
    <div className="page">
      <PageHeader
        title="Year-end reports"
        icon={<PiggyBank size={16} />}
        iconColor="green"
        subtitle="Assemble and export the year-end financial reports."
        info={
          // BC Community Gaming Grants are a nonprofit program; keep that
          // framing out of a non-society workspace.
          !organizationVocabulary(society).isSociety
            ? <p>Covers the annual statement, restricted funds, program actuals and budget, and a readiness checklist.</p>
            : <p>Covers the annual statement, restricted funds, BC Community Gaming Grants actuals and budget, and a readiness checklist.</p>
        }
        actions={
          fiscalYear && (financials ?? []).some((row: any) => String(row.fiscalYear) === fiscalYear) ? (
            <Link className="btn-action" to={`/app/financials/fy/${encodeURIComponent(fiscalYear)}`}>
              Statements for FY {fiscalYear}
            </Link>
          ) : undefined
        }
      />
      <BooksNav />

      <div className="row year-end-controls" style={{ gap: 12, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 12 }}>
        <Field label="Fiscal year">
          <Select
            className="year-end-fy-select"
            value={fiscalYear ?? ""}
            onChange={(year) => setSelectedYear(year)}
            options={fiscalYears.map((y) => ({ value: y, label: y }))}
          />
        </Field>
        {(tab === "annual" || tab === "org" || tab === "restricted") && <Field label="Report currency">
          <Select aria-label="Report currency" value={currency} onChange={(value) => setSelectedCurrency(value)} disabled={!branding} options={(branding?.currencies ?? [baseCurrency]).map((value) => ({ value, label: value }))} />
        </Field>}
        {(tab === "annual" || tab === "org" || tab === "restricted") && <p className="meta">Only {currency} source amounts are included. No currency conversion.</p>}
      </div>

      <div className="financials-tabs">
        <Tabs<TabId> value={tab} onChange={setTab} items={TABS} ariaLabel="Year-end reports" />
      </div>

      {tab === "readiness" && (
        <div className="col" style={{ gap: 12 }}>
          {readiness === undefined ? (
            <p className="muted">Loading…</p>
          ) : (
            <>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <div className="row" style={{ gap: 8, alignItems: "center" }}>
                  <CalendarCheck size={16} />
                  <strong>
                    {readiness.completed} of {readiness.total} complete
                  </strong>
                  {readiness.ready ? <Badge tone="success">Year-end ready</Badge> : <Badge tone="warn">In progress</Badge>}
                </div>
                <ReportActions
                  title="Year-End Readiness Checklist"
                  filenameBase={`year-end-readiness-${fiscalYear}`}
                  bodyHtml={renderReadinessHtml(readiness, society, fiscalYear)}
                  report={readinessReportDocument(readiness, fiscalYear, currency)}
                />
              </div>
              <div className="col year-end-checklist">
                {readiness.items.map((item: any) => (
                  <div key={item.key} className="card year-end-check">
                    <span className={`year-end-check__icon is-${item.ok ? "ok" : item.status === "upcoming" ? "upcoming" : "attention"}`}>
                      {item.ok ? (
                        <CheckCircle2 size={16} role="img" aria-label="Complete" />
                      ) : item.status === "upcoming" ? (
                        <Circle size={16} role="img" aria-label="Upcoming" />
                      ) : (
                        <AlertTriangle size={16} role="img" aria-label="Needs attention" />
                      )}
                    </span>
                    <div className="col year-end-check__body">
                      <strong>{item.label}</strong>
                      <span className="muted">{readableDetail(item.detail)}</span>
                      <Link to={item.href} className="meta">
                        Open →
                      </Link>
                    </div>
                    {/* The check icon already says "complete"; only open items carry a status chip. */}
                    {!item.ok && (
                      <span className="year-end-check__status">
                        <ToneBadge tone={item.status} />
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {tab === "annual" && (
        <div className="col" style={{ gap: 12 }}>
          {annual === undefined ? (
            <p className="muted">Loading…</p>
          ) : (
            <>
              <p className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                Revenue, expense, and net totals use a recorded financial statement for this
                fiscal year when one exists on <Link to="/app/financials">Financials</Link>; otherwise they're
                summed from synced bank transactions (the same source as{" "}
                <Link to="/app/treasurer">Treasurer</Link>). Either way, this is not the posted-ledger figure.
              </p>
              <ReportActions
                title="Annual Financial Statement"
                filenameBase={`annual-statement-${fiscalYear}-${currency}`}
                bodyHtml={renderAnnualStatementHtml(annual, society, fiscalYear, currency)}
                report={annualReportDocument(annual, fiscalYear, currency)}
              />
              <PreviewBox bodyHtml={renderAnnualStatementHtml(annual, society, fiscalYear, currency)} />
            </>
          )}
        </div>
      )}

      {tab === "restricted" && (
        <div className="col" style={{ gap: 12 }}>
          {restricted === undefined ? (
            <p className="muted">Loading…</p>
          ) : (
            <>
              <p className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                Totals here come from grant-linked transactions only, so they won't match the whole-organization
                figures shown on the other tabs of this page or on Financials/Treasurer.
              </p>
              <ReportActions
                title="Statement of Restricted Funds"
                filenameBase={`restricted-funds-${currency}`}
                bodyHtml={renderRestrictedFundsHtml(restricted, society, currency)}
                report={restrictedReportDocument(restricted, currency)}
              />
              <RestrictedFundsTable data={restricted as any} grantTransactions={grantTxns as any[] | undefined} currency={currency} />
              <DocumentPreview bodyHtml={renderRestrictedFundsHtml(restricted, society, currency)} />
            </>
          )}
        </div>
      )}

      {tab === "org" && (
        <div className="col" style={{ gap: 12 }}>
          <p className="meta">
            Organization-wide Statement of Revenues &amp; Expenses, generated from your finance ledger for the selected
            fiscal year and split General Fund / Restricted Funds / Total.
          </p>
          <p className="muted" style={{ fontSize: "var(--fs-sm)" }}>
            Based on synced bank transactions (cash basis) — the same source as the{" "}
            <Link to="/app/treasurer">Treasurer</Link> dashboard. For the posted-ledger (accrual) total, see{" "}
            <Link to="/app/financials">Financials</Link>.
          </p>
          {orgStatement === undefined ? (
            <p className="muted">Loading…</p>
          ) : (
            <>
              {orgStatement.empty && <p className="muted">
                No {currency} transactions found for {fiscalYear}. Add categorized transactions in{" "}
                <Link to="/app/financials">Financials</Link> and they'll appear here automatically.
              </p>}
              <ReportActions
                title="Organization Revenue and Expense Statement"
                filenameBase={`organization-revenue-expenses-${fiscalYear}-${currency}`}
                bodyHtml={renderOrgStatementHtml(orgStatement, society, currency)}
                report={organizationReportDocument(orgStatement, currency)}
              />
              <OrgStatementTable statement={orgStatement} currency={currency} />
              <DocumentPreview bodyHtml={renderOrgStatementHtml(orgStatement, society, currency)} />
            </>
          )}
        </div>
      )}

      {tab === "programs" && (
        <div className="col" style={{ gap: 12 }}>
          <p className="meta">Program forms are recorded in the workspace base currency ({baseCurrency}). Grant prefills include only {baseCurrency} grants and their matching source transactions.</p>
          {!edit ? (
            <>
              <div className="row year-end-program-start" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
                <button className="btn-action btn-action--primary" onClick={startNew} disabled={!canEditSettings}>
                  <Plus size={12} /> New statement
                </button>
                <Field label="Prefill from grant">
                  <Select
                    value={grantPick}
                    disabled={!restricted || !grantTxns}
                    placeholder="Select a grant…"
                    onChange={(grantId) => {
                      setGrantPick(grantId);
                      if (grantId) startFromGrant(grantId);
                    }}
                    options={(grants ?? []).filter((grant: any) => restricted?.programGrantScopes?.some((scope: any) => scope.grantId === String(grant._id) && scope.currency === baseCurrency)).map((g: any) => ({
                      value: String(g._id),
                      label: `${g.title} — ${g.funder}`,
                    }))}
                  />
                </Field>
              </div>
              {statements === undefined ? (
                <p className="muted">Loading…</p>
              ) : statements.length === 0 ? (
                <p className="muted">
                  {!organizationVocabulary(society).isSociety
                    ? "No program statements yet. Create one to track grant program actuals and budget."
                    : "No program statements yet. Create one to reproduce the BC Community Gaming Grants form."}
                </p>
              ) : (
                <div className="col" style={{ gap: 8 }}>
                  {statements.map((s: any) => {
                    const totals = computeStatementTotals(s);
                    return (
                      <div key={s._id} className="card" style={{ padding: 12 }}>
                        <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                          <div className="col" style={{ gap: 2 }}>
                            <strong>{s.programName}</strong>
                            <span className="meta">
                              {s.funderName ? `${s.funderName} · ` : ""}Actuals {s.priorFiscalYearLabel} · Budget {s.currentFiscalYearLabel}
                            </span>
                            <span className="meta">
                              Revenues {formatMoney(totals.revenueActualCents, { currency: baseCurrency })} · Expenses {formatMoney(totals.expenseActualCents, { currency: baseCurrency })} · Surplus/Deficit{" "}
                              {formatMoney(totals.surplusActualCents, { currency: baseCurrency })}
                            </span>
                          </div>
                          <div className="row" style={{ gap: 6 }}>
                            <Badge tone={s.status === "Final" ? "success" : "neutral"}>{s.status}</Badge>
                            <button className="btn-action" onClick={() => setEdit(editFromStatement(s))} disabled={!canEditSettings}>
                              Edit
                            </button>
                            <button className="btn-action" onClick={() => void deleteStatement(s._id)} disabled={!canEditSettings}>
                              <Trash2 size={12} /> Delete
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <ProgramStatementEditor
              edit={edit}
              society={society}
              currency={baseCurrency}
              onField={(patch) => setEdit((prev) => (prev ? { ...prev, ...patch } : prev))}
              onLine={updateLine}
              onAddLine={addOtherLine}
              onRemoveLine={removeLine}
              onSave={saveEdit}
              onCancel={() => setEdit(null)}
            />
          )}
        </div>
      )}
    </div>
  );
}

function LineEditor({
  title,
  categories,
  lines,
  kind,
  onLine,
  onAddLine,
  onRemoveLine,
}: {
  title: string;
  categories: Array<{ key: string }>;
  lines: EditLine[];
  kind: "revenues" | "expenses";
  onLine: (kind: "revenues" | "expenses", index: number, patch: Partial<EditLine>) => void;
  onAddLine: (kind: "revenues" | "expenses") => void;
  onRemoveLine: (kind: "revenues" | "expenses", index: number) => void;
}) {
  const fixedKeys = new Set(categories.map((c) => c.key));
  return (
    <div className="col" style={{ gap: 6 }}>
      <strong>{title}</strong>
      <table className="table table--report" style={{ width: "100%" }}>
        <thead>
          <tr>
            <th>Line</th>
            <th style={{ width: 130 }}>Actual ($)</th>
            <th style={{ width: 130 }}>Budget ($)</th>
            <th style={{ width: 36 }} />
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => (
            <tr key={`${line.key}-${index}`}>
              <td>
                <input
                  className="input"
                  value={line.label}
                  onChange={(e) => onLine(kind, index, { label: e.target.value })}
                />
              </td>
              <td>
                <input
                  className="input"
                  inputMode="decimal"
                  value={line.actual}
                  onChange={(e) => onLine(kind, index, { actual: e.target.value })}
                />
              </td>
              <td>
                <input
                  className="input"
                  inputMode="decimal"
                  value={line.budget}
                  onChange={(e) => onLine(kind, index, { budget: e.target.value })}
                />
              </td>
              <td>
                {!fixedKeys.has(line.key) && (
                  <button className="btn-action" onClick={() => onRemoveLine(kind, index)} aria-label="Remove line">
                    <Trash2 size={12} />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <button className="btn-action" onClick={() => onAddLine(kind)}>
          <Plus size={12} /> Add line
        </button>
      </div>
    </div>
  );
}

function ProgramStatementEditor({
  edit,
  society,
  currency,
  onField,
  onLine,
  onAddLine,
  onRemoveLine,
  onSave,
  onCancel,
}: {
  edit: EditState;
  society: any;
  currency: string;
  onField: (patch: Partial<EditState>) => void;
  onLine: (kind: "revenues" | "expenses", index: number, patch: Partial<EditLine>) => void;
  onAddLine: (kind: "revenues" | "expenses") => void;
  onRemoveLine: (kind: "revenues" | "expenses", index: number) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { canEditSettings } = useFinancePermissions();
  const statement = statementFromEdit(edit);
  const totals = computeStatementTotals(statement);
  const bodyHtml = renderProgramStatementHtml(statement, society, currency);
  const filenameBase = `program-actuals-budget-${(edit.programName || "program").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <button className="btn-action" onClick={onCancel}>
          <ArrowLeft size={12} /> Back to list
        </button>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn-action btn-action--primary" onClick={onSave} disabled={!canEditSettings}>
            Save statement
          </button>
        </div>
      </div>

      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <Field label="Program name">
          <input className="input" value={edit.programName} onChange={(e) => onField({ programName: e.target.value })} />
        </Field>
        <Field label="Funder">
          <input className="input" value={edit.funderName} onChange={(e) => onField({ funderName: e.target.value })} />
        </Field>
        <Field label="Actuals fiscal year">
          <input
            className="input"
            value={edit.priorFiscalYearLabel}
            onChange={(e) => onField({ priorFiscalYearLabel: e.target.value })}
          />
        </Field>
        <Field label="Budget fiscal year">
          <input
            className="input"
            value={edit.currentFiscalYearLabel}
            onChange={(e) => onField({ currentFiscalYearLabel: e.target.value })}
          />
        </Field>
        <Field label="Status">
          <Select
            value={edit.status}
            onChange={(status) => onField({ status })}
            options={[
              { value: "Draft", label: "Draft" },
              { value: "Final", label: "Final" },
            ]}
          />
        </Field>
      </div>

      <LineEditor
        title="Program revenues"
        categories={REVENUE_CATEGORIES}
        lines={edit.revenues}
        kind="revenues"
        onLine={onLine}
        onAddLine={onAddLine}
        onRemoveLine={onRemoveLine}
      />
      <LineEditor
        title="Program expenses"
        categories={EXPENSE_CATEGORIES}
        lines={edit.expenses}
        kind="expenses"
        onLine={onLine}
        onAddLine={onAddLine}
        onRemoveLine={onRemoveLine}
      />

      <Field label="Notes">
        <textarea
          className="input"
          rows={2}
          value={edit.narrative}
          onChange={(e) => onField({ narrative: e.target.value })}
        />
      </Field>

      <div className="card" style={{ padding: 12 }}>
        <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
          <span>
            Total Revenues: <strong>{formatMoney(totals.revenueActualCents, { currency })}</strong> / {formatMoney(totals.revenueBudgetCents, { currency })}
          </span>
          <span>
            Total Expenses: <strong>{formatMoney(totals.expenseActualCents, { currency })}</strong> / {formatMoney(totals.expenseBudgetCents, { currency })}
          </span>
          <span>
            Surplus / Deficit: <strong>{formatMoney(totals.surplusActualCents, { currency })}</strong> / {formatMoney(totals.surplusBudgetCents, { currency })}
          </span>
        </div>
      </div>

      <ReportActions title="Program Actual Revenue and Expenses and Budget" filenameBase={filenameBase} bodyHtml={bodyHtml} report={programReportDocument(statement, currency)} />
      <PreviewBox bodyHtml={bodyHtml} />
    </div>
  );
}

/** Readiness details arrive as plain sentences; show ISO dates as human dates
 * and resolve "1 grant report(s)" style plurals. */
function readableDetail(detail: unknown) {
  return String(detail ?? "")
    .replace(/\b(\d{4}-\d{2}-\d{2})(?:T[\d:.]+Z?)?\b/g, (_match, date: string) => formatDate(date))
    .replace(/\b(\d+) ([A-Za-z][\w -]*?)\(s\)/g, (_match, count: string, noun: string) => `${count} ${noun}${Number(count) === 1 ? "" : "s"}`);
}
