import { useEffect, useRef, useState } from "react";
import { useConvex } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { splitPersonName } from "../../../shared/t4aSlips";
import type { PayrollFilingPerson } from "../../../shared/payrollReporting";
import { t4aHandoffKey, type T4aYearData } from "./VendorT4aYear";

/** One T4A recipient row in the payroll T4A export's shape. */
export type T4aRecipientRow = {
  employeeId: string;
  fees: string;
  other: string;
  tax: string;
  pension: string;
  lump: string;
  commission: string;
  annuity: string;
  confirmed: boolean;
  corporation: boolean;
  corporationName: string;
  businessNumber: string;
  extra: never[];
};

export type T4aVendorImport = { row: T4aRecipientRow; identity: PayrollFilingPerson };

/** A flagged vendor as a T4A recipient: amounts by box, the name and address; the SIN or BN is entered in the export. */
export function recipientFromVendor(row: T4aYearData["rows"][number]): T4aVendorImport {
  const vendor = row.vendor;
  const id = `vendor-${vendor._id}`;
  const business = vendor.recipientType === "business";
  const names = vendor.givenName || vendor.surname ? { givenName: vendor.givenName ?? "", surname: vendor.surname ?? "" } : splitPersonName(vendor.legalName || vendor.name);
  const address = vendor.address ?? { line1: "", city: "", province: "", country: "CAN", postalCode: "" };
  return {
    row: {
      employeeId: id,
      fees: row.slip.fees,
      other: row.slip.other,
      tax: "0.00",
      pension: "",
      lump: "",
      commission: row.slip.commission,
      annuity: "",
      confirmed: false,
      corporation: business,
      corporationName: business ? vendor.legalName || vendor.name : "",
      businessNumber: "",
      extra: [],
    },
    identity: { employeeId: id, givenName: business ? "" : names.givenName, surname: business ? "" : names.surname, initial: "", sin: "", address: { ...address, line2: address.line2 ?? "" } },
  };
}

/**
 * In the payroll T4A export: adds the vendors flagged for a T4A (chosen on
 * Vendors > Year-end T4A, or all of them over $500) as recipients for review.
 * Their SIN or business number stays in the vault: it is entered here by
 * someone who may see it, so the export never reads it from the vault.
 */
export function VendorT4aImport({ societyId, year, existing, onImport }: { societyId: string; year: number; existing: readonly string[]; onImport: (rows: T4aVendorImport[]) => void }) {
  const convex = useConvex();
  const [state, setState] = useState<{ busy: boolean; message: string }>({ busy: false, message: "" });
  const auto = useRef(false);

  const load = async (fromHandoff: boolean) => {
    setState({ busy: true, message: "" });
    try {
      const data = (await convex.query(api.bills.t4aYear, { societyId: societyId as Id<"societies">, year })) as T4aYearData;
      let chosen: string[] | null = null;
      if (fromHandoff) {
        try {
          const raw = window.sessionStorage.getItem(t4aHandoffKey(societyId, year));
          chosen = raw ? (JSON.parse(raw) as string[]) : null;
          window.sessionStorage.removeItem(t4aHandoffKey(societyId, year));
        } catch {
          chosen = null;
        }
      }
      const rows = data.rows
        .filter((row) => (chosen ? chosen.includes(row.vendor._id) : row.overThreshold))
        .filter((row) => !existing.includes(`vendor-${row.vendor._id}`))
        .map(recipientFromVendor);
      onImport(rows);
      const missing = data.rows.filter((row) => rows.some((item) => item.row.employeeId === `vendor-${row.vendor._id}`) && (row.missingAddress || row.missingTaxNumber)).length;
      setState({
        busy: false,
        message: rows.length
          ? `Added ${rows.length} vendor${rows.length === 1 ? "" : "s"} paid in ${year}. Enter each SIN or business number, check the amounts and confirm each recipient.${missing ? ` ${missing === 1 ? "1 still needs" : `${missing} still need`} an address or tax number on the vendor.` : ""}`
          : `No vendor flagged for a T4A was paid more than $500 in ${year}, or they're already listed.`,
      });
    } catch (error) {
      setState({ busy: false, message: error instanceof Error ? error.message : "The vendors couldn't be loaded." });
    }
  };

  useEffect(() => {
    if (auto.current) return;
    const asked = new URLSearchParams(window.location.search).get("t4aVendors");
    if (asked && Number(asked) === year) {
      auto.current = true;
      void load(true);
    }
    // Once per visit, for the year the Vendors page asked for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year]);

  return (
    <div className="vendor-t4a-import">
      <button type="button" className="btn btn--sm" disabled={state.busy} onClick={() => void load(false)}>
        {state.busy ? "Adding vendors…" : `Add vendors flagged for a T4A (over $500 in ${year})`}
      </button>
      {state.message && <p role="status" className="muted">{state.message}</p>}
    </div>
  );
}
