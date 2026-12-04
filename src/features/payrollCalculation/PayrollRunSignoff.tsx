import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { Badge, InspectorNote } from "../../components/ui";
import { formatDateTime } from "../../lib/format";
import type { PayrollSignoff } from "../../../shared/functions/payrollSignoff";
import "./payroll-controls.scss";

const STEPS = [
  ["preparedBy", "Prepared by"],
  ["approvedBy", "Approved by"],
  ["finalizedBy", "Finalized by"],
] as const;

/**
 * Who prepared, approved and finalized a calculated pay run, with dates. On a
 * draft it also tells the preparer that someone else has to approve it.
 * Self-contained: mount it with the calculation's id wherever the run shows.
 */
export function PayrollRunSignoff({ societyId, calculationId }: { societyId: string; calculationId: string }) {
  const signoff = useQuery(api.payrollCalculation.signoff, { societyId, id: calculationId }) as PayrollSignoff | undefined;
  if (signoff === undefined) return <p className="muted payroll-signoff__loading" role="status">Loading who prepared and approved this run…</p>;
  return (
    <div className="payroll-signoff">
      <dl className="payroll-signoff__steps" aria-label="Sign-off">
        {STEPS.map(([key, label]) => {
          const step = signoff[key];
          return (
            <div key={key} className="payroll-signoff__step">
              <dt>{label}</dt>
              <dd>
                {step ? (
                  <>
                    <span className="payroll-signoff__name">{step.name}</span>
                    {step.atISO && <span className="muted payroll-signoff__when">{formatDateTime(step.atISO)}</span>}
                    {key === "approvedBy" && signoff.selfApproved && <Badge tone="warn">Approved by the preparer</Badge>}
                  </>
                ) : (
                  <span className="muted">{key === "approvedBy" ? "Not approved yet" : key === "finalizedBy" ? "Not finalized yet" : "Not recorded"}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {signoff.status === "draft" && signoff.viewer.reason && (
        <InspectorNote tone="warn" title="Someone else needs to approve this run">
          {signoff.viewer.reason}
        </InspectorNote>
      )}
      {signoff.status === "draft" && signoff.viewer.isPreparer && signoff.viewer.canApprove && (
        <p className="muted payroll-signoff__note">
          {signoff.rule.selfApprovalAllowed
            ? "You prepared this run. Your workspace lets the preparer approve their own pay runs, so the approval will be marked as yours."
            : "You prepared this run and nobody else here can approve payroll, so you can approve it yourself. It will be marked as approved by the preparer."}
        </p>
      )}
    </div>
  );
}
