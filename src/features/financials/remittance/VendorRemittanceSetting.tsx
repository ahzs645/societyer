import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "@/hooks/useSociety";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { Field } from "@/components/ui";
import { Select } from "@/components/Select";
import { Segmented } from "@/components/primitives";
import { useToast } from "@/components/Toast";
import { REMITTANCE_SETTINGS, REMITTANCE_SETTING_LABEL, type RemittanceSetting } from "../../../../shared/remittanceAdvice";

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  return message.replace(/^.*Uncaught Error:\s*/s, "").split("\n")[0] || "Try again.";
}

/** The vendor drawer's remittance advice choice: send automatically, ask each time, never, or the workspace's default. */
export function VendorRemittanceSetting({ vendorId, value, email, canWrite }: { vendorId: string; value?: string; email?: string; canWrite: boolean }) {
  const society = useSociety();
  const settings = useQuery(api.remittanceAdvice.settings, society ? { societyId: society._id } : "skip") as { defaultSetting: RemittanceSetting } | undefined;
  const save = usePermissionedMutation(api.remittanceAdvice.setVendorSetting, canWrite);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const fallback = settings ? REMITTANCE_SETTING_LABEL[settings.defaultSetting] : "Ask each time";
  return (
    <section className="claim-drawer__section" aria-labelledby="vendor-remittance">
      <h3 id="vendor-remittance" className="claim-drawer__section-title">Remittance advice</h3>
      <Field label="When this vendor is paid" hint={email ? `Sent to ${email}; the address can be changed before each send.` : "Add the vendor's email to send it; it can also be entered when sending."}>
        <Select
          value={value ?? ""}
          disabled={!canWrite || busy}
          onChange={(next) => void (async () => {
            setBusy(true);
            try {
              await save({ vendorId, setting: next });
              toast.success("Remittance advice setting saved");
            } catch (error) {
              toast.error("Couldn't save the setting", errorText(error));
            } finally {
              setBusy(false);
            }
          })()}
          options={[{ value: "", label: `Workspace default (${fallback.toLowerCase()})` }, ...REMITTANCE_SETTINGS.map((setting) => ({ value: setting, label: REMITTANCE_SETTING_LABEL[setting] }))]}
          aria-label="Remittance advice for this vendor"
        />
      </Field>
    </section>
  );
}

/** Payment batches › More › Remittance advice: the workspace default for payees without their own setting. */
export function RemittanceDefaultSetting({ societyId }: { societyId: string }) {
  const { canManage } = useFinancePermissions();
  const settings = useQuery(api.remittanceAdvice.settings, { societyId }) as { defaultSetting: RemittanceSetting; sender: { ready: boolean; hint: string | null } } | undefined;
  const save = usePermissionedMutation(api.remittanceAdvice.setDefault, canManage);
  const toast = useToast();
  if (!settings) return <p className="muted">Loading…</p>;
  return (
    <div className="remittance-default">
      <p className="muted">
        When a bill payment is recorded, a batch or run is confirmed sent, or a claim is reimbursed, the payee can be sent a
        remittance advice: the date, how it was paid, the reference and each bill or item, with a PDF. A vendor's own setting wins.
      </p>
      {canManage ? (
        <Segmented<RemittanceSetting>
          value={settings.defaultSetting}
          onChange={(setting) => void save({ societyId, setting }).then(() => toast.success("Default saved")).catch((error: unknown) => toast.error("Couldn't save the default", errorText(error)))}
          items={REMITTANCE_SETTINGS.map((setting) => ({ id: setting, label: REMITTANCE_SETTING_LABEL[setting] }))}
          aria-label="Remittance advice default"
        />
      ) : (
        <p><strong>{REMITTANCE_SETTING_LABEL[settings.defaultSetting]}</strong> <span className="muted">· changed by people who manage finance settings</span></p>
      )}
      <p className="muted">{settings.sender.ready ? "Advice is emailed from your sender address with its PDF attached." : settings.sender.hint ?? "Without a sender, advice is drafted in the Outbox."}</p>
    </div>
  );
}
