import { useQuery } from "convex/react";
import { BellRing, Check } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { Checkbox } from "../../components/Controls";
import { useToast } from "../../components/Toast";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { formatDate } from "../../lib/format";
import { reminderSchedule, type ReminderSlot } from "../../../shared/invoiceReminders";

const STATE_LABEL: Record<ReminderSlot["state"], string> = {
  sent: "Sent",
  due: "Sending today",
  upcoming: "Scheduled",
  skipped: "Missed",
  stopped: "Won't send",
};

/**
 * "Send reminders automatically" with the dated reminder list: each date
 * relative to the due date, with the ones already sent marked. When no
 * sender is set up the switch says what to set up instead.
 */
export function ReminderScheduleList({ slots, enabled, onToggle, disabled, senderHint, block, recipients }: {
  slots: ReminderSlot[];
  enabled: boolean;
  onToggle?: (enabled: boolean) => void;
  disabled?: boolean;
  senderHint?: string | null;
  /** Why nothing is sending right now (paid, not sent, no address). */
  block?: string | null;
  recipients?: string[];
}) {
  return (
    <div className="invoice-reminders">
      <Checkbox
        checked={enabled}
        disabled={disabled || !onToggle}
        onChange={(checked) => onToggle?.(checked)}
        label="Send reminders automatically"
        hint={recipients?.length ? `Reminders go to ${recipients.join(", ")} at 9:00 in your time zone.` : "Reminders go to the customer's email address and any CC at 9:00 in your time zone."}
      />
      {senderHint && <p className="invoice-reminders__note">{senderHint}</p>}
      {enabled && !senderHint && block && <p className="invoice-reminders__note">{block}</p>}
      {enabled && (slots.length ? (
        <ol className="invoice-reminders__list" aria-label="Reminder schedule">
          {slots.map((slot) => (
            <li key={slot.key} className={`invoice-reminders__slot is-${slot.state}`}>
              <span className="invoice-reminders__date">{formatDate(slot.date)}</span>
              <span className="invoice-reminders__label">{slot.label}</span>
              <span className="invoice-reminders__state">{slot.state === "sent" ? <Check size={12} aria-hidden="true" /> : null}{STATE_LABEL[slot.state]}</span>
            </li>
          ))}
        </ol>
      ) : <p className="muted invoice-reminders__note">No reminder days are set. Add them in Invoice settings.</p>)}
    </div>
  );
}

/** The builder's preview: the dates from the invoice's due date and the workspace's reminder days. */
export function ReminderSchedulePreview({ dueDate, offsets, today, enabled, onToggle, disabled, senderHint }: {
  dueDate: string;
  offsets: number[];
  today: string;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  disabled?: boolean;
  senderHint?: string | null;
}) {
  const slots = dueDate ? reminderSchedule({ dueDate, offsets, today, sentKeys: new Set() }) : [];
  return <ReminderScheduleList slots={slots} enabled={enabled} onToggle={onToggle} disabled={disabled} senderHint={senderHint} />;
}

type ReminderPlan = {
  enabled: boolean;
  canWrite: boolean;
  sender: { ready: boolean; hint: string | null };
  recipients: string[];
  block: string | null;
  slots: ReminderSlot[];
};

/** The invoice drawer's reminder card: the switch and the dated list, with sent ones marked. */
export function InvoiceRemindersCard({ invoiceId }: { invoiceId: string }) {
  const plan = useQuery(api.invoices.reminderPlan, { id: invoiceId as Id<"invoices"> }) as ReminderPlan | undefined | null;
  const setAuto = usePermissionedMutation(api.invoices.setAutoReminders, Boolean(plan?.canWrite));
  const toast = useToast();
  return (
    <section className="invoice-drawer__section" aria-labelledby="inv-reminders">
      <h3 id="inv-reminders" className="invoice-drawer__heading"><BellRing size={14} aria-hidden="true" /> Reminders</h3>
      {plan === undefined ? <p className="muted">Loading reminders…</p> : plan === null ? null : (
        <ReminderScheduleList
          slots={plan.slots}
          enabled={plan.enabled}
          disabled={!plan.canWrite}
          senderHint={plan.sender.ready ? null : plan.sender.hint}
          block={plan.block}
          recipients={plan.recipients}
          onToggle={(enabled) => void setAuto({ id: invoiceId as Id<"invoices">, enabled })
            .then(() => toast.success(enabled ? "Automatic reminders on" : "Automatic reminders off"))
            .catch((error: unknown) => toast.error("Couldn't change reminders", error instanceof Error ? error.message : undefined))}
        />
      )}
    </section>
  );
}
