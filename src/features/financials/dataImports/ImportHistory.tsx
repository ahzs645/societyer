import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { FileUp, ListChecks, Sparkles, Undo2, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useConfirm } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { formatDate, pluralize } from "../../../lib/format";
import { RuleJobCard } from "../rules/ruleJobs";
import type { RuleJob } from "../rules/types";
import { importLinesHref } from "../transactions/transactionFilters";

/** A row of `bankImports:recentImports`. */
export type StatementImportRecord = {
  _id: string;
  fileName: string;
  format: string;
  createdAtISO: string;
  inserted: number;
  categorized?: number;
  importedByName?: string;
  accountId: string;
  undoneAtISO?: string;
  undoneByName?: string;
  removed?: number;
  undoJob?: RuleJob;
};

/** What `bankImports:importStatement` returns that the result needs. */
export type StatementImportResult = { importId: string; inserted: number; categorized: number; suggested?: number; uncategorized?: number };

/**
 * Undo a statement import: asks first, then removes the lines it added in
 * batches, or explains which lines keep it from being undone (and removes
 * nothing). The job's progress and outcome show where the import is listed.
 */
export function useUndoImport() {
  const undo = useMutation(api.bankImports.undoImport);
  const confirm = useConfirm();
  const toast = useToast();
  return async (record: Pick<StatementImportRecord, "_id" | "fileName" | "inserted">) => {
    const ok = await confirm({
      title: `Undo the import of ${record.fileName}?`,
      message: `This removes the ${pluralize(record.inserted, "transaction")} it added, with their journal entries. If any line is reconciled, matched to a payment or in closed books, nothing is removed and you'll see which lines to fix first.`,
      confirmLabel: "Undo import",
      tone: "danger",
    });
    if (!ok) return null;
    try {
      const result = (await undo({ importId: record._id as Id<"bankStatementImports"> })) as { job: RuleJob };
      if (result.job.status === "done") toast.success(`Removed ${pluralize(result.job.changed, "transaction")} from ${record.fileName}`);
      else if (result.job.status === "blocked") toast.warn("Nothing was removed", "Some lines can't be removed yet. The import history lists them.");
      return result.job;
    } catch (error) {
      toast.error("Could not undo the import", error instanceof Error ? error.message : undefined);
      return null;
    }
  };
}

/**
 * After a statement import: lead into the work ("Review the 42 new lines",
 * "Categorise the 17 left"), and Undo import.
 */
export function ImportResultActions({ result, fileName, onUndone, onNavigate }: {
  result: StatementImportResult;
  fileName: string;
  onUndone?: () => void;
  /** Called when a link to the lines is followed (the import drawer closes). */
  onNavigate?: () => void;
}) {
  const undoImport = useUndoImport();
  const [job, setJob] = useState<RuleJob | null>(null);
  const left = result.uncategorized ?? Math.max(0, result.inserted - result.categorized);
  if (result.inserted === 0) return null;
  return (
    <div className="import-next">
      <div className="import-next__actions">
        <Link className="btn btn--sm btn--accent" to={importLinesHref(result.importId)} onClick={onNavigate}>
          <ListChecks size={12} aria-hidden="true" /> Review the {pluralize(result.inserted, "new line")}
        </Link>
        {left > 0 && (
          <Link className="btn btn--sm" to={importLinesHref(result.importId, { uncategorisedOnly: true })} onClick={onNavigate}>
            Categorise the {count(left)} left
          </Link>
        )}
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          disabled={job?.status === "running" || job?.status === "done"}
          onClick={async () => {
            const next = await undoImport({ _id: result.importId, fileName, inserted: result.inserted });
            if (next) setJob(next);
            if (next?.status === "done") onUndone?.();
          }}
        >
          <Undo2 size={12} aria-hidden="true" /> Undo import
        </button>
      </div>
      {result.suggested ? (
        <p className="import-next__note">
          <Sparkles size={12} aria-hidden="true" /> {pluralize(result.suggested, "line")} {result.suggested === 1 ? "has" : "have"} a suggested category from earlier transactions with the same payee. Accept them in the Category column.
        </p>
      ) : null}
      {job && job.status !== "done" && <LiveJob jobId={job._id} initial={job} />}
    </div>
  );
}

/** A job that keeps updating (its progress, or why it stopped). */
function LiveJob({ jobId, initial }: { jobId: string; initial: RuleJob }) {
  const live = useQuery(api.transactionRules.job, { jobId: jobId as Id<"transactionBatchJobs"> }) as RuleJob | null | undefined;
  return <RuleJobCard job={live ?? initial} />;
}

const count = (n: number) => new Intl.NumberFormat("en-CA").format(n);

/**
 * "Recent statement imports" for one account (or the workspace): who
 * imported what and when, the lines it added, links to them, and Undo
 * import, with the undo's progress or the lines that block it.
 */
export function StatementImportHistory({ societyId, accountId, canWrite, limit = 8 }: { societyId: string; accountId?: string; canWrite: boolean; limit?: number }) {
  const rows = useQuery(api.bankImports.recentImports, { societyId: societyId as Id<"societies">, ...(accountId ? { accountId: accountId as Id<"financialAccounts"> } : {}), limit }) as StatementImportRecord[] | undefined;
  const undoImport = useUndoImport();
  if (rows === undefined) return <p className="muted" role="status">Loading recent imports…</p>;
  if (rows.length === 0) {
    return (
      <p className="muted import-history__empty">
        <FileUp size={12} aria-hidden="true" /> No statements imported yet. Imported files are listed here, and can be undone.
      </p>
    );
  }
  return (
    <ul className="import-history" aria-label="Recent statement imports">
      {rows.map((row) => {
        const job = row.undoJob;
        const undone = Boolean(row.undoneAtISO);
        return (
          <li key={row._id} className="import-history__row">
            <div className="import-history__main">
              <span className="import-history__name">{row.fileName}</span>
              <span className="muted import-history__meta">
                {formatDate(row.createdAtISO.slice(0, 10))}
                {row.importedByName ? ` · ${row.importedByName}` : ""} · {pluralize(row.inserted, "line")}
                {undone ? ` · undone${row.undoneByName ? ` by ${row.undoneByName}` : ""}` : ""}
              </span>
            </div>
            <div className="import-history__actions">
              {!undone && row.inserted > 0 && (
                <Link className="btn btn--sm btn--ghost" to={importLinesHref(row._id)}>View lines</Link>
              )}
              {canWrite && !undone && row.inserted > 0 && job?.status !== "running" && (
                <button type="button" className="btn btn--sm" onClick={() => void undoImport(row)}>
                  <Undo2 size={12} aria-hidden="true" /> Undo import
                </button>
              )}
            </div>
            {job && (job.status === "running" || job.status === "blocked" || job.status === "failed") && !undone && (
              <div className="import-history__job"><RuleJobCard job={job} /></div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * "From april.csv ×" above the transactions table while it is filtered to one
 * import (`?import=`); × clears it. Renders nothing otherwise.
 */
export function ImportFilterChip({ societyId }: { societyId: string }) {
  const [params, setParams] = useSearchParams();
  const importId = params.get("import");
  const rows = useQuery(api.bankImports.recentImports, importId ? { societyId: societyId as Id<"societies">, limit: 100 } : "skip") as StatementImportRecord[] | undefined;
  if (!importId) return null;
  const record = rows?.find((row) => row._id === importId);
  return (
    <div className="import-filter-chip" role="status">
      <FileUp size={12} aria-hidden="true" />
      <span>
        Lines from {record ? <strong>{record.fileName}</strong> : "one import"}
        {record ? <span className="muted"> · {formatDate(record.createdAtISO.slice(0, 10))}</span> : null}
      </span>
      <button
        type="button"
        className="btn btn--ghost btn--sm btn--icon import-filter-chip__clear"
        aria-label="Show all transactions"
        onClick={() => {
          const next = new URLSearchParams(params);
          next.delete("import");
          setParams(next, { replace: true });
        }}
      >
        <X size={12} aria-hidden="true" />
      </button>
    </div>
  );
}
