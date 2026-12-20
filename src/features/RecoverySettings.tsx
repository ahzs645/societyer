import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useMutation } from "convex/react";
import { Trash2 } from "lucide-react";
import {
  recoveryTypes,
  recoveryPeriods,
  type RecoveryPolicy,
  type RecoveryKind,
} from "../../shared/recordRecovery";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../hooks/usePermissions";
import { useToast } from "../components/Toast";
import "./recovery.css";

type Admin = { id: string; name: string };

export function RecoverySettings({ societyId }: { societyId: string }) {
  const { role } = usePermissions();
  const result = useQuery(api.recycleBin.policy, role === "Owner" ? { societyId } : "skip") as
    | (RecoveryPolicy & { admins: Admin[] })
    | undefined;
  const [draft, setDraft] = useState<RecoveryPolicy>();
  const [busy, setBusy] = useState(false);
  const configure = useMutation(api.recycleBin.configure);
  const toast = useToast();
  const values = draft ?? result;
  function toggle(key: "purgeAdmins" | "emptyAdmins" | "managersOnly", id: string) {
    if (!values) return;
    const ids: string[] = values[key];
    setDraft({ ...values, [key]: ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id] });
  }
  async function save() {
    if (!draft || !result) return;
    setBusy(true);
    const { days, automatic, managersOnly, purgeAdmins, emptyAdmins } = draft;
    const active = (id: string) => result.admins.some((admin) => admin.id === id);
    try {
      await configure({
        societyId,
        days,
        automatic,
        managersOnly,
        purgeAdmins: purgeAdmins.filter(active),
        emptyAdmins: emptyAdmins.filter(active),
      });
      setDraft(undefined);
      toast.success("Recovery settings saved");
    } catch (error) {
      toast.error("Could not save recovery settings", error instanceof Error ? error.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card recovery" id="record-recovery">
      <div className="card__head">
        <Trash2 size={16} />
        <h2 className="card__title">Record recovery</h2>
        <Link className="btn" to="/app/recycle-bin">
          Open Recycle Bin
        </Link>
      </div>
      {role === "Owner" && values && result && (
        <div className="card__body recovery-stack">
          <div className="recovery-row">
            <label className="recovery-check">
              <input
                type="checkbox"
                checked={values.automatic}
                onChange={(e) => setDraft({ ...values, automatic: e.target.checked })}
              />{" "}
              Automatically delete after
            </label>
            <select
              aria-label="Recovery period"
              className="input"
              disabled={!values.automatic}
              value={values.days}
              onChange={(e) => setDraft({ ...values, days: Number(e.target.value) })}
            >
              {recoveryPeriods.map((days) => (
                <option key={days} value={days}>
                  {days} days
                </option>
              ))}
            </select>
          </div>
          <small className="muted">
            The period applies to new items. Turning expiry off pauses cleanup. When resumed, overdue items may
            expire. Items moved while off stay until manually removed.
          </small>
          <details>
            <summary>Who can move and restore records</summary>
            <p>
              Editors can recover their own items. Owners and Admins can recover others’ items within their access.
              Select types to restrict both actions to Owners and Admins.
            </p>
            <div className="recovery-grid">
              {(Object.keys(recoveryTypes) as RecoveryKind[]).map((key) => (
                <label className="recovery-check" key={key}>
                  <input
                    type="checkbox"
                    checked={values.managersOnly.includes(key)}
                    onChange={() => toggle("managersOnly", key)}
                  />
                  {recoveryTypes[key][0]}
                </label>
              ))}
            </div>
          </details>
          <details>
            <summary>Permanent deletion permissions</summary>
            <p>
              Owners only by default. Delegations apply while the user is an active Admin. Only Owners can release
              holds.
            </p>
            {result.admins.map((admin) => (
              <div className="recovery-row" key={admin.id}>
                <strong>{admin.name}</strong>
                <label className="recovery-check">
                  <input
                    type="checkbox"
                    checked={values.purgeAdmins.includes(admin.id)}
                    onChange={() => toggle("purgeAdmins", admin.id)}
                  />
                  Delete one
                </label>
                <label className="recovery-check">
                  <input
                    type="checkbox"
                    checked={values.emptyAdmins.includes(admin.id)}
                    onChange={() => toggle("emptyAdmins", admin.id)}
                  />
                  Empty bin
                </label>
              </div>
            ))}
            {!result.admins.length && <small className="muted">No active Admins in this workspace.</small>}
          </details>
          {draft && (
            <div className="recovery-row">
              <button type="button" className="btn" disabled={busy} onClick={() => setDraft(undefined)}>
                Cancel
              </button>
              <button type="button" className="btn btn--accent" disabled={busy} onClick={save}>
                Save recovery settings
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
