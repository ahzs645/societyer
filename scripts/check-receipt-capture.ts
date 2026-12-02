// Receipt capture: reading Canadian receipts and bills from synthetic text
// (GST + PST, HST, tax-included totals, French, US dollars, forwarded email,
// card slips), merging sources, the optional AI reply parser, and the
// category suggestion from rules and vendor history.
import assert from "node:assert/strict";
import {
  confidenceLevel,
  fieldValues,
  manualFields,
  mergeReceiptFields,
  moneyOnLine,
  parseAiReceiptReply,
  prepareReceiptText,
  readReceiptText,
  cleanReceiptValues,
} from "../shared/receiptExtraction";
import { suggestReceiptCategory } from "../shared/receiptSuggestions";

const values = (text: string, options: Parameters<typeof readReceiptText>[1] = {}) => fieldValues(readReceiptText(text, options).fields);

/* ------------------------------------------------ money tokens */

assert.deepEqual(moneyOnLine("Total $1,234.56").map((m) => m.cents), [123456]);
assert.deepEqual(moneyOnLine("GST 5% 2.50").map((m) => m.cents), [250], "a rate is not money");
assert.deepEqual(moneyOnLine("Sous-total 12,34 $").map((m) => m.cents), [1234], "French decimals");
assert.deepEqual(moneyOnLine("Qty 2 @ 3.00 6.00").map((m) => m.cents), [300, 600]);
assert.deepEqual(moneyOnLine("Store 0042 Reg 3").map((m) => m.cents), [], "numbers without cents are not money");
assert.deepEqual(moneyOnLine("Paid $40").map((m) => m.cents), [4000], "whole dollars with a $ sign");

/* ------------------------------------------------ BC receipt: GST + PST that add up */

const bcHardware = `HILLCREST HARDWARE
1234 Main St, Vancouver BC V5K 0A1
Tel 604-555-0199
GST# 123456789 RT0001
Date: 2026-10-12 14:33
Receipt #: 004512
Deck screws         24.99
Wood stain          19.99
SUBTOTAL            44.98
GST 5%               2.25
PST 7%               3.15
TOTAL               50.38
VISA ************4242  50.38`;
const bc = readReceiptText(bcHardware, { source: "pdf-text" });
assert.deepEqual(fieldValues(bc.fields), {
  vendor: "Hillcrest Hardware",
  date: "2026-10-12",
  invoiceNumber: "004512",
  currency: "CAD",
  subtotalCents: 4498,
  gstCents: 225,
  pstCents: 315,
  totalCents: 5038,
});
assert.equal(bc.balanced, true);
assert.equal(bc.taxIncluded, false);
assert.ok(bc.fields.totalCents!.confidence >= 0.92, "balanced totals are high confidence");
assert.equal(confidenceLevel(bc.fields.totalCents!.confidence), "high");
assert.equal(bc.fields.gstCents!.source, "pdf-text");
assert.ok(!prepareReceiptText("Card 4242 4242 4242 4242").includes("4242 4242"), "card numbers are masked before reading or storing");

/* ------------------------------------------------ Ontario HST */

const onHst = values(`Lakeshore Office Supply Ltd.
Invoice No: INV-2026-0931
Invoice Date: November 3, 2026
Due Date: December 3, 2026
Toner cartridge   2 x 64.00   128.00
Subtotal   128.00
HST 13%    16.64
Total Due  $144.64 CAD`);
assert.deepEqual(onHst, { vendor: "Lakeshore Office Supply Ltd.", date: "2026-11-03", invoiceNumber: "INV-2026-0931", currency: "CAD", subtotalCents: 12800, hstCents: 1664, totalCents: 14464 });

assert.equal(values("Atlantic Ferries\nGST/HST 15% 7.50\nSubtotal 50.00\nTotal 57.50").hstCents, 750, "GST/HST at 15% is HST");
assert.equal(values("Coastal Cafe\nSubtotal 10.00\nGST/HST 0.50\nTotal 10.50").gstCents, 50, "GST/HST at 5% (or no rate) is GST");

/* ------------------------------------------------ tax-included total */

const included = readReceiptText(`Northshore Parking
2026-09-30
Parking 2 hours
Total $12.00
Total includes GST of $0.57`);
assert.equal(included.taxIncluded, true);
assert.equal(included.fields.totalCents?.value, 1200, "an 'includes GST' line is not the total");
assert.equal(included.fields.gstCents?.value, 57);
assert.equal(included.fields.subtotalCents?.value, 1143, "subtotal is the total less included tax");
assert.ok(included.notes.some((note) => /included/.test(note)));

const inclPrices = readReceiptText("Island Transit\nDate 2026/08/14\nDay pass 11.25\nTotal 11.25\nGST included 0.54");
assert.equal(inclPrices.taxIncluded, true);
assert.equal(inclPrices.fields.gstCents?.value, 54);
assert.equal(inclPrices.fields.totalCents?.value, 1125);

/* ------------------------------------------------ generic "Tax" line named by its rate */

const genericTax = values("Valley Print Shop\nSubtotal 200.00\nTax 10.00\nTotal 210.00");
assert.equal(genericTax.gstCents, 1000, "a 5% generic tax line is GST");
assert.equal(values("Valley Print Shop\nSubtotal 200.00\nSales tax 26.00\nTotal 226.00").hstCents, 2600, "13% is HST");

/* ------------------------------------------------ disagreement lowers confidence */

const offBy = readReceiptText("Somewhere\nSubtotal 40.00\nGST 2.00\nTotal 45.00");
assert.equal(offBy.balanced, false);
assert.ok(offBy.fields.totalCents!.confidence <= 0.7);
assert.ok(offBy.notes.some((note) => /don't add up/.test(note)));

/* ------------------------------------------------ total without a total line */

const noTotal = readReceiptText("Kiosk\nSubtotal 20.00\nGST 1.00\nPST 1.40");
assert.equal(noTotal.fields.totalCents?.value, 2240, "subtotal plus taxes");
assert.equal(confidenceLevel(noTotal.fields.totalCents!.confidence), "medium");

/* ------------------------------------------------ US dollars, month-first slip date */

const usd = values("SKYLINE SOFTWARE INC\nOrder #A77812\n10/12/2026\nAnnual plan  USD 120.00\nTotal USD 120.00");
assert.equal(usd.currency, "USD");
assert.equal(usd.totalCents, 12000);
assert.equal(usd.date, "2026-10-12", "ambiguous slash dates are read month first");
assert.equal(usd.invoiceNumber, "A77812");
assert.equal(usd.vendor, "Skyline Software Inc");
const usdReading = readReceiptText("SKYLINE SOFTWARE INC\n10/12/2026\nTotal USD 120.00");
assert.equal(confidenceLevel(usdReading.fields.date!.confidence), "low", "an ambiguous date is a guess");

/* ------------------------------------------------ French receipt (Quebec) */

const qc = values("Librairie du Plateau\nDate : 2026-07-02\nSous-total 40,00 $\nTPS 2,00 $\nTVQ 3,99 $\nTotal 45,99 $");
assert.deepEqual(qc, { vendor: "Librairie du Plateau", date: "2026-07-02", currency: "CAD", subtotalCents: 4000, gstCents: 200, pstCents: 399, totalCents: 4599 });

/* ------------------------------------------------ forwarded email receipt */

const email = values(`---------- Forwarded message ---------
From: Harbour Ride Receipts <noreply@harbourride.example>
Date: Sat, Oct 3, 2026 at 9:14 PM
Subject: Your Saturday evening trip
To: treasurer@example.org

Thanks for riding, Sam
Trip fare 18.40
Booking fee 2.00
Subtotal 20.40
GST 1.02
Total CA$21.42`, { source: "email" });
assert.equal(email.vendor, "Harbour Ride");
assert.equal(email.date, "2026-10-03");
assert.equal(email.totalCents, 2142);
assert.equal(email.gstCents, 102);
assert.equal(email.currency, "CAD");

/* ------------------------------------------------ restaurant: tip after total, change, savings */

const restaurant = readReceiptText(`The Saffron Table
Server: Alex   Table 12
Date 2026-10-20
Subtotal 80.00
GST 4.00
PST 0.00
Total 84.00
Tip 12.00
Amount paid 96.00
You saved 5.00`);
assert.equal(restaurant.fields.totalCents?.value, 8400, "the total that balances, not the amount with tip");
assert.equal(restaurant.balanced, true);
assert.equal(restaurant.fields.pstCents?.value, 0, "a zero PST line is read as zero");

/* ------------------------------------------------ file name is the weakest source */

const withName = readReceiptText("Thank you for your visit", { fileName: "2026-10-12_Coastal-Hydro_161.38.pdf" });
assert.equal(withName.fields.vendor?.value, "Coastal Hydro");
assert.equal(withName.fields.vendor?.source, "file-name");
assert.equal(withName.fields.totalCents?.value, 16138);
assert.equal(confidenceLevel(withName.fields.totalCents!.confidence), "low");
const textBeatsName = readReceiptText("Coastal Hydro\nTotal 170.00", { fileName: "2026-10-12_Coastal-Hydro_161.38.pdf" });
assert.equal(textBeatsName.fields.totalCents?.value, 17000, "a labelled total outranks the file name");

/* ------------------------------------------------ merging sources and confirming */

const paperless = readReceiptText(bcHardware, { source: "paperless" }).fields;
const pdf = readReceiptText("Hillcrest Hardware\nTotal 50.38", { source: "pdf-text" }).fields;
const merged = mergeReceiptFields(pdf, paperless);
assert.equal(merged.totalCents?.source, "paperless", "the more confident reading wins");
const confirmed = mergeReceiptFields(merged, manualFields({ totalCents: 5000, vendor: "Hillcrest Hardware Ltd." }));
assert.equal(confirmed.totalCents?.value, 5000);
assert.equal(confirmed.totalCents?.source, "manual");
assert.equal(mergeReceiptFields(confirmed, paperless).vendor?.value, "Hillcrest Hardware Ltd.", "a confirmed value is never replaced by a reading");

assert.deepEqual(cleanReceiptValues({ vendor: "  A  B ", currency: "usd", totalCents: 100, gstCents: "" }), { vendor: "A B", currency: "USD", totalCents: 100 });
assert.throws(() => cleanReceiptValues({ date: "12/10/2026" }), /YYYY-MM-DD/);
assert.throws(() => cleanReceiptValues({ totalCents: -5 }), /zero or more/);
assert.throws(() => cleanReceiptValues({ totalCents: 1.5 }), /zero or more/);

/* ------------------------------------------------ AI reply parsing */

const ai = parseAiReceiptReply({ vendor: "Lakeshore", date: "2026-11-03", invoiceNumber: null, currency: "cad", subtotal: 128, gst: null, hst: "16.64", pst: null, total: 144.64, taxIncluded: false });
assert.deepEqual(fieldValues(ai.fields), { vendor: "Lakeshore", date: "2026-11-03", currency: "CAD", subtotalCents: 12800, hstCents: 1664, totalCents: 14464 });
assert.equal(ai.fields.totalCents?.source, "ai");
assert.ok(ai.fields.totalCents!.confidence < 0.8, "AI readings are never 'read clearly' on their own");
assert.deepEqual(fieldValues(parseAiReceiptReply({ date: "next Tuesday", total: -3, currency: "dollars" }).fields), {}, "malformed values are dropped");
assert.deepEqual(parseAiReceiptReply("not an object").fields, {});

/* ------------------------------------------------ category suggestion */

const rules = [
  { _id: "r1", name: "Hydro bills", priority: 1, enabled: true, conditions: [{ field: "payee" as const, operator: "contains" as const, value: "hydro" }], actions: { category: "Utilities", accountingAccountId: "acct-utilities" } },
  { _id: "r2", name: "Disabled", priority: 0, enabled: false, conditions: [{ field: "payee" as const, operator: "contains" as const, value: "hydro" }], actions: { category: "Wrong" } },
];
const byRule = suggestReceiptCategory({ vendor: "Coastal Hydro", totalCents: 16138 }, rules, []);
assert.equal(byRule?.category, "Utilities");
assert.equal(byRule?.accountingAccountId, "acct-utilities");
assert.equal(byRule?.source, "rule");
assert.match(byRule!.reason, /Hydro bills/);

const history = [
  { counterparty: "HILLCREST HARDWARE #12", category: "Supplies", amountCents: -2000 },
  { counterparty: "Hillcrest Hardware", category: "Supplies", amountCents: -4500 },
  { counterparty: "Hillcrest Hardware", category: "Repairs", amountCents: -9000 },
  { counterparty: "Other Store", category: "Meals", amountCents: -1000 },
  { counterparty: "Hillcrest Hardware", category: "Uncategorized", amountCents: -100 },
];
const byHistory = suggestReceiptCategory({ vendor: "Hillcrest Hardware", totalCents: 5038 }, rules, history);
assert.equal(byHistory?.category, "Supplies");
assert.equal(byHistory?.source, "history");
assert.match(byHistory!.reason, /2 of 3 earlier/);
assert.equal(suggestReceiptCategory({ vendor: "Brand New Vendor" }, rules, history), null);
assert.equal(suggestReceiptCategory({}, rules, history), null);

console.log("receipt capture checks passed");
