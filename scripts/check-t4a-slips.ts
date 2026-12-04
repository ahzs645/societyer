// T4A slips from what was paid: a vendor's payments for a calendar year
// counted by payment date (not bill date), with vendor credits, write-offs
// and payments that came back left out and refunds taken off; the $500
// threshold; missing SIN/BN and address flags; the slip's box amounts; and
// SIN/BN checks and masking.
import assert from "node:assert/strict";
import {
  billPaymentsInYear,
  maskTaxNumber,
  payeeKey,
  splitPersonName,
  t4aSlipAmounts,
  t4aYearRows,
  taxNumberProblem,
  T4A_REPORTING_THRESHOLD_CENTS,
  type T4aPayment,
  type T4aVendor,
} from "../shared/t4aSlips";

const bills = [
  {
    vendorId: "v-design",
    billNumber: "D-1",
    // Billed in December 2025, paid in January 2026: counts in 2026.
    payments: [{ key: "p1", date: "2026-01-10", amountCents: 30_000, method: "cheque" }],
  },
  {
    vendorId: "v-design",
    billNumber: "D-2",
    payments: [
      { key: "p2", date: "2026-03-01", amountCents: 25_000, method: "e_transfer" },
      // Came back: reversed, so it isn't counted.
      { key: "p3", date: "2026-04-01", amountCents: 10_000, method: "eft", reversedDate: "2026-04-05" },
      // A vendor credit is not a payment.
      { key: "c1", kind: "credit", date: "2026-04-10", amountCents: 5_000, method: "credit" },
      { key: "w1", kind: "write_off", date: "2026-04-11", amountCents: 1_000, method: "write_off" },
      // A refund from the vendor comes off.
      { key: "r1", kind: "refund", date: "2026-05-01", amountCents: 2_000, method: "cheque" },
    ],
  },
  {
    vendorId: "v-design",
    billNumber: "D-0",
    // Paid in 2025: not in 2026.
    payments: [{ key: "p0", date: "2025-12-30", amountCents: 99_900, method: "cheque" }],
  },
  { vendorId: "v-speaker", billNumber: "S-1", payments: [{ key: "s1", date: "2026-06-01", amountCents: 50_000, method: "cheque" }] },
  { vendorId: null, billNumber: "X", payments: [{ key: "x", date: "2026-06-01", amountCents: 1, method: "cash" }] },
];

const payments = billPaymentsInYear(bills, 2026);
assert.deepEqual(
  payments.map((payment) => [payment.vendorId, payment.date, payment.amountCents]),
  [
    ["v-design", "2026-01-10", 30_000],
    ["v-design", "2026-03-01", 25_000],
    ["v-design", "2026-05-01", -2_000],
    ["v-speaker", "2026-06-01", 50_000],
  ],
  "by payment date; reversed payments, credits and write-offs out; refunds negative",
);

const vendors: T4aVendor[] = [
  { _id: "v-design", name: "Pixel Studio", legalName: "Jordan Lee", givenName: "Jordan", surname: "Lee", paymentKind: "fees_for_services", recipientType: "individual", address: { line1: "1 Main St", city: "Prince George", province: "BC", country: "CAN", postalCode: "V2L 1A1" }, taxNumberMasked: "SIN ••• ••• 046" },
  { _id: "v-speaker", name: "Guest Speaker", paymentKind: "honorarium", recipientType: "individual", address: null, taxNumberMasked: null },
  { _id: "v-quiet", name: "Small Jobs Co", paymentKind: "fees_for_services", recipientType: "business", address: null, taxNumberMasked: "BN ending 0001" },
];
const extra: T4aPayment[] = [
  { vendorId: "v-speaker", source: "payout", date: "2026-07-01", amountCents: 1_000, label: "Payout" },
  // A reimbursement is listed but not counted.
  { vendorId: "v-speaker", source: "claim", date: "2026-07-02", amountCents: 20_000, label: "Travel" },
  { vendorId: "v-quiet", source: "bill", date: "2026-08-01", amountCents: T4A_REPORTING_THRESHOLD_CENTS, label: "Bill Q" },
];
const rows = t4aYearRows(vendors, [...payments, ...extra], 2026);
const byId = Object.fromEntries(rows.map((row) => [row.vendor._id, row]));
assert.equal(byId["v-design"].reportableCents, 53_000, "300 + 250 - 20 refund");
assert.equal(byId["v-design"].overThreshold, true);
assert.equal(byId["v-design"].missingTaxNumber, false);
assert.equal(byId["v-design"].missingAddress, false);
assert.equal(byId["v-speaker"].reportableCents, 51_000, "bill payment plus payout; the reimbursement isn't counted");
assert.equal(byId["v-speaker"].claimCents, 20_000);
assert.equal(byId["v-speaker"].missingTaxNumber, true);
assert.equal(byId["v-speaker"].missingAddress, true);
assert.equal(byId["v-quiet"].reportableCents, 50_000);
assert.equal(byId["v-quiet"].overThreshold, false, "exactly $500 is not more than $500");
assert.deepEqual(rows.map((row) => row.vendor._id), ["v-design", "v-speaker", "v-quiet"], "largest first");
assert.equal(t4aYearRows(vendors, billPaymentsInYear(bills, 2025), 2025).find((row) => row.vendor._id === "v-design")?.reportableCents, 99_900, "another year counts its own payments");

assert.deepEqual(t4aSlipAmounts(byId["v-design"]), { fees: "530.00", other: "0.00", commission: "" }, "fees for services: box 048");
assert.deepEqual(t4aSlipAmounts(byId["v-speaker"]), { fees: "0.00", other: "510.00", commission: "" }, "honorarium: box 028");
assert.deepEqual(t4aSlipAmounts({ vendor: { ...vendors[0], paymentKind: "commissions" }, reportableCents: 12_345 }), { fees: "0.00", other: "0.00", commission: "123.45" });

assert.equal(taxNumberProblem("individual", "046 454 286"), null, "a valid SIN");
assert.match(taxNumberProblem("individual", "046 454 287") ?? "", /isn't valid/);
assert.match(taxNumberProblem("individual", "12345") ?? "", /nine digits/);
assert.equal(taxNumberProblem("business", "123456789 RZ0001"), null);
assert.match(taxNumberProblem("business", "123456789") ?? "", /business number/);
assert.equal(maskTaxNumber("individual", "046 454 286"), "SIN ••• ••• 286");
assert.equal(maskTaxNumber("business", "123456789RZ0001"), "BN ending 0001");
assert.doesNotMatch(maskTaxNumber("individual", "046454286"), /046454/, "the full SIN never shows");
assert.deepEqual(splitPersonName("Jordan Q. Lee"), { givenName: "Jordan Q.", surname: "Lee" });
assert.equal(payeeKey("Pixel Studio Inc."), payeeKey("pixel studio"));

console.log("T4A slip checks passed");
