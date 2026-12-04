import { AlertTriangle, Ban, CheckCircle2, CircleDashed, Clock3, FileCheck2, PieChart } from "lucide-react";
import { INVOICE_STATUS_LABEL, type InvoiceStatus } from "../../../shared/invoicing";
import { StatusPill, type StatusMeaning } from "../../components/StatusPill";

const ICONS = {
  draft: CircleDashed,
  issued: FileCheck2,
  sent: Clock3,
  partially_paid: PieChart,
  paid: CheckCircle2,
  overdue: AlertTriangle,
  void: Ban,
} as const;

/** What each invoice status means (its colour comes from StatusPill's one map). */
export const INVOICE_STATUS_MEANING: Record<InvoiceStatus, StatusMeaning> = {
  draft: "draft",
  issued: "open",
  sent: "open",
  partially_paid: "partial",
  paid: "paid",
  overdue: "overdue",
  void: "void",
};

/** Status pill. Overdue reads with the days past due. */
export function InvoiceStatusPill({ status, daysOverdue, partial }: { status: InvoiceStatus; daysOverdue?: number; partial?: boolean }) {
  const Icon = ICONS[status] ?? CircleDashed;
  const label = status === "overdue" && daysOverdue
    ? `Overdue ${daysOverdue}d`
    : INVOICE_STATUS_LABEL[status] ?? status;
  return (
    <StatusPill
      meaning={INVOICE_STATUS_MEANING[status] ?? "draft"}
      icon={<Icon size={12} aria-hidden="true" />}
      title={status === "overdue" && daysOverdue ? `${daysOverdue} days past due${partial ? ", partially paid" : ""}` : undefined}
    >
      {label}
      {status === "overdue" && partial ? <span className="sr-only">, partially paid</span> : null}
    </StatusPill>
  );
}

/**
 * Secondary status for invoices that don't reconcile cleanly with the books
 * (Mercury's "Paid – Needs action"): shown beside the status pill, with the
 * reasons as its title.
 */
export function NeedsActionPill({ flags }: { flags: ReadonlyArray<{ title: string }> }) {
  if (!flags.length) return null;
  const titles = flags.map((flag) => flag.title);
  return (
    <span className="invoice-pill invoice-pill--needs-action" title={titles.join(" · ")}>
      <AlertTriangle size={12} aria-hidden="true" />
      Needs action
      <span className="sr-only">: {titles.join(", ")}</span>
    </span>
  );
}
