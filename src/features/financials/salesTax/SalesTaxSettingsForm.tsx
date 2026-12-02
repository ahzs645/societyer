import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "../../../hooks/usePermissionedMutation";
import { Banner, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { DatePicker } from "../../../components/DatePicker";
import { Segmented } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { parseMoneyInput } from "../../../lib/money";
import { formatDate } from "../../../lib/format";
import { FREQUENCY_LABEL, GST_FREQUENCIES, PST_FREQUENCIES, type GstFrequency, type PstFrequency } from "../../../../shared/salesTax/periods";
import { fundingPercent, QUALIFYING_FUNDING_PERCENT } from "../../../../shared/salesTax/psbRebate";
import { booksErrorMessage } from "../settings/booksSettings";
import type { SalesTaxOverview } from "./useSalesTax";

type Body = SalesTaxOverview["settings"]["publicServiceBody"];
type Method = SalesTaxOverview["settings"]["gstMethod"];
type FundingDraft = { key: string; fiscalYearEnd: string; government: string; total: string };
type Draft = {
  gstRegistered: boolean;
  gstFrequency: GstFrequency;
  gstMethod: Method;
  pstRegistered: boolean;
  pstFrequency: PstFrequency;
  publicServiceBody: Body;
  funding: FundingDraft[];
};

const BODY_OPTIONS: Array<{ value: Body; label: string; hint?: string }> = [
  { value: "none", label: "Not chosen" },
  { value: "charity", label: "Registered charity", hint: "Registered with the CRA as a charity." },
  { value: "npo", label: "Non-profit organization", hint: "Can claim if government funding is at least 40% of revenue." },
  { value: "municipality", label: "Municipality" },
  { value: "university", label: "University" },
  { value: "public_college", label: "Public college" },
  { value: "school_authority", label: "School authority" },
  { value: "hospital", label: "Hospital authority" },
];

const YES_NO = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
] as const;

const fundingKey = () => globalThis.crypto.randomUUID();
const dollars = (cents: number) => (cents / 100).toFixed(2);

function draftOf(overview: SalesTaxOverview): Draft {
  const settings = overview.settings;
  return {
    gstRegistered: settings.gstRegistered,
    gstFrequency: settings.gstFrequency,
    gstMethod: settings.gstMethod,
    pstRegistered: settings.pstRegistered,
    pstFrequency: settings.pstFrequency,
    // "qualifying_npo" is what the test decides; the setting is "non-profit".
    publicServiceBody: settings.publicServiceBody === "qualifying_npo" ? "npo" : settings.publicServiceBody,
    funding: overview.fundingYears.map((year) => ({ key: year.fiscalYearEnd, fiscalYearEnd: year.fiscalYearEnd, government: dollars(year.governmentFundingCents), total: dollars(year.totalRevenueCents) })),
  };
}

/**
 * Sales tax settings: GST/HST and PST registration and how often each return
 * is due, the charities' net tax calculation, and what kind of public
 * service body the organization is, with the government funding figures the
 * non-profit rebate test needs.
 */
export function SalesTaxSettingsForm({ overview, societyId, canEdit }: { overview: SalesTaxOverview; societyId: string; canEdit: boolean }) {
  const toast = useToast();
  const save = usePermissionedMutation(api.salesTax.saveSettings, canEdit);
  const [draft, setDraft] = useState<Draft>(() => draftOf(overview));
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const savedKey = JSON.stringify(draftOf(overview), (key, value) => (key === "key" ? undefined : value));
  const draftKey = JSON.stringify(draft, (key, value) => (key === "key" ? undefined : value));
  const dirty = savedKey !== draftKey;
  useEffect(() => {
    if (!dirty) setDraft(draftOf(overview));
    // Refresh from the server only while nothing is being edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const setYear = (key: string, patch: Partial<FundingDraft>) => set({ funding: draft.funding.map((year) => (year.key === key ? { ...year, ...patch } : year)) });
  const parsedFunding = draft.funding.map((year) => ({
    key: year.key,
    fiscalYearEnd: year.fiscalYearEnd,
    governmentFundingCents: parseMoneyInput(year.government),
    totalRevenueCents: parseMoneyInput(year.total),
  }));
  const fundingProblem = parsedFunding.find((year) => !year.fiscalYearEnd || year.governmentFundingCents == null || year.totalRevenueCents == null)
    ? "Fill in the year end, government funding and total revenue for each year."
    : parsedFunding.find((year) => (year.governmentFundingCents ?? 0) > (year.totalRevenueCents ?? 0))
      ? "Government funding is part of total revenue, so it can't be more than the total."
      : null;
  const disabled = !canEdit || saving;

  const submit = async () => {
    setTried(true);
    if (fundingProblem) return;
    setSaving(true);
    try {
      await save({
        societyId,
        gstRegistered: draft.gstRegistered,
        gstFrequency: draft.gstFrequency,
        gstMethod: draft.gstRegistered ? draft.gstMethod : "regular",
        pstRegistered: draft.pstRegistered,
        pstFrequency: draft.pstFrequency,
        publicServiceBody: draft.publicServiceBody,
        fundingYears: parsedFunding.map((year) => ({ fiscalYearEnd: year.fiscalYearEnd, governmentFundingCents: year.governmentFundingCents ?? 0, totalRevenueCents: year.totalRevenueCents ?? 0 })),
      });
      toast.success("Sales tax settings saved");
      setTried(false);
    } catch (error) {
      toast.error("Sales tax settings not saved", booksErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sales-tax-settings">
      <section className="card settings-section" aria-labelledby="sales-tax-gst-title">
        <h2 className="settings-section__title" id="sales-tax-gst-title">GST/HST</h2>
        <Field label="Registered for GST/HST" hint="Registered organizations file returns and may claim input tax credits on eligible purchases used in commercial activities.">
          <Segmented<"yes" | "no"> aria-label="Registered for GST/HST" value={draft.gstRegistered ? "yes" : "no"} onChange={(value) => !disabled && set({ gstRegistered: value === "yes" })} items={[...YES_NO]} />
        </Field>
        {draft.gstRegistered && (
          <>
            <Field label="How often returns are due" hint="The CRA sets this when you register: yearly for revenue up to $1.5 million (and for most charities), quarterly up to $6 million, monthly above that. Use what is on your CRA account.">
              <Segmented<GstFrequency> aria-label="How often GST/HST returns are due" value={draft.gstFrequency} onChange={(value) => !disabled && set({ gstFrequency: value })} items={GST_FREQUENCIES.map((id) => ({ id, label: FREQUENCY_LABEL[id] }))} />
            </Field>
            {(overview.registeredCharity || draft.gstMethod === "charity_net_tax") && (
              <Field label="How the net tax is worked out" hint="Registered charities usually use the net tax calculation for charities: send 60% of the GST/HST charged and claim input tax credits only on real and capital property.">
                <Select<Method>
                  value={draft.gstMethod}
                  onChange={(gstMethod) => set({ gstMethod })}
                  options={[
                    { value: "charity_net_tax", label: "Net tax calculation for charities", hint: "60% of the tax charged; no input tax credits on everyday purchases." },
                    { value: "regular", label: "Regular method", hint: "Tax charged, less input tax credits on purchases." },
                  ]}
                  disabled={disabled}
                  aria-label="How the net tax is worked out"
                />
              </Field>
            )}
          </>
        )}
      </section>

      <section className="card settings-section" aria-labelledby="sales-tax-pst-title">
        <h2 className="settings-section__title" id="sales-tax-pst-title">B.C. PST</h2>
        <Field label="Registered to collect B.C. PST" hint="Needed if you sell taxable goods, software or related services in B.C. An organization that isn't registered reports PST it owes on its own purchases on form FIN 405 instead.">
          <Segmented<"yes" | "no"> aria-label="Registered to collect B.C. PST" value={draft.pstRegistered ? "yes" : "no"} onChange={(value) => !disabled && set({ pstRegistered: value === "yes" })} items={[...YES_NO]} />
        </Field>
        {draft.pstRegistered && (
          <Field label="How often PST returns are due" hint="B.C. sets this from the PST you collect in a year. Use what is on your eTaxBC account.">
            <Select<PstFrequency>
              value={draft.pstFrequency}
              onChange={(pstFrequency) => set({ pstFrequency })}
              options={PST_FREQUENCIES.map((value) => ({ value, label: FREQUENCY_LABEL[value] }))}
              disabled={disabled}
              aria-label="How often PST returns are due"
            />
          </Field>
        )}
      </section>

      <section className="card settings-section" aria-labelledby="sales-tax-rebate-title">
        <h2 className="settings-section__title" id="sales-tax-rebate-title">Rebate on GST you can't claim back</h2>
        <p className="settings-section__hint">
          Eligible public service bodies can recover a share of non-creditable GST/HST on eligible purchases.
        </p>
        <Field label="What kind of organization this is">
          <Select<Body>
            value={draft.publicServiceBody}
            onChange={(publicServiceBody) => set({ publicServiceBody })}
            options={BODY_OPTIONS}
            disabled={disabled}
            aria-label="What kind of organization this is"
          />
        </Field>
        {overview.registeredCharity && draft.publicServiceBody !== "charity" && (
          <p className="settings-section__hint">The organization's tax details record a charity registration, so it claims at the charity rate.</p>
        )}
        {draft.publicServiceBody === "npo" && (
          <div className="sales-tax-funding">
            <h3 className="sales-tax-funding__title">Government funding</h3>
            <p className="settings-section__hint">
              A non-profit qualifies when government funding is at least {QUALIFYING_FUNDING_PERCENT}% of its total revenue for the year, or for the two
              years before it combined. For the second fiscal year, use the first year as the comparison. Count grants and contributions from federal, provincial and municipal governments, First Nations bands and
              government-run funding bodies. Payments for goods or services you sell aren't funding.
            </p>
            {draft.funding.length === 0 && <p className="muted">No years entered yet.</p>}
            <ul className="sales-tax-funding__list">
              {draft.funding.map((year, index) => {
                const parsed = parsedFunding[index];
                const percent = parsed.governmentFundingCents != null && parsed.totalRevenueCents ? fundingPercent({ governmentFundingCents: parsed.governmentFundingCents, totalRevenueCents: parsed.totalRevenueCents }) : null;
                return (
                  <li key={year.key} className="sales-tax-funding__row">
                    <Field label="Fiscal year ending">
                      <DatePicker value={year.fiscalYearEnd} onChange={(value) => setYear(year.key, { fiscalYearEnd: value })} disabled={disabled} placeholder="Year end" />
                    </Field>
                    <Field label="Government funding">
                      <input className="input input--money" inputMode="decimal" value={year.government} onChange={(event) => setYear(year.key, { government: event.target.value })} disabled={disabled} placeholder="0.00" />
                    </Field>
                    <Field label="Total revenue">
                      <input className="input input--money" inputMode="decimal" value={year.total} onChange={(event) => setYear(year.key, { total: event.target.value })} disabled={disabled} placeholder="0.00" />
                    </Field>
                    <span className="sales-tax-funding__percent" aria-live="polite">
                      {percent == null ? "—" : `${percent.toFixed(1)}%`}
                    </span>
                    <button type="button" className="btn btn--ghost btn--sm btn--icon sales-tax-funding__remove" aria-label={`Remove the year ending ${year.fiscalYearEnd ? formatDate(year.fiscalYearEnd) : index + 1}`} disabled={disabled} onClick={() => set({ funding: draft.funding.filter((row) => row.key !== year.key) })}>
                      <X size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
            <button type="button" className="btn btn--sm" disabled={disabled || draft.funding.length >= 6} onClick={() => set({ funding: [...draft.funding, { key: fundingKey(), fiscalYearEnd: "", government: "", total: "" }] })}>
              <Plus size={12} aria-hidden="true" /> Add a year
            </button>
            {tried && fundingProblem && <p className="field__error" role="alert">{fundingProblem}</p>}
            <details className="sales-tax-guidance">
              <summary>Is a student levy government funding?</summary>
              {overview.studentLevyGuidance.map((sentence) => <p key={sentence}>{sentence}</p>)}
            </details>
          </div>
        )}
      </section>

      {!canEdit && <Banner tone="info">Directors can change the sales tax settings.</Banner>}
      <div className="books-settings__actions">
        {dirty && (
          <button type="button" className="btn" onClick={() => setDraft(draftOf(overview))} disabled={saving}>
            Discard changes
          </button>
        )}
        <button type="button" className="btn btn--accent" onClick={() => void submit()} disabled={disabled || !dirty}>
          {saving ? "Saving…" : "Save settings"}
        </button>
      </div>
    </div>
  );
}
