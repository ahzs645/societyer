import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { RotateCcw, Settings, SlidersHorizontal, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { Modal } from "../components/Modal";
import { useToast } from "../components/Toast";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { recoveryTypes } from "../../shared/recordRecovery";
import type { list } from "../../shared/functions/recycleBin";
import "../features/recovery.css";

type Page = Awaited<ReturnType<typeof list>>;
type Item = Page["items"][number];
type Request = { action: "hold" | "release" | "delete" | "empty"; items: Item[] };
const sections: Partial<Record<Item["kind"], string>> = {
  meetingRecordings: "meetings",
  writtenResolutions: "written-resolutions",
  meetingTemplates: "meeting-templates",
  motionTemplates: "motion-library",
  spendBudgets: "spend-budgets",
  volunteerScreenings: "volunteers",
  inventoryItems: "inventory",
};
const date = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export default function RecycleBinPage() {
  const society = useSociety();
  if (society === undefined) return <PageLoading />;
  if (!society) return <SeedPrompt />;
  return <Bin key={society._id} societyId={society._id} name={society.name} />;
}

function Bin({ societyId, name }: { societyId: string; name: string }) {
  const [pages, setPages] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [more, setMore] = useState(false);
  const [actor, setActor] = useState("");
  const [expiry, setExpiry] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [request, setRequest] = useState<Request>();
  const [reason, setReason] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();
  const { can } = usePermissions();
  const page = useQuery(api.recycleBin.list, { societyId, cursor: pages.at(-1) }) as Page | undefined;
  const restore = useMutation(api.recycleBin.restore);
  const hold = useMutation(api.recycleBin.hold);
  const purge = useMutation(api.recycleBin.purge);
  if (!page) return <PageLoading />;
  const actors = [...new Set(page.items.map((row) => row.removedBy))].sort();
  const filtered = !!(kind || search || actor || expiry);
  function reset() {
    setKind("");
    setActor("");
    setSearch("");
    setExpiry("");
    setSelected([]);
  }
  const items = page.items.filter(
    (item) =>
      (!kind || item.kind === kind) &&
      (!actor || item.removedBy === actor) &&
      (!expiry ||
        (expiry === "held"
          ? item.held
          : expiry === "manual"
            ? !item.held && !item.expiresAt
            : item.expiresAt && item.expiresAt <= Date.now() + 7 * 86400000)) &&
      [item.title, item.label, item.removedBy].join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  const available = items.filter((item) => !item.held);
  const checked = available.filter((item) => selected.includes(item.id));
  const permanent = request?.action === "delete" || request?.action === "empty";
  const actionTitle =
    request &&
    { hold: "Place on hold", release: "Release hold", delete: "Delete forever", empty: "Empty Recycle Bin" }[
      request.action
    ];
  function ask(action: Request["action"], items: Item[]) {
    setRequest({ action, items });
    setConfirmName("");
    setError("");
    setReason("");
  }

  async function run(records: Item[], action?: Request["action"]) {
    setBusy(true);
    setError("");
    const args = { societyId, ids: records.map((item) => item.id) };
    try {
      if (!action) {
        const { count, skippedLinks } = await restore(args);
        toast.success(
          count === 1 ? "Record restored" : `${count} records restored`,
          skippedLinks
            ? `${skippedLinks} changed links were left alone.`
            : records.some((item) => item.review)
              ? "Review and save restored records to resume calendar feeds and reminders."
              : undefined,
        );
      } else if (action === "hold" || action === "release") {
        await hold({ ...args, held: action === "hold", reason });
        toast.success(action === "hold" ? "Record on hold" : "Hold released");
      } else {
        await purge({ ...args, cursor: pages.at(-1), empty: action === "empty", confirmName, reason });
        toast.success("Permanently deleted", `${records.length} removed from the Recycle Bin`);
      }
      setRequest(undefined);
      setSelected([]);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Try again.";
      if (action) setError(message);
      else toast.error("Could not restore", message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page">
      <PageHeader
        title="Recycle Bin"
        icon={<Trash2 size={16} />}
        actions={
          can("settings:read") ? (
            <Link className="btn-action" to="/app/settings#record-recovery">
              <Settings size={14} /> Recovery settings
            </Link>
          ) : undefined
        }
      />
      <section className="card recovery" aria-label="Deleted records">
        <div className="card__body recovery-stack">
          <div className="recovery-row">
            <input
              type="search"
              aria-label="Search this page"
              className="input recovery-search"
              placeholder="Search this page"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setSelected([]);
              }}
            />
            <select
              className="input"
              aria-label="Record type"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                setSelected([]);
              }}
            >
              <option value="">All types</option>
              {Object.entries(recoveryTypes).map(([key, [label]]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
            <button type="button" className="btn" aria-expanded={more} onClick={() => setMore(!more)}>
              <SlidersHorizontal size={14} /> Filters{actor || expiry ? " •" : ""}
            </button>
            {filtered && (
              <button type="button" className="btn" onClick={reset}>
                Clear
              </button>
            )}
            {page.empty && !filtered && (
              <button className="btn" disabled={busy || !available.length} onClick={() => ask("empty", available)}>
                <Trash2 size={14} /> {pages.length || page.next ? "Empty page" : "Empty bin"}
              </button>
            )}
          </div>
          {more && (
            <div className="recovery-row">
              <select
                aria-label="Removed by"
                className="input"
                value={actor}
                onChange={(e) => {
                  setActor(e.target.value);
                  setSelected([]);
                }}
              >
                <option value="">Removed by anyone</option>
                {actors.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
              <select
                aria-label="Expiry"
                className="input"
                value={expiry}
                onChange={(e) => {
                  setExpiry(e.target.value);
                  setSelected([]);
                }}
              >
                <option value="">Any expiry</option>
                <option value="soon">Within 7 days</option>
                <option value="held">On hold</option>
                <option value="manual">No expiry</option>
              </select>
            </div>
          )}
          {available.length > 0 && (
            <div className="recovery-row">
              <label className="recovery-check">
                <input
                  type="checkbox"
                  checked={checked.length === available.length}
                  onChange={(e) => setSelected(e.target.checked ? available.map((item) => item.id) : [])}
                />
                Select all on page
              </label>
              {!!checked.length && (
                <button className="btn btn--accent recovery-action" disabled={busy} onClick={() => run(checked)}>
                  Restore {checked.length}
                </button>
              )}
            </div>
          )}
          {!items.length && (
            <div className="recovery-empty muted">
              {filtered || pages.length || page.next
                ? "No matching records on this page."
                : "No deleted records to recover."}
            </div>
          )}
          {items.map((item) => (
            <article key={item.id} className="recovery-item">
              <label className="recovery-check">
                <input
                  type="checkbox"
                  aria-label={`Select ${item.title}`}
                  checked={!item.held && selected.includes(item.id)}
                  disabled={item.held}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id),
                    )
                  }
                />
              </label>
              <div className="recovery-info">
                <strong>{item.title}</strong>
                <small className="muted">
                  {item.kind === "notes" ? (
                    item.label
                  ) : (
                    <Link to={`/app/${sections[item.kind] ?? item.kind}`}>{item.label}</Link>
                  )}
                  {item.related ? ` + ${item.related} related` : ""} · {item.removedBy} · {date(item.removedAt)}
                </small>
                <small>
                  {item.held
                    ? `On hold${item.holdReason ? " · " + item.holdReason : ""}`
                    : item.expiresAt
                      ? `Expires ${date(item.expiresAt)}`
                      : "No automatic expiry"}
                </small>
              </div>
              <div className="recovery-row">
                {page.owner && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => ask(item.held ? "release" : "hold", [item])}
                  >
                    {item.held ? "Release hold" : "Hold"}
                  </button>
                )}
                {page.purge && !item.held && (
                  <button className="btn" disabled={busy} onClick={() => ask("delete", [item])}>
                    Delete forever
                  </button>
                )}
                {!item.held && (
                  <button className="btn btn--accent" disabled={busy} onClick={() => run([item])}>
                    <RotateCcw size={14} /> Restore
                  </button>
                )}
              </div>
            </article>
          ))}
          {(!!pages.length || page.next) && (
            <div className="recovery-row">
              <button
                className="btn"
                disabled={!pages.length}
                onClick={() => {
                  setPages(pages.slice(0, -1));
                  reset();
                }}
              >
                Previous
              </button>
              Page {pages.length + 1}
              <button
                className="btn"
                disabled={!page.next}
                onClick={() => {
                  setPages([...pages, page.next!]);
                  reset();
                }}
              >
                Next
              </button>
            </div>
          )}
        </div>
      </section>
      {request && (
        <Modal
          open
          title={actionTitle!}
          size="sm"
          onClose={() => {
            if (!busy) setRequest(undefined);
          }}
          footer={
            <>
              <button className="btn" disabled={busy} onClick={() => setRequest(undefined)}>
                Cancel
              </button>
              <button
                className={permanent ? "btn btn--danger" : "btn btn--accent"}
                disabled={busy || !reason.trim() || (permanent && confirmName !== name)}
                onClick={() => run(request.items, request.action)}
              >
                {actionTitle}
              </button>
            </>
          }
        >
          <div className="recovery recovery-stack">
            <strong>
              {request.action === "empty"
                ? `${request.items.length} items on this page, excluding holds`
                : request.items[0].title}
            </strong>
            {permanent ? (
              <>
                <span>
                  This permanently deletes the selected records and their related items. You cannot undo this.
                </span>
                <label>
                  Type <strong>{name}</strong> to confirm
                  <input
                    className="input"
                    autoComplete="off"
                    autoCapitalize="none"
                    value={confirmName}
                    onChange={(e) => setConfirmName(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <span>
                {request.action === "hold"
                  ? "Prevents restoration and permanent deletion until an Owner releases the hold."
                  : "Restoration and permanent deletion will be available again. Automatic expiry resumes after at least one day."}
              </span>
            )}
            <label>
              Reason for the activity log
              <input
                className="input"
                maxLength={250}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {error && <span role="alert">{error}</span>}
          </div>
        </Modal>
      )}
    </div>
  );
}
