import { ContractReview, type ContractSelectRenderer } from "@ahzs645/legalkit/contract-react";
import "@ahzs645/legalkit/contract.css";
import { useLocation } from "react-router-dom";
import { Select } from "../components/Select";
import { useSociety } from "../hooks/useSociety";
import { useThemePreference } from "../hooks/useThemePreference";
import { isStaticDemoRuntime } from "../lib/staticRuntime";
import { PageHeader } from "./_helpers";

const renderReviewSelect: ContractSelectRenderer = ({ value, options, onChange }) => (
  <Select value={value} options={[...options]} onChange={onChange} />
);

export function ContractReviewPage() {
  const { resolvedTheme } = useThemePreference();
  const society = useSociety();
  const { state } = useLocation();
  // History holds only the source record's IDs. Do not accept a return URL
  // or send someone back into a different workspace after a switch.
  const agreementId = society && society._id === state?.societyId && typeof state?.agreementId === "string"
    && /^[a-zA-Z0-9_-]+$/.test(state.agreementId) && state.agreementId !== "review"
    ? state.agreementId : null;
  const redlineWasmBasePath = new URL(`${import.meta.env.BASE_URL}legalkit/docxodus/`, document.baseURI).href;

  return (
    <div className="page">
      <PageHeader
        title="Contract review"
        breadcrumbs={[
          { label: "Agreements", to: "/app/agreements" },
          ...(agreementId ? [{ label: "Back to agreement", to: `/app/agreements/${agreementId}` }] : []),
          { label: "Contract review" },
        ]}
      />
      <p className="review-project-note">
        Choose the original .docx file to start. Use <strong>Save review project</strong> before leaving to keep your notes.
        Reopen the project with the same Word files to continue. The agreement record stays unchanged.
      </p>
      <ContractReview
        key={society?._id}
        showHeading={false}
        theme={resolvedTheme}
        redlineWasmBasePath={redlineWasmBasePath}
        renderSelect={renderReviewSelect}
        sample={isStaticDemoRuntime()}
      />
    </div>
  );
}
