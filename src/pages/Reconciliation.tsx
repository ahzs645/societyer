import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { useCurrentUserId, useCurrentUser } from "../hooks/useCurrentUser";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge } from "../components/ui";
import { Select } from "../components/Select";
import { useConfirm, usePrompt } from "../components/Modal";
import { useToast } from "../components/Toast";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { StatStrip, StatTile } from "../components/StatTile";
import { ArrowLeftToLine, ArrowRightToLine, Boxes, GitCompareArrows, Scale, Link2, Undo2, Plus, Wand2 } from "lucide-react";
import { formatDate, money } from "../lib/format";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { useIsMobile } from "../lib/useIsMobile";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import { ReconciliationStatements } from "../features/financials/reconciliation/ReconciliationStatements";
import { ReconciliationBanner } from "../features/financials/reconciliation/ReconciliationBanner";
import { StartReconciliationModal } from "../features/financials/reconciliation/StartReconciliationModal";
import { ReconciliationMonthView } from "../features/financials/reconciliation/ReconciliationMonthView";
import { MonthTransactionsTable } from "../features/financials/reconciliation/MonthTransactionsTable";
import { useReconciliationMonthView } from "../features/financials/reconciliation/useReconciliationMonthView";
import { AddBankTransactionDrawer } from "../features/financials/reconciliation/AddBankTransactionDrawer";
import { formatPeriodRange } from "../features/financials/reconciliation/PeriodStatusPill";
import type { ReconPeriodsData, StatementData } from "../features/financials/reconciliation/types";
import { StatementBooks } from "../features/financials/reconciliation/StatementBooks";
import { StatementPdfComparison } from "../features/financials/reconciliation/StatementPdfComparison";
import { StatementReportDrawer } from "../features/financials/reconciliation/StatementReportDrawer";
import { StatementStickySummary } from "../features/financials/reconciliation/StatementStickySummary";
import { isPaymentLinkKind } from "../../shared/reconciliationPeriods";

/**
 * Bank reconciliation page. The record table on the left is purely
 * read-only — rows are projected from `reconciliation.overview` into
 * the shape the seed expects (`date`, `description`, `counterparty`,
 * `amountCents`, `status`). All match/unmatch/manual-mark mutations
 * still run from the side panel's buttons; clicking a row sets
 * `selected` so the panel rehydrates with that transaction.
 */
export function ReconciliationPage() {
  const { canWrite, canManage, canExport } = useFinancePermissions();
  const society = useSociety();
  // Statement periods (account -> statements -> reconciliation detail), driven by ?account= and ?period=.
  const periodsData = useQuery(api.reconciliation.periods, society ? { societyId: society._id } : "skip") as ReconPeriodsData | undefined;
  const [searchParams, setSearchParams] = useSearchParams();
  const periodId = searchParams.get("period") ?? undefined;
  const accountParam = searchParams.get("account") ?? undefined;
  const activePeriod = periodsData?.periods.find((period) => period._id === periodId);
  // The list reads a chosen statement's lines, or the newest 1,000 lines: never every bank line.
  const overview = useQuery(
    api.reconciliation.overview,
    society && (!periodId || periodsData) ? { societyId: society._id, ...(activePeriod ? { transactionIds: activePeriod.transactionIds as Id<"financialTransactions">[] } : {}) } : "skip",
  );
  // The open statement against the books: outstanding items, lines not in the books, neighbours and its report.
  const statement = useQuery(api.reconciliation.statement, activePeriod ? { id: activePeriod._id as Id<"reconciliationPeriods"> } : "skip") as StatementData | undefined;
  const [reportOpen, setReportOpen] = useState(false);
  const [startOpen, setStartOpen] = useState<{ accountId?: string; endDate?: string; suggestedEndingCents?: number } | null>(null);
  const setView = (next: { account?: string; period?: string }) => {
    const params = new URLSearchParams(searchParams);
    for (const key of ["account", "period"] as const) {
      if (next[key]) params.set(key, next[key]!);
      else params.delete(key);
    }
    setSearchParams(params);
  };
  const monthView = useReconciliationMonthView({
    societyId: society?._id,
    periodsData,
    searchParams,
    setSearchParams,
    periodId,
    accountParam,
  });
  const { view, month, monthAccountId, monthData } = monthView;
  const matchM = useMutation(api.reconciliation.match);
  const markManualM = useMutation(api.reconciliation.markManual);
  const unmatchM = useMutation(api.reconciliation.unmatch);
  const unmatchBookEntryM = useMutation(api.reconciliation.unmatchBookEntry);
  const moveTransactionM = useMutation(api.reconciliation.moveTransaction);
  const inventoryItems = useQuery(api.inventoryHub.items, society ? { societyId: society._id } : "skip");
  const inventoryLinks = useQuery(api.inventoryHub.receiptLinks, society ? { societyId: society._id } : "skip");
  const linkInventoryReceipt = useMutation(api.inventoryHub.linkReceipt);
  const unlinkInventoryReceipt = useMutation(api.inventoryHub.unlinkReceipt);
  const actingUserId = useCurrentUserId() ?? undefined;
  const actorName = useCurrentUser()?.displayName ?? undefined;
  const prompt = usePrompt();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();

  const [selected, setSelected] = useState<string | null>(null);
  // Opening another statement starts with an empty match panel.
  useEffect(() => setSelected(null), [periodId, month, monthAccountId]);
  const selectForMatching = (id: string) => {
    setSelected(id);
    // On narrow screens the match panel stacks below the table; bring it into view.
    window.requestAnimationFrame(() => {
      const panel = document.getElementById("reconciliation-match-panel");
      if (panel && panel.getBoundingClientRect().top > window.innerHeight) panel.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  const [linkItemId, setLinkItemId] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "reconciliationTransaction",
    viewId: currentViewId,
  });

  // Amount and match status are what a reconciler scans for, so they sit
  // right after the description/date (and stay visible) instead of off to
  // the right past a wide counterparty column. On phones only the frozen
  // description and the next column or two fit, so the amount comes first.
  const isMobile = useIsMobile();
  const reconciliationView = useMemo(() => {
    const view = tableData.hydratedView;
    if (!view) return view;
    const order = isMobile
      ? ["description", "amountCents", "status", "date", "counterparty"]
      : ["description", "date", "amountCents", "status", "counterparty"];
    const sizes: Record<string, number> = { description: 210, date: 130, amountCents: 145, status: 140, counterparty: 160 };
    const rank = (name: string) => {
      const index = order.indexOf(name);
      return index < 0 ? order.length : index;
    };
    return {
      ...view,
      view: { ...view.view, openRecordIn: "page" as const },
      columns: view.columns
        .map((column) => {
          const name = column.field.name;
          if (!order.includes(name)) return column;
          return {
            ...column,
            isVisible: name === "amountCents" || name === "status" ? true : column.isVisible,
            size: sizes[name] ?? column.size,
          };
        })
        .sort((a, b) => rank(a.field.name) - rank(b.field.name))
        .map((column, position) => ({ ...column, position })),
    };
  }, [isMobile, tableData.hydratedView]);

  const rows = overview?.rows ?? [];
  const summary = overview?.summary ?? { total: 0, reconciled: 0, withSuggestions: 0, unmatched: 0 };

  const periodTxnIds = useMemo(() => (activePeriod ? new Set(activePeriod.transactionIds) : null), [activePeriod]);
  const records = useMemo(
    () =>
      rows.filter((r: any) => !periodTxnIds || periodTxnIds.has(String(r.txn._id))).map((r: any) => ({
        _id: r.txn._id,
        date: r.txn.date,
        description: r.txn.description,
        counterparty: r.txn.counterparty ?? "",
        amountCents: r.txn.amountCents,
        status: r.txn.reconciledAtISO
          ? "Reconciled"
          : (r.candidates?.length ?? 0) > 0
            ? "Has suggestion"
            : "Unmatched",
      })),
    [rows, periodTxnIds],
  );

  const selectedRow = useMemo(
    () => rows.find((r: any) => (r.txn._id as any) === selected) ?? null,
    [rows, selected],
  );

  const selectedLinks = useMemo(
    () => ((inventoryLinks ?? []) as any[]).filter((l) => selected && l.financialTransactionId === selected),
    [inventoryLinks, selected],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const linkSelectedItem = async () => {
    if (!selectedRow || !linkItemId) {
      toast.error("Choose an inventory item to link.");
      return;
    }
    await linkInventoryReceipt({
      societyId: society._id,
      inventoryItemId: linkItemId as any,
      financialTransactionId: selectedRow.txn._id,
      createdByUserId: actingUserId as any,
    } as any);
    toast.success("Inventory item linked");
    setLinkItemId("");
  };

  const autoMatchAllHighConfidence = async () => {
    const candidates = rows
      .filter((r: any) => !r.txn.reconciledAtISO)
      .map((r: any) => ({ row: r, top: r.candidates[0] }))
      .filter(({ top }: any) => top && top.score >= 110);
    if (candidates.length === 0) {
      toast.info("No high-confidence matches to apply");
      return;
    }
    const ok = await confirm({
      title: "Auto-match transactions?",
      message: `This will reconcile ${candidates.length} transaction${candidates.length === 1 ? "" : "s"} using the current top high-confidence suggestions. Review the unmatched rows after it finishes.`,
      confirmLabel: "Auto-match",
      tone: "warn",
    });
    if (!ok) return;
    let count = 0;
    for (const { row: r, top } of candidates) {
      await matchM({
        txnId: r.txn._id,
        matchedKind: top.kind,
        matchedId: top.id,
        note: `Auto-matched · score ${top.score.toFixed(0)}`,
        actor: actorName,
      });
      count++;
    }
    toast.success(`Auto-matched ${count} transaction${count === 1 ? "" : "s"}`);
  };

  /**
   * Unmatching a line inside a completed statement puts that statement out of
   * balance, so it asks first and names the statement; the server records who did it.
   */
  const unmatchSelected = async () => {
    if (!selectedRow) return;
    const txnId = String(selectedRow.txn._id);
    if (selectedRow.txn.matchedKind === "journal") {
      try {
        await unmatchBookEntryM({ txnId: selectedRow.txn._id });
        toast.info("Unmatched from the book entry", "The entry is outstanding again until a bank line clears it.");
      } catch (error) {
        toast.error("Could not unmatch", error instanceof Error ? error.message : undefined);
      }
      return;
    }
    const holding = periodsData?.periods.find((period) => period.status !== "in_progress" && period.transactionIds.includes(txnId));
    if (holding) {
      const ok = await confirm({
        title: "Unmatch a line in a completed statement?",
        message: `This line is part of the ${formatPeriodRange(holding.startDate, holding.endDate)} statement for ${holding.accountName}, which is already completed. Unmatching it puts that statement out of balance: you will need to reopen it and complete it again, or match the line again. Your name is recorded against the change.`,
        confirmLabel: "Unmatch",
        tone: "warn",
      });
      if (!ok) return;
    }
    try {
      await unmatchM({ txnId: selectedRow.txn._id, acknowledgeCompletedStatement: Boolean(holding) });
      toast.info("Reconciliation removed", holding ? `The ${formatPeriodRange(holding.startDate, holding.endDate)} statement is now out of balance.` : undefined);
    } catch (error) {
      toast.error("Could not unmatch", error instanceof Error ? error.message : undefined);
    }
  };

  /** Move the selected line to the previous or next statement, when the bank dated it differently from the books. */
  const moveSelected = async (direction: "previous" | "next") => {
    if (!selectedRow) return;
    try {
      const result = await moveTransactionM({ txnId: selectedRow.txn._id, direction });
      setSelected(null);
      toast.success(direction === "next" ? "Moved to the next statement" : "Moved to the previous statement", `It is ticked off on the statement that covers ${formatDate(result.statementDate)} now.`);
    } catch (error) {
      toast.error("Could not move the line", error instanceof Error ? error.message : undefined);
    }
  };
  const selectedInStatement = Boolean(activePeriod && selectedRow && activePeriod.transactionIds.includes(String(selectedRow.txn._id)));
  const statementOpen = activePeriod?.status === "in_progress";

  const percent = summary.total ? Math.round((summary.reconciled / summary.total) * 100) : 0;
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;

  return (
    <div className="page">
      <PageHeader
        title="Bank reconciliation"
        icon={<Scale size={16} />}
        iconColor="green"
        description="Tick off each statement and compare it with the books."
        info={
          <>
            <p>
              Start a reconciliation for each bank or card statement, tick off its lines, and compare it with the books:
              the statement balance, less cheques and payments not yet through the bank, plus deposits in transit, must
              equal the book balance.
            </p>
            <p>The month view uses ledger accounts. Linking or adding a bank account on the Accounts page creates its ledger account automatically.</p>
            <p>Anything unreconciled at year-end is a red flag for the auditor.</p>
          </>
        }
        actions={
          <>
            <MoreActionsMenu
              items={[
                { id: "ledger-reconciliation", label: "Earlier ledger reconciliations", icon: <Scale size={14} />, onSelect: () => navigate("/app/financials/accounting#reconciliation") },
                { disabled: !canWrite, id: "add-transaction", label: "Add transaction", icon: <Plus size={14} />, onSelect: () => setAddOpen(true) },
              ]}
            />
            <button className="btn-action btn-action--primary" onClick={autoMatchAllHighConfidence} disabled={!canWrite}>
              <Wand2 size={12} /> Auto-match high confidence
            </button>
          </>
        }
      />

      <AddBankTransactionDrawer open={addOpen} societyId={society._id} canWrite={canWrite} onClose={() => setAddOpen(false)} />

      {periodsData && !activePeriod && (
        <ReconciliationMonthView
          state={monthView}
          canWrite={canWrite}
          onStart={(accountId, endDate, suggestedEndingCents) => setStartOpen({ accountId, endDate, suggestedEndingCents })}
          onOpenPeriod={(period) => setView({ account: monthAccountId, period })}
        />
      )}

      {activePeriod && <StatementStickySummary period={activePeriod} books={statement?.books ?? null} />}
      {periodsData && (activePeriod || view === "statements") && (activePeriod ? (
        <ReconciliationBanner
          period={activePeriod}
          account={periodsData.accounts.find((account) => account._id === activePeriod.accountId)}
          canWrite={canWrite}
          books={statement?.books ?? null}
          hasReport={Boolean(statement)}
          onOpenReport={() => setReportOpen(true)}
          onBack={() => setView({ account: activePeriod.accountId })}
          onDiscarded={() => setView({ account: activePeriod.accountId })}
          openPeriod={(() => {
            const openId = periodsData.accounts.find((account) => account._id === activePeriod.accountId)?.openPeriodId;
            return openId ? periodsData.periods.find((row) => row._id === openId) : undefined;
          })()}
        />
      ) : (
        <ReconciliationStatements
          data={periodsData}
          accountId={accountParam}
          canWrite={canWrite}
          onSelectAccount={(account) => setView({ account })}
          onOpenPeriod={(period) => setView({ account: periodsData.periods.find((row) => row._id === period)?.accountId, period })}
          onStart={(accountId) => setStartOpen({ accountId })}
        />
      ))}
      {/* One flow: the statement's figures, then whether the bank lines are the statement's (its PDF, when one was
          read), then the statement against the books, then the lines to tick off. */}
      {activePeriod && statement?.statementPdf && (
        <StatementPdfComparison data={statement} societyId={society._id} canWrite={canWrite} />
      )}
      {activePeriod && statement && (
        <StatementBooks data={statement} societyId={society._id} canWrite={canWrite} canManage={canManage} />
      )}
      {activePeriod && statement && (
        <StatementReportDrawer open={reportOpen} onClose={() => setReportOpen(false)} data={statement} societyId={society._id} canExport={canExport} />
      )}
      {periodsData && startOpen && (
        <StartReconciliationModal
          open
          accounts={periodsData.accounts}
          initialAccountId={startOpen.accountId}
          initialEndDate={startOpen.endDate}
          suggestedEndingCents={startOpen.suggestedEndingCents}
          societyId={society._id}
          onClose={() => setStartOpen(null)}
          onStarted={(period, account) => {
            setStartOpen(null);
            setView({ account, period });
          }}
        />
      )}

      {!activePeriod && view === "statements" && <StatStrip className="stat-strip--fit" ariaLabel="Reconciliation summary">
        <StatTile label="Transactions" value={overview?.truncated ? `${summary.total.toLocaleString("en-CA")}+` : summary.total} sub={overview?.truncated ? "Newest shown; open a statement for its lines" : undefined} />
        <StatTile label="Reconciled" value={summary.reconciled} tone={summary.reconciled ? "ok" : "neutral"} sub={`${percent}% of total`} />
        <StatTile label="With suggestion" value={summary.withSuggestions} tone={summary.withSuggestions ? "info" : "neutral"} sub="One click to apply" />
        <StatTile label="Unmatched" value={summary.unmatched} tone={summary.unmatched ? "danger" : "neutral"} sub="Need a manual note" />
      </StatStrip>}

      <div className={`two-col${view === "statements" && !selectedRow ? " reconciliation-layout--full" : ""}`}>
        <div>
          {!activePeriod && view === "month" ? (
            monthView.monthAccounts.length > 0 && <MonthTransactionsTable detail={monthData?.detail} selectedId={selected} onSelect={selectForMatching} />
          ) : showMetadataWarning ? (
            <RecordTableMetadataEmpty societyId={society?._id} objectLabel="reconciliation" />
          ) : tableData.objectMetadata ? (
            <RecordTableScope
              tableId="reconciliation"
              objectMetadata={tableData.objectMetadata}
              // Row clicks select the transaction for matching (the panel on the
              // right) instead of opening the generic record side panel.
              hydratedView={reconciliationView}
              records={records}
              onRecordClick={(_, record) => selectForMatching(record._id)}
            >
              <RecordTableViewToolbar
                societyId={society._id}
                objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
                icon={<Scale size={14} />}
                label={activePeriod ? "Statement transactions" : "All transactions"}
                views={tableData.views}
                currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
                onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
                onOpenFilter={() => setFilterOpen((x) => !x)}
              />
              <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
              <RecordTableFilterChips />
              <RecordTable
                loading={tableData.loading || overview === undefined}
                renderRowActions={(row: any) => (
                  <button
                    className={`btn btn--sm ${selected === row._id ? "btn--accent" : "btn--ghost"}`}
                    aria-pressed={selected === row._id}
                    aria-label={`Match ${row.description ?? "transaction"}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      selectForMatching(row._id);
                    }}
                  >
                    <GitCompareArrows size={12} /> Match
                  </button>
                )}
              />
            </RecordTableScope>
          ) : (
            <div className="record-table__loading">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="record-table__loading-row" />
              ))}
            </div>
          )}
        </div>

        <div className="col" style={{ gap: 16 }} id="reconciliation-match-panel">
          {!selectedRow && (
            <div className="card reconciliation-match-placeholder">
              <div className="card__body muted" style={{ textAlign: "center", padding: 32 }}>
                Click a transaction (or its Match button) to see match suggestions.
              </div>
            </div>
          )}

          {selectedRow && (
            <div className="card">
              <div className="card__head">
                <h2 className="card__title">{selectedRow.txn.description}</h2>
                <span className="card__subtitle">
                  {formatDate(selectedRow.txn.date)} · {selectedRow.txn.amountCents < 0 ? "−" : "+"}{money(Math.abs(selectedRow.txn.amountCents))}
                </span>
              </div>
              <div className="card__body col">
                {selectedRow.txn.reconciledAtISO ? (
                  <>
                    <div>
                      <Badge tone="success">Reconciled</Badge>{" "}
                      <span className="muted">
                        by {selectedRow.txn.reconciledByName} on {formatDate(selectedRow.txn.reconciledAtISO)}
                      </span>
                    </div>
                    <div className="muted">
                      {isPaymentLinkKind(selectedRow.txn.matchedKind) ? "Linked to " : "Matched to "}
                      <strong>{isPaymentLinkKind(selectedRow.txn.matchedKind) ? `${selectedRow.txn.matchedKind} payment` : selectedRow.txn.matchedKind === "journal" ? "an entry in the books" : selectedRow.txn.matchedKind}</strong>
                      {selectedRow.txn.reconciliationNote && ` · ${selectedRow.txn.reconciliationNote}`}
                    </div>
                    {isPaymentLinkKind(selectedRow.txn.matchedKind) ? (
                      // The payment owns this line; removing it on the bill or invoice puts the line back as it was.
                      <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                        To unlink it, remove the payment on the {selectedRow.txn.matchedKind}.{" "}
                        <Link to={selectedRow.txn.matchedKind === "bill" ? `/app/bills?bill=${encodeURIComponent(String(selectedRow.txn.matchedId))}` : `/app/invoices?invoice=${encodeURIComponent(String(selectedRow.txn.matchedId))}`}>
                          Open the {selectedRow.txn.matchedKind}
                        </Link>
                      </div>
                    ) : (
                      <button
                        className="btn-action"
                        onClick={() => void unmatchSelected()} disabled={!canWrite}
                      >
                        <Undo2 size={12} /> Unmatch
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <div style={{ fontSize: "var(--fs-sm)", color: "var(--text-secondary)" }}>
                      Top candidates:
                    </div>
                    {selectedRow.candidates.length === 0 && (
                      <div className="muted">No automatic matches found. Record a manual reconciliation if this is still valid.</div>
                    )}
                    {selectedRow.candidates.map((c: any) => (
                      <div
                        key={`${c.kind}-${c.id}`}
                        className="row"
                        style={{
                          padding: 10,
                          border: "1px solid var(--border)",
                          borderRadius: 6,
                          gap: 8,
                        }}
                      >
                        <Badge tone="accent">{c.kind}</Badge>
                        <span style={{ flex: 1 }}>{c.label}</span>
                        <span className="muted mono" style={{ fontSize: "var(--fs-sm)" }}>
                          score {c.score.toFixed(0)}
                        </span>
                        <button
                          className="btn-action btn-action--primary"
                          onClick={async () => {
                            await matchM({
                              txnId: selectedRow.txn._id,
                              matchedKind: c.kind,
                              matchedId: c.id,
                              note: `Matched via UI · ${c.label}`,
                              actor: actorName,
                            });
                            toast.success("Matched");
                          }} disabled={!canWrite}
                        >
                          <Link2 size={12} /> Match
                        </button>
                      </div>
                    ))}
                    <div className="hr" />
                    <button
                      className="btn-action"
                      onClick={async () => {
                        const note = await prompt({
                          title: "Manual reconciliation",
                          message: "Record a note explaining what this transaction is (e.g. bank fee, transfer between accounts, refund).",
                          placeholder: "Reason",
                          required: true,
                        });
                        if (!note) return;
                        await markManualM({ txnId: selectedRow.txn._id, note, actor: actorName });
                        toast.success("Manual reconciliation recorded");
                      }} disabled={!canWrite}
                    >
                      Mark manually reconciled…
                    </button>
                  </>
                )}

                {selectedInStatement && statementOpen && statement && (
                  <>
                    <div className="hr" />
                    <div className="col recon-move" style={{ gap: 8 }}>
                      <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                        On a different statement? Move the line when the bank put it on the statement before or after the one its date falls in.
                      </div>
                      <div className="row recon-move__actions" style={{ gap: 8, flexWrap: "wrap" }}>
                        <button type="button" className="btn-action" disabled={!canWrite || !statement.previousPeriod} onClick={() => void moveSelected("previous")}>
                          <ArrowLeftToLine size={12} aria-hidden="true" /> Previous statement
                        </button>
                        <button type="button" className="btn-action" disabled={!canWrite} onClick={() => void moveSelected("next")}>
                          <ArrowRightToLine size={12} aria-hidden="true" /> Next statement
                        </button>
                      </div>
                    </div>
                  </>
                )}

                <div className="hr" />
                <div className="col" style={{ gap: 8 }}>
                  <div className="row" style={{ gap: 6, alignItems: "center", fontSize: "var(--fs-sm)", color: "var(--text-secondary)" }}>
                    <Boxes size={12} /> Linked inventory items
                  </div>
                  {selectedLinks.length === 0 && (
                    <div className="muted">No inventory items linked to this purchase yet.</div>
                  )}
                  {selectedLinks.map((link: any) => (
                    <div key={link._id} className="row" style={{ gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                      <Link to="/app/inventory">{link.inventoryItem?.name ?? link.asset?.name ?? link.receiptLineLabel ?? "Linked item"}</Link>
                      <button
                        className="btn-action"
                        onClick={async () => { await unlinkInventoryReceipt({ id: link._id }); toast.info("Item unlinked"); }} disabled={!canWrite}
                      >
                        <Undo2 size={12} /> Unlink
                      </button>
                    </div>
                  ))}
                  <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 180px", minWidth: 160 }}>
                      <Select
                        value={linkItemId}
                        onChange={setLinkItemId}
                        placeholder="Choose an item"
                        searchable
                        options={((inventoryItems ?? []) as any[]).map((i) => ({ value: i._id, label: i.sku ? `${i.name} (${i.sku})` : i.name }))}
                      />
                    </div>
                    <button className="btn-action btn-action--primary" onClick={linkSelectedItem} disabled={!canWrite}>
                      <Link2 size={12} /> Link item
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
