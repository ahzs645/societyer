import { ContractReview } from "@ahzs645/legalkit/contract-react";
import "@ahzs645/legalkit/contract.css";
import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { useThemePreference } from "../hooks/useThemePreference";
import { PageHeader } from "./_helpers";

export function ContractReviewPage() {
  const { resolvedTheme } = useThemePreference();
  const redlineWasmBasePath = new URL(`${import.meta.env.BASE_URL}legalkit/docxodus/`, document.baseURI).href;

  return (
    <div className="page">
      <PageHeader
        title="Contract review"
        actions={<Link className="btn-action" to="/app/agreements"><ArrowLeft size={14} aria-hidden="true" /> Agreements</Link>}
      />
      <ContractReview showHeading={false} theme={resolvedTheme} redlineWasmBasePath={redlineWasmBasePath} />
    </div>
  );
}
