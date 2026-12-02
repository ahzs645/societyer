import { useState } from "react";
import { Field } from "../../../components/ui";
import type { AccountMappingChoice, AccountMappingRow, ChartAccountOption } from "../../../../shared/financeImport/booksMapping";
import { CHART_SECTIONS, type ChartSection } from "../../../../shared/financeImport/ledgerFile";

const PAGE_SIZE = 12;

export function BooksAccountMappings({ rows, chart, onChange, disabled }: {
  rows: AccountMappingRow[];
  chart: ChartAccountOption[];
  onChange: (key: string, choice: AccountMappingChoice) => void;
  disabled: boolean;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(rows.length / PAGE_SIZE);
  return (
    <fieldset className="finance-import__fieldset finance-import__stack" disabled={disabled}>
      <legend>Map accounts ({rows.length})</legend>
      <p className="muted">Match each source account to your chart, or create an account. Check the suggested matches and account types before posting.</p>
      {rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(({ source, choice }) => {
        const setNew = (changes: Partial<Extract<AccountMappingChoice, { kind: "create" }>>) => {
          if (choice.kind === "create") onChange(source.key, { ...choice, ...changes });
        };
        return (
          <section key={source.key} className="finance-import__mapping finance-import__stack" aria-label={source.key}>
            <div>
              <h3>{source.key}</h3>
              {source.typeLabel && <p className="muted">{source.typeLabel}</p>}
            </div>
            <Field label={`Destination for ${source.name}`}>
              <select className="input" value={choice.kind === "existing" ? choice.accountId : ""} onChange={(event) => {
                const accountId = event.target.value;
                onChange(source.key, accountId
                  ? { kind: "existing", accountId, reason: "chosen" }
                  : { kind: "create", name: source.name.slice(0, 120), section: source.section ?? null });
              }}>
                <option value="">Create new account</option>
                {chart.map((account) => <option key={account._id} value={account._id}>{account.code ? `${account.code} · ` : ""}{account.name} ({account.accountType}{account.currency ? ` · ${account.currency}` : ""})</option>)}
              </select>
            </Field>
            {choice.kind === "create" && (
              <div className="finance-import__grid finance-import__grid--three">
                <Field label="Account name" required><input className="input" value={choice.name} maxLength={120} onChange={(event) => setNew({ name: event.target.value })} /></Field>
                <Field label="Account type" required>
                  <select className="input" value={choice.section ?? ""} onChange={(event) => setNew({ section: (event.target.value as ChartSection) || null })}>
                    <option value="">Choose a type</option>
                    {CHART_SECTIONS.map((section) => <option key={section}>{section}</option>)}
                  </select>
                </Field>
                <Field label="Account code"><input className="input" value={choice.code ?? ""} maxLength={12} onChange={(event) => setNew({ code: event.target.value.trim() || undefined })} /></Field>
              </div>
            )}
          </section>
        );
      })}
      {pages > 1 && (
        <div className="finance-import__pagination">
          <button className="btn btn--sm" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous accounts</button>
          <span role="status">{page + 1} of {pages}</span>
          <button className="btn btn--sm" type="button" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>Next accounts</button>
        </div>
      )}
    </fieldset>
  );
}
