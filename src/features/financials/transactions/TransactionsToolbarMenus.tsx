import { useState, type ComponentProps } from "react";
import { useMutation, useQuery } from "convex/react";
import { History, Sparkles, Undo2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { MenuItem } from "../../../components/Menu";
import { Drawer } from "../../../components/ui";
import { useToast } from "../../../components/Toast";
import { formatDate } from "../../../lib/format";
import { StatementImportHistory, useUndoImport, type StatementImportRecord } from "../dataImports/ImportHistory";
import { TransactionRulesBar, useApplyRules } from "../rules/TransactionRulesBar";
import { useReloadTransactionsAfterJobs, useTrackRuleJob } from "../rules/ruleJobs";
import { TransactionsToolbarActions, useDismissedNotice } from "./TransactionsToolbar";

type ToolbarProps = ComponentProps<typeof TransactionsToolbarActions>;

/**
 * The transactions toolbar's actions with the rules and import tools added:
 * "Undo the last import" and "Recent imports" under Import; "Apply rules"
 * and "Suggest categories" under "…". Mount inside the page's
 * RuleJobsProvider, so the runs these start keep their progress toast (and
 * keep moving on the local runtimes) while the page is open. Also reloads the
 * table when any such run finishes.
 */
export function TransactionsToolbarMenus({
  societyId,
  ...props
}: Omit<ToolbarProps, "onApplyRules" | "rulesPending" | "importItems" | "moreItems"> & { societyId: string }) {
  const { canWrite } = props;
  const toast = useToast();
  const track = useTrackRuleJob();
  const rules = useApplyRules(societyId);
  const startSuggestions = useMutation(api.transactionRules.startSuggestions);
  const undoImport = useUndoImport();
  const [historyOpen, setHistoryOpen] = useState(false);
  const latest = useQuery(api.bankImports.recentImports, { societyId: societyId as Id<"societies">, limit: 1 }) as StatementImportRecord[] | undefined;
  const lastImport = latest?.[0];
  const undoable = lastImport && !lastImport.undoneAtISO && lastImport.inserted > 0 && lastImport.undoJob?.status !== "running" ? lastImport : undefined;
  useReloadTransactionsAfterJobs(societyId);

  const suggest = async () => {
    try {
      const result = (await startSuggestions({ societyId: societyId as Id<"societies"> })) as { job: { _id: string } };
      track(result.job._id);
    } catch (error) {
      toast.error("Could not suggest categories", error instanceof Error ? error.message : undefined);
    }
  };

  const importItems: MenuItem[] = [
    ...(canWrite && undoable
      ? [{
          id: "undo-import",
          label: "Undo the last import",
          hint: `${undoable.fileName} · ${formatDate(undoable.createdAtISO.slice(0, 10))}`,
          icon: <Undo2 size={14} />,
          onSelect: () => {
            void undoImport(undoable).then((job) => {
              if (job?.status === "running") track(job._id);
            });
          },
        }]
      : []),
    { id: "import-history", label: "Recent imports", hint: "See, open or undo a statement import", icon: <History size={14} />, onSelect: () => setHistoryOpen(true) },
  ];
  const moreItems: MenuItem[] = canWrite
    ? [{ id: "suggest", label: "Suggest categories", hint: "For uncategorized lines, from the account each payee usually goes to", icon: <Sparkles size={14} />, onSelect: () => void suggest() }]
    : [];

  return (
    <>
      <TransactionsToolbarActions
        {...props}
        onApplyRules={rules.activeRules > 0 ? () => void rules.apply() : undefined}
        rulesPending={rules.busy ? 0 : rules.pending}
        importItems={importItems}
        moreItems={moreItems}
      />
      <Drawer open={historyOpen} onClose={() => setHistoryOpen(false)} title="Recent statement imports">
        {/* "View lines" filters the table behind the drawer, so following it closes the drawer. */}
        <div onClickCapture={(event) => { if (event.target instanceof Element && event.target.closest("a")) setHistoryOpen(false); }}>
          <p className="muted">Each statement you imported, the lines it added and who imported it. Undo an import to remove its lines.</p>
          {historyOpen && <StatementImportHistory societyId={societyId} canWrite={canWrite} limit={20} />}
        </div>
      </Drawer>
    </>
  );
}

/**
 * "11 uncategorized match your rules · Apply rules" for the tab row: put
 * away for the session with its ×, back when the number changes.
 */
export function RulesPendingNotice({ societyId, pending }: { societyId: string; pending: number }) {
  const [dismissed, dismiss] = useDismissedNotice(`rules-pending:${societyId}`, String(pending));
  if (dismissed || pending <= 0) return null;
  return <TransactionRulesBar societyId={societyId} compact onDismiss={dismiss} />;
}
