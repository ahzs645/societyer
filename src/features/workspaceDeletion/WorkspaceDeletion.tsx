/**
 * Deleting a workspace (convex/workspaceDeletion.ts): the Danger zone section
 * in Settings, and the "Deleted workspaces" list its Owners and Admins see
 * (top of the app, the workspace menu, and the sign-in screen when no other
 * workspace is left).
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { useAuth } from "../../auth/AuthProvider";
import { setStoredSocietyId } from "../../hooks/useSociety";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { Banner, Field } from "../../components/ui";
import { isLocalDataRuntime, isStaticDemoRuntime } from "../../lib/staticRuntime";
import { confirmationMatches, DELETION_GRACE_DAYS } from "../../../shared/workspaceDeletionLock";

export type DeletedWorkspace = {
  societyId: Id<"societies">;
  name: string;
  requestedAtISO: string;
  purgeAfterISO: string;
  requestedByName?: string;
  canRestore: boolean;
  purging: boolean;
};

/** Deleting a workspace needs the hosted backend and a signed-in person. */
export function useWorkspaceDeletionAvailable(): boolean {
  const auth = useAuth();
  return auth.mode !== "none" && auth.isConvexAuthenticated && !isLocalDataRuntime() && !isStaticDemoRuntime();
}

export function useDeletedWorkspaces(): DeletedWorkspace[] {
  const available = useWorkspaceDeletionAvailable();
  const rows = useQuery(api.workspaceDeletion.pending, available ? {} : "skip") as DeletedWorkspace[] | undefined;
  return rows ?? [];
}

function longDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

function errorText(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "data" in error && typeof (error as { data?: unknown }).data === "string") return (error as { data: string }).data;
  return error instanceof Error && error.message ? error.message : fallback;
}

/** A dialog that asks for the workspace name before a destructive step. */
function TypeNameDialog({ open, title, workspaceName, confirmLabel, busy, error, onClose, onConfirm, children }: {
  open: boolean; title: string; workspaceName: string; confirmLabel: string; busy: boolean; error: string | null;
  onClose: () => void; onConfirm: (typed: string) => void; children: ReactNode;
}) {
  const [typed, setTyped] = useState("");
  // Every opening starts empty.
  useEffect(() => { if (!open) setTyped(""); }, [open]);
  const matches = confirmationMatches(workspaceName, typed);
  const close = () => { setTyped(""); onClose(); };
  return (
    <Modal open={open} onClose={close} title={title} size="sm" dismissOnBackdrop={!busy}
      footer={<>
        <button type="button" className="btn" onClick={close} disabled={busy}>Cancel</button>
        <button type="button" className="btn btn--danger" disabled={!matches || busy} onClick={() => onConfirm(typed)}>
          {busy ? "Working…" : confirmLabel}
        </button>
      </>}
    >
      <form className="col" style={{ gap: 12 }} onSubmit={(event) => { event.preventDefault(); if (matches && !busy) onConfirm(typed); }}>
        {children}
        <Field label={`Type ${workspaceName} to confirm`}>
          <input className="input" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" spellCheck={false}
            aria-invalid={typed.length > 0 && !matches} data-autofocus="" />
        </Field>
        {error && <Banner tone="danger">{error}</Banner>}
      </form>
    </Modal>
  );
}

/** Settings → Workspace → Danger zone. Shown to Owners on a hosted workspace only. */
export function DeleteWorkspaceSection({ societyId, workspaceName }: { societyId: Id<"societies">; workspaceName: string }) {
  const request = useMutation(api.workspaceDeletion.request);
  const toast = useToast();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async (typed: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await request({ societyId, confirmName: typed }) as { purgeAfterISO: string };
      setOpen(false);
      toast.success(`${workspaceName} is scheduled for deletion`, `An Owner can restore it from the workspace menu until ${longDate(result.purgeAfterISO)}.`);
      setStoredSocietyId(null);
      navigate("/app", { replace: true });
    } catch (cause) {
      setError(errorText(cause, "The workspace couldn't be scheduled for deletion."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="col" style={{ gap: 8 }}>
      <div style={{ fontWeight: 500 }}>Delete this workspace</div>
      <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
        Closes {workspaceName} for everyone at once. For {DELETION_GRACE_DAYS} days an Owner can restore it; after that, everything Societyer holds for it is deleted for good.
      </div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Link className="btn" to="/app/exports">Download a backup first</Link>
        <button type="button" className="btn btn--danger" onClick={() => { setError(null); setOpen(true); }}>Delete workspace…</button>
      </div>
      <TypeNameDialog open={open} title="Delete this workspace?" workspaceName={workspaceName} confirmLabel="Delete workspace" busy={busy} error={error}
        onClose={() => setOpen(false)} onConfirm={(typed) => void confirm(typed)}>
        <p style={{ margin: 0 }}>
          {workspaceName} closes for everyone right away. For {DELETION_GRACE_DAYS} days any Owner can restore it from the workspace menu. After that it is deleted for good.
        </p>
        <div>
          <div style={{ fontWeight: 500 }}>Deleted</div>
          <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
            Every record, document and file stored in Societyer, its members and their access, its saved passwords and tokens, connections, webhooks and schedules.
          </div>
        </div>
        <div>
          <div style={{ fontWeight: 500 }}>Not deleted</div>
          <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
            People's sign-in accounts (they may use other workspaces), and anything kept outside Societyer: SharePoint files, Paperless documents, Wave and bank data, and emails already sent.
          </div>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>
          Want a copy? <Link to="/app/exports" onClick={() => setOpen(false)}>Download a backup first</Link>.
        </p>
      </TypeNameDialog>
    </div>
  );
}

function DeletedWorkspaceActions({ workspace, compact = false }: { workspace: DeletedWorkspace; compact?: boolean }) {
  const restore = useMutation(api.workspaceDeletion.restore);
  const purgeNow = useMutation(api.workspaceDeletion.purgeNow);
  const auth = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState<"restore" | "purge" | null>(null);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (workspace.purging) return <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>Deleting now…</span>;
  if (!workspace.canRestore) return compact ? null : <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>An Owner can restore it.</span>;

  const onRestore = async () => {
    setBusy("restore");
    try {
      await restore({ societyId: workspace.societyId });
      auth.refreshMembership(workspace.societyId);
      toast.success(`${workspace.name} is restored`, "Everyone with access can open it again.");
    } catch (cause) {
      toast.error("Couldn't restore the workspace", errorText(cause, ""));
    } finally {
      setBusy(null);
    }
  };
  const onPurge = async (typed: string) => {
    setBusy("purge");
    setError(null);
    try {
      await purgeNow({ societyId: workspace.societyId, confirmName: typed });
      setPurgeOpen(false);
      toast.success(`${workspace.name} is being deleted`, "It takes a few minutes; nothing else needs doing.");
    } catch (cause) {
      setError(errorText(cause, "The workspace couldn't be deleted."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
      <button type="button" className="btn btn--accent btn--sm" disabled={busy !== null} onClick={() => void onRestore()}>
        {busy === "restore" ? "Restoring…" : "Restore"}
      </button>
      {!compact && (
        <button type="button" className="btn btn--danger btn--sm" disabled={busy !== null} onClick={() => { setError(null); setPurgeOpen(true); }}>
          Delete permanently now…
        </button>
      )}
      <TypeNameDialog open={purgeOpen} title="Delete permanently now?" workspaceName={workspace.name} confirmLabel="Delete permanently" busy={busy === "purge"} error={error}
        onClose={() => setPurgeOpen(false)} onConfirm={(typed) => void onPurge(typed)}>
        <p style={{ margin: 0 }}>
          This can't be undone. Everything Societyer holds for {workspace.name} is deleted now instead of on {longDate(workspace.purgeAfterISO)}.
        </p>
      </TypeNameDialog>
    </div>
  );
}

function describe(workspace: DeletedWorkspace): string {
  return workspace.purging
    ? "It is being deleted now."
    : `It will be deleted for good on ${longDate(workspace.purgeAfterISO)}${workspace.requestedByName ? ` (asked by ${workspace.requestedByName})` : ""}.`;
}

/** Top of the app: one notice per workspace waiting for deletion. */
export function DeletedWorkspacesBanner() {
  const deleted = useDeletedWorkspaces();
  if (!deleted.length) return null;
  return (
    <div className="col" style={{ gap: 8, marginBottom: 12 }}>
      {deleted.map((workspace) => (
        <Banner key={workspace.societyId} tone="warn" title={workspace.purging ? `${workspace.name} is being deleted` : `${workspace.name} is scheduled for deletion`}>
          <div className="col" style={{ gap: 8 }}>
            <span>Nobody can open it. {describe(workspace)}</span>
            <DeletedWorkspaceActions workspace={workspace} />
          </div>
        </Banner>
      ))}
    </div>
  );
}

/** The sign-in screen when the person has no other workspace left. */
export function DeletedWorkspacesCard() {
  const deleted = useDeletedWorkspaces();
  if (!deleted.length) return null;
  return (
    <section className="col" aria-label="Deleted workspaces" style={{ gap: 12, textAlign: "left", marginBottom: 12 }}>
      {deleted.map((workspace) => (
        <div key={workspace.societyId} className="col" style={{ gap: 6 }}>
          <strong>{workspace.name}</strong>
          <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>Scheduled for deletion. {describe(workspace)}</span>
          <DeletedWorkspaceActions workspace={workspace} />
        </div>
      ))}
    </section>
  );
}

/** Rows for the workspace menu, under its own heading. */
export function DeletedWorkspacesMenuSection() {
  const deleted = useDeletedWorkspaces();
  if (!deleted.length) return null;
  return (
    <>
      <div className="workspace-menu__header">Deleted workspaces</div>
      {deleted.map((workspace) => (
        <div key={workspace.societyId} className="workspace-menu__row" style={{ alignItems: "center", gap: 8, paddingRight: 8 }}>
          <span className="workspace-menu__option" style={{ cursor: "default" }}>
            <span className="workspace-menu__option-text">
              <span className="workspace-menu__option-name">{workspace.name}</span>
              <span className="workspace-menu__option-meta">{workspace.purging ? "Deleting now" : `Deleted for good on ${longDate(workspace.purgeAfterISO)}`}</span>
            </span>
          </span>
          <DeletedWorkspaceActions workspace={workspace} compact />
        </div>
      ))}
    </>
  );
}
