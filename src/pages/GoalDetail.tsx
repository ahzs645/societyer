import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { useRecordQuery } from "../hooks/useRecordQuery";
import { api } from "@/lib/convexApi";
import { Id } from "../../convex/_generated/dataModel";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, EmptyState } from "../components/ui";
import { Progress } from "../components/primitives";
import { Select } from "../components/Select";
import { Checkbox } from "../components/Controls";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { ArrowLeft, ListTodo, Plus, Target, Trash2 } from "lucide-react";
import { formatDate } from "../lib/format";
import { effectiveGoalStatus, goalTone, labelStatus } from "../lib/goalStatus";
import { taskStatusLabel } from "./Tasks";

export function GoalDetailPage() {
  const { id } = useParams<{ id: string }>();
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("commitments:write");
  const canCreateTask = loaded && can("tasks:write");
  const goal = useRecordQuery<any>(api.goals.get, id ? { id: id as Id<"goals"> } : "skip");
  const committees = useQuery(api.committees.list, society ? { societyId: society._id } : "skip");
  const allTasks = useQuery(api.tasks.list, society ? { societyId: society._id } : "skip");
  const toggleMilestone = useMutation(api.goals.toggleMilestone);
  const update = useMutation(api.goals.update);
  const { moveOne } = useRecycleRecords();
  const removeGoal = useMutation(api.goals.remove);
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();

  if (society === undefined) return <PageLoading variant="detail" />;
  if (society === null) return <SeedPrompt />;
  if (goal === undefined) return <PageLoading variant="detail" />;
  if (goal === null) {
    return (
      <div className="page">
        <EmptyState
          icon={<Target size={18} />}
          title="Goal not found"
          description="This goal may have been deleted, or the link is out of date."
          action={
            <Link className="btn btn--accent" to="/app/goals">
              Back to goals
            </Link>
          }
        />
      </div>
    );
  }

  const committee = (committees ?? []).find((c: any) => c._id === goal.committeeId);
  const tasks = (allTasks ?? []).filter((t: any) => t.goalId === goal._id);
  const doneMs = goal.milestones.filter((m: any) => m.done).length;
  // The status chip and the Status select both read the stored status; a goal
  // past its target date gets its own chip rather than a silently different status.
  const storedStatus: string = goal.status ?? "NotStarted";
  const pastTarget = effectiveGoalStatus(goal) !== storedStatus;

  return (
    <div className="page">
      <Link to="/app/goals" className="row muted" style={{ marginBottom: 12, fontSize: "var(--fs-sm)" }}>
        <ArrowLeft size={12} /> All goals
      </Link>
      <PageHeader
        title={goal.title}
        subtitle={goal.description}
        actions={
          <>
            {canCreateTask && (
              <Link to={`/app/tasks?goalId=${encodeURIComponent(String(goal._id))}&new=1`} className="btn-action btn-action--primary">
                <Plus size={12} /> New task
              </Link>
            )}
            <MoreActionsMenu
              items={[
                {
                  id: "tasks",
                  label: "Open in Tasks",
                  icon: <ListTodo size={14} />,
                  onSelect: () => navigate(`/app/tasks?goalId=${encodeURIComponent(String(goal._id))}`),
                },
                {
                  id: "delete",
                  label: "Move to Recycle Bin",
                  icon: <Trash2 size={14} />,
                  destructive: true,
                  disabled: !canWrite,
                  onSelect: async () => {
                    if (!canWrite) return;
                    const ok = await confirm({
                      title: "Move goal to Recycle Bin?",
                      message: `"${goal.title}" and its milestones will move to the Recycle Bin. Linked tasks are kept but unlinked.`,
                      confirmLabel: "Move to Recycle Bin",
                      tone: "danger",
                    });
                    if (!ok) return;
                    if (!await moveOne(() => removeGoal({ id: goal._id }))) return;
                    navigate("/app/goals");
                  },
                },
              ]}
            />
          </>
        }
      />
      <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: -4, marginBottom: 16 }}>
        <Badge>{goal.category}</Badge>
        <Badge tone={goalTone(storedStatus)}>{labelStatus(storedStatus)}</Badge>
        {pastTarget && <Badge tone="warn">Past target date</Badge>}
      </div>

      <div className="two-col">
        <div className="col" style={{ gap: 16 }}>
          <div className="card">
            <div className="card__head">
              <h2 className="card__title">Progress</h2>
              <span className="card__subtitle">{doneMs}/{goal.milestones.length} milestones done</span>
            </div>
            <div className="card__body">
              <div className="row" style={{ gap: 10 }}>
                <input
                  type="range"
                  aria-label="Progress"
                  disabled={!canWrite}
                  min={0}
                  max={100}
                  step={5}
                  value={goal.progressPercent}
                  onChange={(e) => update({ id: goal._id, patch: { progressPercent: Number(e.target.value) } })}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <span style={{ minWidth: 40, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{goal.progressPercent}%</span>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card__head"><h2 className="card__title">Milestones</h2></div>
            <div className="card__body col">
              {goal.milestones.map((m: any, i: number) => (
                <div key={i} className="row" style={{ padding: 8, border: "1px solid var(--border)", borderRadius: 4, gap: 8, justifyContent: "flex-start" }}>
                  <Checkbox
                    disabled={!canWrite}
                    checked={!!m.done}
                    onChange={() => toggleMilestone({ id: goal._id, index: i })}
                    ariaLabel={m.title}
                    bare
                  />
                  <span style={{ flex: 1, minWidth: 0, textAlign: "left", textDecoration: m.done ? "line-through" : "none", color: m.done ? "var(--text-tertiary)" : undefined }}>{m.title}</span>
                  {m.dueDate && <span className="muted" style={{ fontSize: "var(--fs-sm)", flex: "none" }}>{formatDate(m.dueDate)}</span>}
                </div>
              ))}
              {goal.milestones.length === 0 && <div className="muted">No milestones yet.</div>}
            </div>
          </div>

          {goal.keyResults.length > 0 && (
            <div className="card">
              <div className="card__head"><h2 className="card__title">Key results</h2></div>
              <div className="card__body col">
                {goal.keyResults.map((kr: any, i: number) => {
                  const pct = Math.round((kr.currentValue / Math.max(kr.targetValue, 1)) * 100);
                  return (
                    <div key={i} className="col" style={{ gap: 6 }}>
                      <div className="row">
                        <span style={{ flex: 1 }}>{kr.description}</span>
                        <span className="mono">{kr.currentValue.toLocaleString()} / {kr.targetValue.toLocaleString()} {kr.unit}</span>
                      </div>
                      <Progress value={pct} />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="card">
            <div className="card__head">
              <h2 className="card__title">Linked tasks</h2>
              <Link to={`/app/tasks?goalId=${encodeURIComponent(String(goal._id))}`} className="card__subtitle row" style={{ marginLeft: "auto" }}>
                All tasks <ListTodo size={12} />
              </Link>
            </div>
            <div className="card__body col" style={{ gap: 0, paddingTop: 4, paddingBottom: 4 }}>
              {tasks.map((t: any) => (
                <div key={t._id} className="row" style={{ gap: 10, padding: "8px 0", borderBottom: "1px solid var(--border)", alignItems: "flex-start" }}>
                  <span className={`priority-dot priority-${t.priority}`} style={{ marginTop: 7, flex: "none" }} />
                  <div className="col" style={{ gap: 2, flex: 1, minWidth: 0, textAlign: "left" }}>
                    <Link to={`/app/tasks?goalId=${encodeURIComponent(String(goal._id))}`}>{t.title}</Link>
                    <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                      {[t.assignee, t.dueDate ? `Due ${formatDate(t.dueDate)}` : null].filter(Boolean).join(" · ") || "Unassigned"}
                    </span>
                  </div>
                  <span style={{ flex: "none" }}>
                    <Badge tone={t.status === "Done" ? "success" : t.status === "Blocked" ? "danger" : "info"}>{taskStatusLabel(t.status)}</Badge>
                  </span>
                </div>
              ))}
              {tasks.length === 0 && <div className="muted" style={{ padding: "8px 0" }}>No tasks linked.</div>}
            </div>
          </div>
        </div>

        <div className="col" style={{ gap: 16 }}>
          <div className="card">
            <div className="card__head"><h2 className="card__title">Details</h2></div>
            <div className="card__body col">
              <Row label="Owner">{goal.ownerName ?? "—"}</Row>
              <Row label="Start">{formatDate(goal.startDate)}</Row>
              <Row label="Target">{formatDate(goal.targetDate)}</Row>
              <Row label="Category">{goal.category}</Row>
              <Row label="Status">
                <Select
                  size="sm"
                  disabled={!canWrite}
                  value={goal.status}
                  onChange={(v) => update({ id: goal._id, patch: { status: v } })}
                  style={{ width: 140, maxWidth: "100%" }}
                  options={[
                    { value: "NotStarted", label: "Not started" },
                    { value: "OnTrack", label: "On track" },
                    { value: "AtRisk", label: "At risk" },
                    { value: "OffTrack", label: "Off track" },
                    { value: "Completed", label: "Completed" },
                  ]}
                />
              </Row>
              {committee && (
                <Row label="Committee">
                  <Link to={`/app/committees/${committee._id}`} className="row" style={{ gap: 6 }}>
                    <span className="color-chip" style={{ background: committee.color }} />
                    {committee.name}
                  </Link>
                </Row>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="row">
      <span className="muted" style={{ minWidth: 100 }}>{label}</span>
      <span style={{ flex: 1 }}>{children}</span>
    </div>
  );
}
