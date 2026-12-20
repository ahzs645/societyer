import { useEffect, useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { Link } from "react-router-dom";
import { Plus, Trash2, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Banner } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { Toggle } from "../../../components/Controls";
import { useConfirm } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { centsToDollarInput } from "../../../lib/format";
import { formatMoney, parseMoneyInput } from "../../../lib/money";
import {
  APPROVER_ROLES,
  appliesToNoun,
  approvalRuleWarnings,
  capacityAmong,
  describeApprovalRule,
  hasPayeeCondition,
  hasRequiredFrom,
  normalizeAppliesTo,
  PAYMENT_RELEASES_NOTE,
  payeeKey,
  validateApprovalRules,
  type ApprovalAppliesTo,
  type ApprovalRule,
} from "../../../../shared/expenseApprovals";
import { RulesChangeControl } from "./RulesChangeControl";
import type { ApprovalQueue } from "./types";

type RuleDraft = {
  key: string;
  minAmount: string;
  requiredApprovals: number;
  approverRoles: string[];
  approverUserIds: string[];
  blockSelfApproval: boolean;
  enabled: boolean;
  label?: string;
  appliesTo: ApprovalAppliesTo;
  groupRoles: string[];
  groupOfficerTitles: string[];
  groupUserIds: string[];
  payeeNames: string[];
  payeeIds: string[];
  payeeInput: string;
};

const APPLIES_TO_OPTIONS: { value: ApprovalAppliesTo; label: string }[] = [
  { value: "all", label: "Claims, bills and payments" },
  { value: "claims", label: "Expense claims" },
  { value: "bills", label: "Bills" },
  { value: "payments", label: "Payment releases" },
];

let nextKey = 1;
const toDraft = (rule: ApprovalRule): RuleDraft => ({
  key: `r${nextKey++}`,
  minAmount: centsToDollarInput(rule.minAmountCents),
  requiredApprovals: rule.requiredApprovals,
  approverRoles: rule.approverRoles ?? [],
  approverUserIds: rule.approverUserIds ?? [],
  blockSelfApproval: rule.blockSelfApproval !== false,
  enabled: rule.enabled !== false,
  label: rule.label,
  appliesTo: normalizeAppliesTo(rule.appliesTo),
  groupRoles: rule.requiredFrom?.roles ?? [],
  groupOfficerTitles: rule.requiredFrom?.officerTitles ?? [],
  groupUserIds: rule.requiredFrom?.userIds ?? [],
  payeeNames: rule.payee?.names ?? [],
  payeeIds: rule.payee?.ids ?? [],
  payeeInput: "",
});
const toRule = (draft: RuleDraft): ApprovalRule => {
  const rule: ApprovalRule = {
    minAmountCents: Math.abs(parseMoneyInput(draft.minAmount) ?? Number.NaN),
    requiredApprovals: draft.requiredApprovals,
    approverRoles: draft.approverRoles,
    approverUserIds: draft.approverUserIds,
    blockSelfApproval: draft.blockSelfApproval,
    enabled: draft.enabled,
    label: draft.label,
  };
  if (draft.appliesTo !== "all") rule.appliesTo = draft.appliesTo;
  const requiredFrom = { roles: draft.groupRoles, officerTitles: draft.groupOfficerTitles, userIds: draft.groupUserIds };
  if (hasRequiredFrom({ requiredFrom })) rule.requiredFrom = requiredFrom;
  const payee = { ids: draft.payeeIds, names: draft.payeeNames };
  if (hasPayeeCondition({ payee })) rule.payee = payee;
  return rule;
};

const describeTiers = (rules: ApprovalRule[]) =>
  rules.map((rule) => `${formatMoney(rule.minAmountCents)}+ → ${rule.requiredApprovals}`).join(", ");

/**
 * Ordered threshold rules for claims, bills and payment releases: "Bills of
 * $X or more need N approvals from …, including the Treasurer or President".
 */
export function ApprovalRulesEditor({ queue, societyId, canWrite }: { queue: ApprovalQueue; societyId: string; canWrite: boolean }) {
  const save = useMutation(api.expenseReports.saveApprovalRules);
  const confirm = useConfirm();
  const toast = useToast();
  const [drafts, setDrafts] = useState<RuleDraft[]>(() => queue.policy.rules.map(toDraft));
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const policyKey = JSON.stringify(queue.policy.rules);
  useEffect(() => {
    if (!dirty) setDrafts(queue.policy.rules.map(toDraft));
    // Only resync when the stored policy changes and there are no local edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policyKey]);

  const people = queue.approvers;
  const peopleNames = useMemo(() => Object.fromEntries(people.map((person) => [person._id, person.name])), [people]);
  const officerTitles = queue.policy.officerTitles ?? [];

  const sorted = useMemo(
    () => [...drafts].sort((a, b) => (parseMoneyInput(a.minAmount) ?? 0) - (parseMoneyInput(b.minAmount) ?? 0) || a.appliesTo.localeCompare(b.appliesTo)),
    [drafts],
  );
  // Soft overlap and duplicate-threshold warnings, live as the rules are edited.
  const warningsByKey = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const warning of approvalRuleWarnings(sorted.map(toRule))) {
      const key = sorted[warning.index]?.key;
      if (key) map.set(key, [...(map.get(key) ?? []), warning.message]);
    }
    return map;
  }, [sorted]);
  // While a change waits for a second approver the rules are read-only (the server refuses edits too).
  const pendingChange = queue.changeControl.pending;
  const editable = canWrite && !pendingChange;
  const needsSecondApprover = queue.changeControl.enabled;

  const update = (key: string, patch: Partial<RuleDraft>) => {
    setDirty(true);
    setDrafts((current) => current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));
  };
  const toggleIn = (list: string[], value: string) => (list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);

  const persist = async (rules: ApprovalRule[], message: string) => {
    try {
      const result: unknown = await save({
        societyId: societyId as Id<"societies">,
        rules: rules.map((rule) => ({
          minAmountCents: rule.minAmountCents,
          requiredApprovals: rule.requiredApprovals,
          approverRoles: rule.approverRoles,
          approverUserIds: rule.approverUserIds as Id<"users">[],
          blockSelfApproval: rule.blockSelfApproval,
          enabled: rule.enabled,
          label: rule.label,
          appliesTo: normalizeAppliesTo(rule.appliesTo),
          requiredFrom: rule.requiredFrom
            ? { roles: rule.requiredFrom.roles, officerTitles: rule.requiredFrom.officerTitles, userIds: rule.requiredFrom.userIds as Id<"users">[] }
            : null,
          payee: rule.payee ? { ids: rule.payee.ids, names: rule.payee.names } : null,
        })),
      });
      setDirty(false);
      setErrors([]);
      if (result && typeof result === "object" && (result as { pending?: boolean }).pending) {
        toast.info("Change sent for a second approval", "Another owner, admin or director must approve it before it takes effect.");
      } else {
        toast.success(message, "New approvals follow these rules; items already approved keep their approval.");
      }
    } catch (error: unknown) {
      toast.error("Could not save approval rules", error instanceof Error ? error.message : undefined);
    }
  };

  const onSave = async () => {
    const rules = drafts.map(toRule);
    const problems = validateApprovalRules(rules);
    setErrors(problems);
    if (problems.length) return;
    await persist(rules, "Approval rules saved");
  };

  const sourceNote =
    queue.policy.source === "signing_authority"
      ? "These thresholds come from the signing-authority tiers in your governance registers until you save your own."
      : queue.policy.source === "default"
        ? "These are the built-in defaults. Save to make them your own."
        : null;
  // With the default approver access, directors (read-only finance) can't
  // approve even when a rule names them; say so next to the rules.
  const financeWritersOnly = queue.approverAccess.value === "finance_writers";
  const directorIds = new Set(people.filter((person) => person.role === "Director").map((person) => person._id));
  const namesDirectors = financeWritersOnly && drafts.some((draft) => draft.approverRoles.includes("Director") || draft.approverUserIds.some((id) => directorIds.has(id)));
  const suggestedDiffers = queue.policy.signingAuthorityCount > 0 && describeTiers(queue.policy.suggested) !== describeTiers(queue.policy.rules);

  const addPayee = (draft: RuleDraft) => {
    const name = draft.payeeInput.trim();
    if (!name) return;
    // The same name as the rules compare it ("Coastal Hydro Inc." is "Coastal Hydro").
    if (draft.payeeNames.some((existing) => payeeKey(existing) === payeeKey(name))) {
      update(draft.key, { payeeInput: "" });
      return;
    }
    update(draft.key, { payeeNames: [...draft.payeeNames, name], payeeInput: "" });
  };

  return (
    <div className="approval-rules">
      <RulesChangeControl queue={queue} societyId={societyId} />
      {pendingChange && (
        <Banner tone="warn" title="This rule has a pending change">
          The rules below stay as they are until {pendingChange.isMine ? "another owner, admin or director" : "someone other than " + pendingChange.proposedByName} approves or declines the proposed change.
        </Banner>
      )}
      {queue.policy.signingAuthorityCount > 0 && (
        <Banner tone="info" title="Signing authority">
          Your <Link to="/app/governance-registers">governance registers</Link> record signing-authority tiers
          ({describeTiers(queue.policy.suggested)} approvals).{" "}
          {suggestedDiffers && editable && (
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => {
                setDirty(true);
                setDrafts(queue.policy.suggested.map(toDraft));
              }}
            >
              Use these thresholds
            </button>
          )}
        </Banner>
      )}
      {sourceNote && <p className="muted approval-rules__source">{sourceNote}</p>}

      <ol className="approval-rules__list">
        {sorted.map((draft, index) => {
          const rule = toRule(draft);
          const valid = Number.isFinite(rule.minAmountCents);
          const noun = appliesToNoun(draft.appliesTo);
          const capacity = valid ? capacityAmong(rule, people, queue.approverAccess.value) : null;
          const groupCount = draft.groupRoles.length + draft.groupOfficerTitles.length + draft.groupUserIds.length;
          const moreOpen = groupCount > 0 || draft.payeeNames.length > 0 || draft.payeeIds.length > 0;
          return (
            <li key={draft.key} className={`approval-rule${draft.enabled ? "" : " is-disabled"}`}>
              <div className="approval-rule__sentence">
                <Select<ApprovalAppliesTo>
                  size="sm"
                  className="approval-rule__scope"
                  aria-label={`Rule ${index + 1} applies to`}
                  value={draft.appliesTo}
                  disabled={!editable}
                  onChange={(value) => update(draft.key, { appliesTo: value })}
                  options={APPLIES_TO_OPTIONS}
                />
                <span>of</span>
                <input
                  className="input input--sm approval-rule__amount"
                  inputMode="decimal"
                  aria-label={`Rule ${index + 1} threshold`}
                  value={draft.minAmount}
                  disabled={!editable}
                  onChange={(event) => update(draft.key, { minAmount: event.target.value })}
                />
                <span>or more need</span>
                <Select
                  size="sm"
                  className="approval-rule__count"
                  aria-label={`Rule ${index + 1} approvals required`}
                  value={String(draft.requiredApprovals)}
                  disabled={!editable}
                  onChange={(value) => update(draft.key, { requiredApprovals: Number(value) })}
                  options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))}
                />
                <span>approval{draft.requiredApprovals === 1 ? "" : "s"} from</span>
              </div>
              {draft.appliesTo === "payments" && (
                <p className="muted approval-rule__scope-note">{PAYMENT_RELEASES_NOTE}</p>
              )}
              <div className="approval-rule__who" role="group" aria-label={`Rule ${index + 1} approvers`}>
                {APPROVER_ROLES.map((role) => (
                  <button
                    key={role}
                    type="button"
                    className={`chip chip--regular chip--sm chip--interactive approval-rule__chip${draft.approverRoles.includes(role) ? " is-selected" : ""}`}
                    aria-pressed={draft.approverRoles.includes(role)}
                    disabled={!editable}
                    onClick={() => update(draft.key, { approverRoles: toggleIn(draft.approverRoles, role) })}
                  >
                    {role}s
                  </button>
                ))}
                {people.map((person) => (
                  <button
                    key={person._id}
                    type="button"
                    className={`chip chip--regular chip--sm chip--interactive approval-rule__chip${draft.approverUserIds.includes(person._id) ? " is-selected" : ""}`}
                    aria-pressed={draft.approverUserIds.includes(person._id)}
                    disabled={!editable}
                    onClick={() => update(draft.key, { approverUserIds: toggleIn(draft.approverUserIds, person._id) })}
                  >
                    {person.name}
                  </button>
                ))}
                {draft.approverRoles.length === 0 && draft.approverUserIds.length === 0 && (
                  <span className="muted approval-rule__any">
                    {financeWritersOnly ? "Any owner, admin or treasurer (finance approval access)" : "Any owner, admin, director or treasurer"}
                  </span>
                )}
              </div>

              <details className="approval-rule__more" open={moreOpen || undefined}>
                <summary>
                  More conditions
                  {groupCount > 0 && <span className="muted"> · one approval from a chosen group</span>}
                  {draft.payeeNames.length > 0 && <span className="muted"> · {draft.payeeNames.length === 1 ? "one payee" : `${draft.payeeNames.length} payees`}</span>}
                </summary>
                <div className="approval-rule__condition">
                  <p className="approval-rule__condition-label">At least one approval must come from</p>
                  {officerTitles.length > 0 && (
                    <div className="approval-rule__who" role="group" aria-label={`Rule ${index + 1}: officer positions`}>
                      <span className="muted approval-rule__group-label">Officers</span>
                      {officerTitles.map((title) => (
                        <button
                          key={title}
                          type="button"
                          className={`chip chip--regular chip--sm chip--interactive approval-rule__chip${draft.groupOfficerTitles.includes(title) ? " is-selected" : ""}`}
                          aria-pressed={draft.groupOfficerTitles.includes(title)}
                          disabled={!editable}
                          onClick={() => update(draft.key, { groupOfficerTitles: toggleIn(draft.groupOfficerTitles, title) })}
                        >
                          {title}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="approval-rule__who" role="group" aria-label={`Rule ${index + 1}: workspace roles`}>
                    <span className="muted approval-rule__group-label">Roles</span>
                    {APPROVER_ROLES.map((role) => (
                      <button
                        key={role}
                        type="button"
                        className={`chip chip--regular chip--sm chip--interactive approval-rule__chip${draft.groupRoles.includes(role) ? " is-selected" : ""}`}
                        aria-pressed={draft.groupRoles.includes(role)}
                        disabled={!editable}
                        onClick={() => update(draft.key, { groupRoles: toggleIn(draft.groupRoles, role) })}
                      >
                        {role}
                      </button>
                    ))}
                  </div>
                  {people.length > 0 && (
                    <div className="approval-rule__who" role="group" aria-label={`Rule ${index + 1}: people`}>
                      <span className="muted approval-rule__group-label">People</span>
                      {people.map((person) => (
                        <button
                          key={person._id}
                          type="button"
                          className={`chip chip--regular chip--sm chip--interactive approval-rule__chip${draft.groupUserIds.includes(person._id) ? " is-selected" : ""}`}
                          aria-pressed={draft.groupUserIds.includes(person._id)}
                          disabled={!editable}
                          onClick={() => update(draft.key, { groupUserIds: toggleIn(draft.groupUserIds, person._id) })}
                        >
                          {person.name}
                        </button>
                      ))}
                    </div>
                  )}
                  {groupCount === 0 && <p className="muted approval-rule__any">Any approver counts. Choose officers, roles or people to require one of them.</p>}
                  {officerTitles.length === 0 && (
                    <p className="muted approval-rule__any">
                      Officer positions come from the directors and officers in your <Link to="/app/governance-registers">governance registers</Link>.
                    </p>
                  )}
                </div>
                <div className="approval-rule__condition">
                  <label className="approval-rule__condition-label" htmlFor={`${draft.key}-payee`}>Only for these payees</label>
                  <div className="approval-rule__payee-entry">
                    <input
                      id={`${draft.key}-payee`}
                      className="input input--sm"
                      list={`${draft.key}-payees`}
                      placeholder="Vendor, payee or claimant name"
                      value={draft.payeeInput}
                      disabled={!editable}
                      onChange={(event) => update(draft.key, { payeeInput: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          addPayee(draft);
                        }
                      }}
                    />
                    <datalist id={`${draft.key}-payees`}>
                      {queue.payeeSuggestions.map((name) => <option key={name} value={name} />)}
                    </datalist>
                    <button type="button" className="btn btn--sm" disabled={!editable || !draft.payeeInput.trim()} onClick={() => addPayee(draft)}>
                      Add
                    </button>
                  </div>
                  {draft.payeeNames.length > 0 ? (
                    <div className="approval-rule__who">
                      {draft.payeeNames.map((name) => (
                        <span key={name} className="chip chip--regular chip--sm approval-rule__payee">
                          {name}
                          <button
                            type="button"
                            className="btn btn--icon btn--ghost btn--sm"
                            aria-label={`Remove ${name}`}
                            disabled={!editable}
                            onClick={() => update(draft.key, { payeeNames: draft.payeeNames.filter((item) => item !== name) })}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="muted approval-rule__any">Applies to every payee. Name payees to give them their own rule.</p>
                  )}
                </div>
              </details>

              {valid && <p className="approval-rule__summary">{describeApprovalRule(rule, peopleNames)}.</p>}
              {capacity && capacity.level !== "ok" && capacity.message && draft.enabled && (
                <p className={`approval-rule__capacity is-${capacity.level}`} role="note">{capacity.message}</p>
              )}
              {(warningsByKey.get(draft.key) ?? []).map((message) => (
                <p key={message} className="approval-rule__warning" role="note">{message}</p>
              ))}
              <div className="approval-rule__options">
                <label className="approval-rule__check">
                  <input type="checkbox" checked={draft.blockSelfApproval} disabled={!editable} onChange={(event) => update(draft.key, { blockSelfApproval: event.target.checked })} />
                  {noun.enteredBy.charAt(0).toUpperCase() + noun.enteredBy.slice(1)} can&apos;t approve
                </label>
                <Toggle size="sm" checked={draft.enabled} disabled={!editable} onChange={(enabled) => update(draft.key, { enabled })} label="On" />
                <button
                  type="button"
                  className="btn btn--ghost btn--sm btn--icon"
                  aria-label={`Remove rule ${index + 1}`}
                  disabled={!editable || drafts.length === 1}
                  onClick={() => {
                    setDirty(true);
                    setDrafts((current) => current.filter((item) => item.key !== draft.key));
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </li>
          );
        })}
      </ol>

      {namesDirectors && (
        <p className="muted approval-rules__note">
          Directors named here can approve only when “Who can approve” is set to anyone named in an approval rule.
        </p>
      )}

      {errors.length > 0 && (
        <div className="rule-editor__errors" role="alert">
          {errors.map((error) => <div key={error}>{error}</div>)}
        </div>
      )}

      <div className="approval-rules__footer">
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          disabled={!editable || drafts.length >= 12}
          onClick={() => {
            setDirty(true);
            const top = Math.max(0, ...drafts.map((draft) => parseMoneyInput(draft.minAmount) ?? 0));
            setDrafts((current) => [
              ...current,
              toDraft({ minAmountCents: top ? top * 2 : 100_000, requiredApprovals: 2, approverRoles: [], approverUserIds: [], blockSelfApproval: true, enabled: true }),
            ]);
          }}
        >
          <Plus size={12} aria-hidden="true" /> Add rule
        </button>
        <span className="approval-rules__spacer" />
        {queue.policy.source === "configured" && (
          <button
            type="button"
            className="btn btn--sm"
            disabled={!editable}
            onClick={async () => {
              const ok = await confirm({
                title: "Restore default approval rules?",
                message: queue.policy.signingAuthorityCount > 0
                  ? "Thresholds will follow the signing-authority tiers in your governance registers."
                  : "Claims, bills and payments of $0 or more need 1 approval; $5,000 or more need 2.",
                confirmLabel: "Restore defaults",
              });
              if (ok) await persist([], "Default approval rules restored");
            }}
          >
            Restore defaults
          </button>
        )}
        {dirty && (
          <button type="button" className="btn btn--sm" onClick={() => { setDirty(false); setErrors([]); setDrafts(queue.policy.rules.map(toDraft)); }}>
            Discard changes
          </button>
        )}
        <button type="button" className="btn btn--accent btn--sm" disabled={!editable || !dirty} onClick={() => void onSave()}>
          {needsSecondApprover ? "Propose change" : "Save rules"}
        </button>
      </div>
      {!canWrite && <p className="muted">Only owners, admins and treasurers can change approval rules.</p>}
    </div>
  );
}
