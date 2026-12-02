# Year-end close and accountant hand-off

Open **Finance → Books → Year-end close** to review the fiscal year's trial balance, adjustments, and proposed closing entry. Posting the entry moves income and expenses into net assets, with a separate allocation for each fund. After reviewing the posted entry, lock the year through its end date in **Books settings**.

- **Treasurer** can maintain the books, approve another person's adjustments, post the closing entry, and manage finance settings.
- **Bookkeeper** can enter transactions, bills and invoices and propose adjustments for approval.
- **Accountant** can read and export the books and propose adjustments for approval. A separate approver posts the approved adjustments.

**Book changes** shows the 100 most recent recorded changes. **Changes after close** lists recorded changes affecting a closed period. An entry's **History** panel shows its own changes. The hand-off ZIP includes the trial balance, general ledger, adjustments, tax account mappings and a list of any linked supporting documents the exporter can access.

## Tax worksheets

GIFI schedules summarize financial statements for T2 preparation. Confirm account codes and filing applicability against [the CRA's GIFI guide](https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/rc4088/general-index-financial-information-gifi.html) and [T2 filing requirements](https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/corporations/corporation-income-tax-return/who-file-a-corporation-income-tax-return.html).

The T1044 worksheet groups available book amounts. Enter gross disposal proceeds and verify remuneration paid from the supporting records. See [the CRA's T1044 guide](https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/t4117/income-tax-guide-non-profit-organization-information-return.html).

The T3010 worksheet uses recorded charity registration at the period end. Verify the full reporting period and confirm the receipt status of gifts, grant sources and disbursement recipients before assigning Schedule 6 codes. See [the CRA's T3010 guide](https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/t4033/t4033-completing-registered-charity-information-return.html).

## Verification

Run `npm run test:finance-close` for the permissions, approval, posting and reversal checks. Run `npm run test:responsive-finance-close` for the desktop and touch browser workflows.
