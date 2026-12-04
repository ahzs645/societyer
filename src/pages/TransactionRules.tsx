import { useEffect, useMemo, useState, type DragEvent, type KeyboardEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpToLine, GripVertical, Layers, ListPlus, MoreHorizontal, Pencil, Plus, Sparkles, Trash2, Wand2, Zap } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../convex/_generated/dataModel";
import { RuleJobCard, RuleJobsProvider, useRecentRuleJobs, useTrackRuleJob } from "../features/financials/rules/ruleJobs";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, EmptyState } from "../components/ui";
import { Toggle } from "../components/Controls";
import { Menu } from "../components/Menu";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { formatMoney } from "../lib/money";
import { formatDate, pluralize, relative } from "../lib/format";
import {
  addPayeesToConditions,
  coverageMessage,
  describeActions,
  describeCondition,
  ruleToExtendForSuggestion,
  type StarterRuleSuggestion,
} from "../../shared/transactionRules";
import { RuleEditorDrawer } from "../features/financials/rules/RuleEditorDrawer";
import { conditionToDraft, draftFromRule, emptyRuleDraft, type RuleEditorDraft } from "../features/financials/rules/ruleDraft";
import type { ApplyRulesResult, RuleRow, RulesWorkspace } from "../features/financials/rules/types";
import { useUndoRuleBatch } from "../features/financials/rules/useUndoRuleBatch";
import { PayeeNamesSection } from "../features/financials/transactions/PayeeNamesSection";
import { FinancialsNav } from "../features/financials/components/FinancialsNav";

/**
 * Transaction categorisation rules: an ordered list ("If … then …") applied
 * on bank imports and on demand. Rules higher in the list win.
 */
export function TransactionRulesPage() {
  const society = useSociety();
  // Rule runs report progress (and offer Undo) in a toast that follows their batches.
  return (
    <RuleJobsProvider societyId={society?._id}>
      <TransactionRulesBody />
    </RuleJobsProvider>
  );
}

/** How long a finished job stays on the page (it is also dismissable). */
const RECENT_JOB_MS = 15 * 60 * 1000;

function TransactionRulesBody() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const workspace = useQuery(api.transactionRules.workspace, society ? { societyId: society._id } : "skip") as RulesWorkspace | undefined;
  const recentJobs = useRecentRuleJobs(society?._id, 3);
  const undoRun = useMutation(api.transactionRules.undoBatch);
  const startSuggestions = useMutation(api.transactionRules.startSuggestions);
  const trackJob = useTrackRuleJob();
  const [dismissedJobs, setDismissedJobs] = useState<string[]>([]);
  const [now] = useState(() => Date.now());
  const reorder = useMutation(api.transactionRules.reorder);
  const setEnabled = useMutation(api.transactionRules.setEnabled);
  const removeRule = useMutation(api.transactionRules.remove);
  const applyRules = useMutation(api.transactionRules.applyToUncategorized);
  const confirm = useConfirm();
  const toast = useToast();
  const undoToast = useUndoRuleBatch(society?._id);
  const [searchParams, setSearchParams] = useSearchParams();
  const [editing, setEditing] = useState<RuleEditorDraft | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const rules = useMemo(() => {
    const list = workspace?.rules ?? [];
    if (!order) return list;
    const byId = new Map(list.map((rule) => [rule._id, rule]));
    const ordered = order.map((id) => byId.get(id)).filter(Boolean) as RuleRow[];
    return ordered.length === list.length ? ordered : list;
  }, [workspace?.rules, order]);

  // Deep link from a transaction's provenance popover: ?rule=<id> opens the editor.
  const ruleParam = searchParams.get("rule");
  useEffect(() => {
    if (!ruleParam || !workspace) return;
    const rule = workspace.rules.find((row) => row._id === ruleParam);
    if (rule) setEditing(draftFromRule(rule));
    const next = new URLSearchParams(searchParams);
    next.delete("rule");
    setSearchParams(next, { replace: true });
  }, [ruleParam, workspace, searchParams, setSearchParams]);

  // "New transaction rule" from the command palette: ?intent=new opens a blank editor.
  const intentParam = searchParams.get("intent");
  useEffect(() => {
    if (intentParam !== "new" || !workspace) return;
    if (canWrite) setEditing(emptyRuleDraft());
    const next = new URLSearchParams(searchParams);
    next.delete("intent");
    setSearchParams(next, { replace: true });
  }, [intentParam, workspace, canWrite, searchParams, setSearchParams]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const accountName = (id: string) => workspace?.accounts.find((account) => account._id === id)?.name;
  const fundName = (id: string) => {
    const archived = workspace?.archivedFunds?.find((fund) => fund._id === id);
    return workspace?.fundRestrictions.find((fund) => fund._id === id)?.name ?? (archived ? `${archived.name} (archived)` : undefined);
  };

  const commitOrder = async (ids: string[], movedName: string) => {
    setOrder(ids);
    const position = ids.findIndex((id) => rules.find((rule) => rule._id === id)?.name === movedName) + 1;
    setAnnouncement(`${movedName} moved to position ${position} of ${ids.length}.`);
    try {
      await reorder({ societyId: society._id, orderedIds: ids as any });
    } catch (error: any) {
      toast.error("Could not reorder rules", error?.message);
    } finally {
      setOrder(null);
    }
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const ids = rules.map((rule) => rule._id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    void commitOrder(ids, rules[index].name);
    // Keep keyboard focus on the moved rule's handle.
    window.requestAnimationFrame(() => document.getElementById(`rule-handle-${moved}`)?.focus());
  };

  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowUp") { event.preventDefault(); move(index, -1); }
    if (event.key === "ArrowDown") { event.preventDefault(); move(index, 1); }
  };

  const onDrop = (event: DragEvent<HTMLLIElement>, index: number) => {
    event.preventDefault();
    if (!dragId) return;
    const from = rules.findIndex((rule) => rule._id === dragId);
    setDragId(null);
    if (from < 0 || from === index) return;
    const ids = rules.map((rule) => rule._id);
    const [moved] = ids.splice(from, 1);
    ids.splice(index, 0, moved);
    void commitOrder(ids, rules[from].name);
  };

  const applyAll = async () => {
    if (!workspace) return;
    const invalid = workspace.invalidRuleCount ?? 0;
    const sampled = Boolean(workspace.sample?.sampled);
    const ok = await confirm({
      title: sampled ? "Apply rules to uncategorized transactions?" : `Apply rules to ${pluralize(workspace.pendingMatches, "transaction")}?`,
      message: `Uncategorized transactions that match a rule get that rule's ledger account and actions.${invalid ? ` ${pluralize(invalid, "rule")} that ${invalid === 1 ? "needs" : "need"} attention will be skipped.` : ""} Large books are done in batches; you can keep working, and undo the whole run after.`,
      confirmLabel: "Apply rules",
    });
    if (!ok) return;
    try {
      undoToast((await applyRules({ societyId: society._id })) as ApplyRulesResult);
    } catch (error: any) {
      toast.error("Could not apply rules", error?.message);
    }
  };

  // The name is left blank so it's generated ("Fieldhouse Registrations → Program fees").
  const fromSuggestion = (suggestion: StarterRuleSuggestion) => {
    const draft = emptyRuleDraft();
    draft.conditions = [conditionToDraft(suggestion.condition)];
    draft.category = suggestion.suggestedCategory ?? "";
    setEditing(draft);
  };

  // Fold a suggestion's payees into a rule that already sets the same category.
  const addToRule = (suggestion: StarterRuleSuggestion, rule: RuleRow) => {
    const draft = draftFromRule(rule);
    draft.conditions = addPayeesToConditions(rule.conditions, suggestion.payees).map(conditionToDraft);
    setEditing(draft);
  };

  const tagName = (id: string) => workspace?.tags?.find((tag) => tag._id === id)?.name;
  const budgetName = (id: string) => workspace?.budgets?.find((budget) => budget._id === id)?.name;
  const summary = (rule: RuleRow) => describeActions(rule.actions, { accountName, fundName, tagName, budgetName });

  // The latest rule run or suggestion pass: its progress while it runs, then its result for a while.
  const shownJob = (recentJobs ?? []).find((job) =>
    job.kind !== "undo_import" &&
    job.kind !== "cite_documents" &&
    !dismissedJobs.includes(job._id) &&
    (job.status === "running" || Date.parse(job.finishedAtISO ?? job.heartbeatAtISO) > now - RECENT_JOB_MS));
  const undoJob = async (jobId: string) => {
    try {
      const result = (await undoRun({ societyId: society._id, jobId: jobId as Id<"transactionBatchJobs"> })) as ApplyRulesResult;
      trackJob(result.jobId);
    } catch (error) {
      toast.error("Could not undo", error instanceof Error ? error.message : undefined);
    }
  };
  const suggest = async () => {
    try {
      const result = (await startSuggestions({ societyId: society._id })) as { job: { _id: string } };
      trackJob(result.job._id);
    } catch (error) {
      toast.error("Could not suggest categories", error instanceof Error ? error.message : undefined);
    }
  };
  const positionOf = (ruleId: string) => rules.findIndex((rule) => rule._id === ruleId) + 1;

  // "Move above": place a rule just above the higher rule that takes most of its matches.
  const moveAbove = (index: number, targetId: string) => {
    const target = rules.findIndex((rule) => rule._id === targetId);
    if (target < 0 || target >= index) return;
    const ids = rules.map((rule) => rule._id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    void commitOrder(ids, rules[index].name);
  };

  const suggestions = workspace?.suggestions ?? [];

  return (
    <div className="page transaction-rules-page">
      <PageHeader
        title="Transaction rules"
        icon={<Zap size={16} />}
        iconColor="green"
        subtitle="Categorize recurring transactions automatically."
        info={
          <p>
            Rules run, top to bottom, on every bank CSV import and when you apply them to uncategorized
            transactions. The first rule that matches wins, so put specific rules above broad ones.
            Transactions a rule categorized show a bolt next to their category.
          </p>
        }
        actions={
          <>
            {(workspace?.rules.length ?? 0) > 0 && (
              <button
                className="btn-action"
                type="button"
                disabled={!canWrite || shownJob?.status === "running" || (!workspace?.pendingMatches && !workspace?.sample?.sampled)}
                onClick={() => void applyAll()}
              >
                <Wand2 size={12} aria-hidden="true" /> Apply to uncategorized{workspace?.pendingMatches && !workspace.sample?.sampled ? ` (${workspace.pendingMatches})` : ""}
              </button>
            )}
            <button className="btn-action btn-action--primary" type="button" disabled={!canWrite} onClick={() => setEditing(emptyRuleDraft())}>
              <Plus size={12} aria-hidden="true" /> New rule
            </button>
          </>
        }
      />
      <FinancialsNav current="rules" />

      {shownJob && (
        <RuleJobCard
          job={shownJob}
          onUndo={canWrite && shownJob.kind === "apply_rules" && shownJob.status === "done" && shownJob.changed > 0 && !shownJob.undoneByJobId ? () => void undoJob(shownJob._id) : undefined}
          onDismiss={() => setDismissedJobs((ids) => [...ids, shownJob._id])}
        />
      )}

      {workspace === undefined ? (
        <div className="card"><div className="card__body"><div className="record-table__loading">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="record-table__loading-row" />)}</div></div></div>
      ) : rules.length === 0 ? (
        <div className="card">
          <div className="card__body">
            <EmptyState
              icon={<Zap size={20} />}
              title="Categorize recurring transactions once"
              description="A rule reads like a sentence: if the payee contains “BC Hydro” and money goes out, set the category to Utilities. Rules run on every bank import and you can apply them to what's already here."
              action={
                <button className="btn btn--accent" type="button" disabled={!canWrite} onClick={() => setEditing(emptyRuleDraft())}>
                  <Plus size={12} aria-hidden="true" /> Create a rule
                </button>
              }
            />
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card__head">
            <div>
              <h2 className="card__title">Rules</h2>
              <span className="card__subtitle">
                {workspace.uncategorizedCount > 0
                  ? `${pluralize(workspace.uncategorizedCount, "uncategorized transaction")} · ${workspace.pendingMatches} match a rule`
                  : "Every transaction has a category."}
                {workspace.sample?.sampled && workspace.sample.since ? ` · counts cover transactions since ${formatDate(workspace.sample.since)}` : ""}
              </span>
              {(workspace.needsAccountCount ?? 0) > 0 && (
                <span className="card__subtitle rule-list__needs">
                  <AlertTriangle size={12} aria-hidden="true" /> {pluralize(workspace.needsAccountCount ?? 0, "rule")} still {workspace.needsAccountCount === 1 ? "sets a category that isn't" : "set categories that aren't"} a ledger account. {workspace.needsAccountCount === 1 ? "It keeps" : "They keep"} working until you choose the account.
                </span>
              )}
            </div>
          </div>
          <p className="sr-only" aria-live="polite">{announcement}</p>
          <ol className="rule-list" aria-label="Rules in priority order">
            {rules.map((rule, index) => {
              const problems = rule.problems ?? [];
              const overlap = coverageMessage(rule.coverage, positionOf);
              const needsAccount = rule.outcome?.kind === "needs_account" ? rule.outcome.text : null;
              return (
              <li
                key={rule._id}
                className={`rule-row${rule.enabled ? "" : " is-disabled"}${dragId === rule._id ? " is-dragging" : ""}`}
                draggable={canWrite}
                onDragStart={(event) => {
                  setDragId(rule._id);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", rule._id);
                }}
                onDragEnd={() => setDragId(null)}
                onDragOver={(event) => { if (dragId) event.preventDefault(); }}
                onDrop={(event) => onDrop(event, index)}
              >
                <button
                  id={`rule-handle-${rule._id}`}
                  type="button"
                  className="rule-row__handle"
                  aria-label={`Reorder ${rule.name}, position ${index + 1} of ${rules.length}. Use the up and down arrow keys.`}
                  disabled={!canWrite}
                  onKeyDown={(event) => onHandleKey(event, index)}
                >
                  <GripVertical size={14} aria-hidden="true" />
                  <span className="rule-row__priority">{index + 1}</span>
                </button>
                <div className="rule-row__main">
                <button type="button" className="rule-row__body" onClick={() => setEditing(draftFromRule(rule))}>
                  <span className="rule-row__name">{rule.name}</span>
                  <span className="rule-row__sentence">
                    <span className="rule-row__kw">If</span>{" "}
                    {rule.conditions.map((condition, i) => (
                      <span key={i}>
                        {i > 0 && <span className="rule-row__kw"> and </span>}
                        {describeCondition(condition, { accountName, formatCents: (cents) => formatMoney(cents) })}
                      </span>
                    ))}{" "}
                    <span className="rule-row__kw">then</span> {summary(rule) || "nothing"}
                  </span>
                  <span className="rule-row__meta">
                    {pluralize(rule.matchCount, "matching transaction")}
                    {rule.pendingCount > 0 && <> · <strong>{rule.pendingCount} to apply</strong></>}
                    {rule.lastAppliedAtISO && <> · last applied {relative(rule.lastAppliedAtISO)}</>}
                  </span>
                </button>
                {(problems.length > 0 || overlap || needsAccount) && (
                  <div className="rule-row__flags">
                    {problems.length > 0 && (
                      <Badge tone="danger">
                        <AlertTriangle size={12} aria-hidden="true" /> Needs attention: {problems[0]}
                      </Badge>
                    )}
                    {needsAccount && (
                      <Badge tone="warn">
                        <AlertTriangle size={12} aria-hidden="true" /> Needs an account: sets “{needsAccount}”
                      </Badge>
                    )}
                    {overlap && (
                      <Badge tone={overlap.neverApplies ? "warn" : "info"}>
                        <Layers size={12} aria-hidden="true" /> {overlap.text}
                      </Badge>
                    )}
                    {overlap && canWrite && (
                      <button type="button" className="btn btn--ghost btn--sm rule-row__flag-action" onClick={() => moveAbove(index, overlap.topRuleId)}>
                        <ArrowUpToLine size={12} aria-hidden="true" /> Move above rule {positionOf(overlap.topRuleId)}
                      </button>
                    )}
                    <button type="button" className="btn btn--ghost btn--sm rule-row__flag-action" onClick={() => setEditing(draftFromRule(rule))}>
                      <Pencil size={12} aria-hidden="true" /> Edit
                    </button>
                  </div>
                )}
                </div>
                <div className="rule-row__controls">
                  <Toggle
                    size="sm"
                    checked={rule.enabled}
                    disabled={!canWrite}
                    onChange={async (enabled) => {
                      try {
                        await setEnabled({ id: rule._id as any, enabled });
                        toast.success(enabled ? `${rule.name} is on` : `${rule.name} is off`);
                      } catch (error: any) {
                        toast.error("Could not update the rule", error?.message);
                      }
                    }}
                  />
                  <Menu
                    align="right"
                    trigger={
                      <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label={`Actions for ${rule.name}`}>
                        <MoreHorizontal size={14} />
                      </button>
                    }
                    sections={[{ id: "rule", items: [
                      { id: "edit", label: "Edit", icon: <Pencil size={14} />, onSelect: () => setEditing(draftFromRule(rule)) },
                      { id: "up", label: "Move up", icon: <ArrowUp size={14} />, disabled: !canWrite || index === 0, onSelect: () => move(index, -1) },
                      { id: "down", label: "Move down", icon: <ArrowDown size={14} />, disabled: !canWrite || index === rules.length - 1, onSelect: () => move(index, 1) },
                      {
                        id: "apply",
                        label: rule.pendingCount ? `Apply to ${rule.pendingCount} uncategorized` : "Nothing to apply",
                        icon: <Wand2 size={14} />,
                        disabled: !canWrite || !rule.enabled || rule.pendingCount === 0 || problems.length > 0,
                        onSelect: async () => {
                          try {
                            undoToast((await applyRules({ societyId: society._id, ruleId: rule._id as any })) as ApplyRulesResult);
                          } catch (error: any) {
                            toast.error("Could not apply the rule", error?.message);
                          }
                        },
                      },
                      {
                        id: "delete",
                        label: "Delete",
                        icon: <Trash2 size={14} />,
                        destructive: true,
                        disabled: !canWrite,
                        onSelect: async () => {
                          const ok = await confirm({
                            title: `Delete “${rule.name}”?`,
                            message: "Transactions it already categorized keep their category.",
                            confirmLabel: "Delete rule",
                            tone: "danger",
                          });
                          if (!ok) return;
                          await removeRule({ id: rule._id as any });
                          toast.success("Rule deleted");
                        },
                      },
                    ] }]}
                  />
                </div>
              </li>
              );
            })}
          </ol>
        </div>
      )}

      {workspace && suggestions.length > 0 && (
        <section className="card rule-suggestions" aria-labelledby="rule-suggestions-title">
          <div className="card__head">
            <div>
              <h2 className="card__title" id="rule-suggestions-title">Suggested rules</h2>
              <span className="card__subtitle">Frequent payees that no rule covers yet.</span>
            </div>
          </div>
          <div className="card__body rule-suggestions__grid">
            {suggestions.map((suggestion) => {
              const extend = ruleToExtendForSuggestion(rules, suggestion);
              return (
                <div key={suggestion.key} className="rule-suggestion">
                  <div className="rule-suggestion__title">{suggestion.label}</div>
                  <div className="rule-suggestion__meta">
                    {pluralize(suggestion.count, "transaction")}
                    {suggestion.suggestedCategory ? ` · usually ${suggestion.suggestedCategory}` : ""}
                  </div>
                  <div className="rule-suggestion__actions">
                    {/* The count is on the line above; the button stays one line. */}
                    <button type="button" className="btn btn--sm" disabled={!canWrite} onClick={() => fromSuggestion(suggestion)} aria-label={`Create a rule from these ${suggestion.count} transactions`}>
                      Create rule
                    </button>
                    {extend && (
                      <button type="button" className="btn btn--sm btn--ghost" disabled={!canWrite} onClick={() => addToRule(suggestion, extend)}>
                        <ListPlus size={12} aria-hidden="true" /> Add to “{extend.name}”
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {workspace && (
        <section className="card rule-learned" aria-labelledby="rule-learned-title">
          <div className="card__head">
            <div>
              <h2 className="card__title" id="rule-learned-title">Suggested categories</h2>
              <span className="card__subtitle">
                When a new line has no rule, Societyer suggests the ledger account you used most for that payee. A suggestion only counts once someone accepts it in the transactions table.
              </span>
            </div>
            <button type="button" className="btn btn--sm" disabled={!canWrite || shownJob?.status === "running"} onClick={() => void suggest()}>
              <Sparkles size={12} aria-hidden="true" /> Suggest for existing lines
            </button>
          </div>
        </section>
      )}

      {workspace && <PayeeNamesSection societyId={society._id} />}
      {workspace && (
        <p className="muted rule-footnote">
          Rules apply to new bank lines on <Link to="/app/financials/transactions">CSV import</Link>. Editing a category by hand
          always wins over a rule.
        </p>
      )}

      {editing && workspace && (
        <RuleEditorDrawer
          open
          initial={editing}
          workspace={workspace}
          societyId={society._id}
          canWrite={canWrite}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

