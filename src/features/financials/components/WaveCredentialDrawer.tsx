import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { Drawer, Field } from "../../../components/ui";
import { useCurrentUserId } from "../../../hooks/useCurrentUser";

/**
 * Connects Wave with this workspace's own access token. The token goes to the
 * access vault and is never shown again; leaving it blank keeps the saved one
 * for the same business. After saving, the first sync runs.
 */
export function WaveCredentialDrawer({
  open,
  onClose,
  societyId,
  current,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  societyId: string;
  current?: { externalBusinessId?: string; accountLabel?: string; credentialVaultItemId?: string } | null;
  onSaved: (connectionId: string) => Promise<void>;
}) {
  const saveWaveCredential = useMutation(api.financialHub.saveWaveCredential);
  const actingUserId = useCurrentUserId() ?? undefined;
  const [businessId, setBusinessId] = useState("");
  const [token, setToken] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBusinessId(current?.externalBusinessId ?? "");
    setLabel(current?.accountLabel ?? "");
    setToken("");
    setError(null);
  }, [open, current?.externalBusinessId, current?.accountLabel]);

  const keepsToken = Boolean(current?.credentialVaultItemId) && businessId.trim() === (current?.externalBusinessId ?? "");

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const connectionId: string = await saveWaveCredential({
        societyId,
        externalBusinessId: businessId,
        accessToken: token.trim() || undefined,
        accountLabel: label.trim() || undefined,
        actingUserId,
      });
      setToken("");
      await onSaved(connectionId);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save the Wave connection.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Connect Wave"
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn--accent" disabled={busy || !businessId.trim() || (!token.trim() && !keepsToken)} onClick={save}>
            {busy ? "Saving…" : "Save and sync"}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <p className="muted" style={{ margin: 0 }}>
          Use this workspace's own Wave access. The token is saved encrypted in the access vault and is only used by the Societyer server to read your books.
        </p>
        <Field label="Wave business ID" hint="The ID of the Wave business to sync. You'll find it in Wave's API playground under businesses.">
          <input className="input" autoComplete="off" value={businessId} onChange={(event) => setBusinessId(event.target.value)} />
        </Field>
        <Field
          label="Access token"
          hint={keepsToken ? "Leave blank to keep the saved token." : "A Wave full-access token for that business. It isn't shown again after saving."}
        >
          <input
            className="input"
            type="password"
            autoComplete="off"
            placeholder={keepsToken ? "Saved" : undefined}
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </Field>
        <Field label="Name (optional)" hint="How this book is labelled in Societyer.">
          <input className="input" value={label} placeholder="Wave book" onChange={(event) => setLabel(event.target.value)} />
        </Field>
        {error && <div className="callout callout--danger" role="alert"><div className="callout__body">{error}</div></div>}
      </div>
    </Drawer>
  );
}
