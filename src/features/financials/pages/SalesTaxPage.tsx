import { useSearchParams } from "react-router-dom";
import { useSociety } from "../../../hooks/useSociety";
import { usePermissions } from "../../../hooks/usePermissions";
import { useFinancePermissions } from "../../../hooks/useFinancePermissions";
import { PageHeader, SeedPrompt } from "../../../pages/_helpers";
import { Tabs } from "../../../components/primitives";
import { BooksNav } from "../components/BooksNav";
import { SalesTaxSettingsForm } from "../salesTax/SalesTaxSettingsForm";
import { ReturnPeriods } from "../salesTax/ReturnPeriods";
import { canFileReturns, canReopenReturns, RETURN_TITLE, useSalesTaxOverview, type ReturnKind } from "../salesTax/useSalesTax";

const TABS = [
  { id: "gst_hst", label: RETURN_TITLE.gst_hst },
  { id: "bc_pst", label: RETURN_TITLE.bc_pst },
  { id: "psb_rebate", label: "GST66 rebate" },
  { id: "settings", label: "Settings" },
] as const;

export function SalesTaxPage() {
  const society = useSociety();
  const { role } = usePermissions();
  const { canWrite } = useFinancePermissions();
  const overview = useSalesTaxOverview(society?._id);
  const [params, setParams] = useSearchParams();
  const selected = TABS.find((tab) => tab.id === params.get("tab"))?.id ?? "gst_hst";
  const canFile = canWrite && canFileReturns(role);
  if (society === null) return <SeedPrompt />;

  return (
    <div className="page page--wide sales-tax-page">
      <PageHeader title="Sales tax" subtitle="Review GST/HST, B.C. PST and GST66 worksheets from your books, and record filings." />
      <BooksNav />
      <div className="sales-tax-tabs">
        <Tabs
          ariaLabel="Sales tax sections"
          items={[...TABS]}
          value={selected}
          onChange={(tab) => setParams({ tab })}
        />
      </div>
      {!society || !overview ? (
        <p className="muted" role="status">Loading sales tax…</p>
      ) : selected === "settings" ? (
        <SalesTaxSettingsForm key={society._id} societyId={society._id} overview={overview} canEdit={canFile} />
      ) : (
        <ReturnPeriods
          key={`${society._id}:${selected}`}
          societyId={society._id}
          overview={overview}
          kind={selected as ReturnKind}
          canFile={canFile}
          canReopen={canWrite && canReopenReturns(role)}
          openSettings={() => setParams({ tab: "settings" })}
        />
      )}
    </div>
  );
}
