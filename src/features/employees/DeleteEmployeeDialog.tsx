import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";

type History = { kinds: string[]; labels: string[]; canDelete: boolean } | null | undefined;

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].replace(/^.*Uncaught Error:\s*/, "").replace(/^\[CONVEX[^\]]*\]\s*/, "");
}

/**
 * Delete only someone with no payroll history (entered by mistake, never paid).
 * Anyone with pay runs, statements, TD1s, ROEs or slips is kept, and the dialog
 * offers to end their employment instead.
 */
export function DeleteEmployeeDialog({
  employee,
  onClose,
  onEndEmployment,
  canWrite,
}: {
  employee: { _id: string; name: string } | null;
  onClose: () => void;
  onEndEmployment: () => void;
  canWrite: boolean;
}) {
  const toast = useToast();
  const history = useQuery(api.employees.payrollHistory, employee ? { id: employee._id } : "skip") as History;
  const remove = usePermissionedMutation(api.employees.remove, canWrite);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!employee) return null;
  const loading = history === undefined;
  const kept = Boolean(history && !history.canDelete);
  const close = () => {
    setError("");
    onClose();
  };
  const confirmDelete = async () => {
    setBusy(true);
    setError("");
    try {
      await remove({ id: employee._id });
      toast.success("Employee deleted", `${employee.name} was removed.`);
      close();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={close}
      size="sm"
      title={kept ? `${employee.name} can't be deleted` : `Delete ${employee.name}?`}
      footer={
        kept ? (
          <>
            <button type="button" className="btn" onClick={close}>Close</button>
            <button type="button" className="btn btn--accent" disabled={!canWrite} onClick={() => { close(); onEndEmployment(); }} data-autofocus="">
              End employment instead
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={close}>Cancel</button>
            <button type="button" className="btn btn--danger" disabled={!canWrite || busy || loading || history === null} onClick={() => void confirmDelete()}>
              {busy ? "Deleting…" : "Delete"}
            </button>
          </>
        )
      }
    >
      <div className="employee-delete" role={loading ? "status" : undefined}>
        {loading ? (
          <p>Checking their payroll records…</p>
        ) : history === null ? (
          <p>This employee is no longer available. They may have been removed already.</p>
        ) : kept ? (
          <>
            <p>They have payroll records that must be kept for six years:</p>
            <ul>{history.labels.filter((label, index, all) => all.indexOf(label) === index).map((label) => <li key={label}>{label.charAt(0).toUpperCase() + label.slice(1)}</li>)}</ul>
            <p>End their employment instead. That records their last day, leaves them out of new pay runs and keeps everything on file.</p>
          </>
        ) : (
          <p>They have no pay runs, pay statements or other payroll records, so they can be deleted. This can't be undone.</p>
        )}
        {error && <p role="alert" className="end-employment__error">{error}</p>}
      </div>
    </Modal>
  );
}
