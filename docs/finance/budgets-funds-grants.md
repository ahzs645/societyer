# Budgets, statements by fund and grant money

This page explains how Societyer handles budgets, restricted funds and grant money. It also points to the standards the reports follow. These are working notes for the people who keep the books and for reviewers. They are not accounting or legal advice.

## Sources

- The Accounting Standards for Not-for-Profit Organizations are in the CPA Canada Handbook – Accounting, Part III. [Accounting Standards Board summary](https://frascanada.ca/en/acsb/meetings-and-events/april-15-2026)
  - **Section 4400, Financial statement presentation by not-for-profit organizations.** It requires a statement of financial position, a statement of operations, a statement of changes in net assets and a statement of cash flows. It also requires net assets to be shown by category: invested in capital assets, internally restricted, externally restricted (including endowments) and unrestricted.
  - **Section 4410, Contributions: revenue recognition.** It offers two methods, the deferral method and the restricted fund method. Under the deferral method, restricted contributions for future expenses are deferred and recognized as revenue in the same periods as the related expenses. Endowment contributions go directly to net assets.
  - **Section 4470, Disclosure of allocated expenses by not-for-profit organizations.** When expenses are reported by function and some are allocated across functions, this section requires the allocation policy and the amounts to be disclosed.
- **BC Societies Act**, SBC 2015, c. 18. [BC Laws](https://www.bclaws.gov.bc.ca/civix/document/id/complete/statreg/15018_01)
  - **s. 35(1)–(3).** The directors present the financial statements for the previous financial year, and any auditor's report, at each annual general meeting. The period the statements cover must end no more than six months before the meeting.
  - **s. 36, with Societies Regulation ss. 8–9.** The financial statements include a remuneration note. Section 196 exempts member-funded societies from s. 36.
  - **Societies Regulation**, BC Reg 216/2015. It sets what the financial statements must contain. A society chooses an accounting framework, and for most societies that is ASNPO.

## Budgets

**Where:** Finance → Books → Budgets (`/app/financials/budgets`).

**What a budget line holds:**
- A fiscal year and a name.
- An annual amount.
- Optionally:
  - a ledger account
  - a program code
  - a fund
  - a grant

  A line that has a program, fund or grant must also have an account, so the comparison knows which posted lines to count.

**Spreading a line over the months:**
- **Evenly:** the annual amount is split across 12 months. Leftover cents go to the first months, so the months always add back to the annual amount.
- **By a pattern:** each month gets a relative share. For example, 2 means twice the share of 1, and 0 means nothing that month. The annual amount is divided in those proportions, with leftover cents given out by the largest remainder.
- **Month by month:** each month's amount is entered directly, and the annual amount is their total.

**Code and labels:**
- The spreading code is in `shared/budgetPhasing.ts`.
- A fiscal-year label names the year the fiscal year *ends*, such as "2026" or "2025-2026". The society's fiscal year end sets the months.
- When an annual amount changes elsewhere, such as in the budget grid on the Financials page, the stored pattern is kept and re-scaled to the new amount.

**Budget vs actual:**
- Shown in Reports → Budget vs actual. The Statement of operations also has a "Compare with budget" switch.
- Columns are actual, budget, difference in dollars and difference as a percentage.
- The report can cover one month, the year to date or a custom range.
- A month the range only partly covers counts its budget by its share of days.
- A positive difference is always good news: more revenue, or less spending, than planned.
- The percentage is the difference divided by the budget. It is left blank when nothing was budgeted.
- Rows can be grouped by program, fund or grant.
- The comparison is built in `shared/budgetVsActual.ts`. It reads the same paged books snapshot the other reports use.

## Statements by fund (ASNPO 4400)

**Where:** Reports → By fund.

**Columns:**
- By default there is one column for each kind of fund (unrestricted, internally restricted, externally restricted and endowment), plus a total.
- You can switch to one column per fund instead.
- A journal line with no fund counts as unrestricted.
- Each fund's kind is set in the fund register on the accounting workbench. A fund recorded before kinds existed is treated as externally restricted.

**The statements:**
- **Statement of operations by fund:** revenue and expenses by column, with excess or shortfall.
- **Statement of financial position by fund:** assets, liabilities and net assets by column.
  - When a fund's assets and liabilities were recorded in another column, for example cash held in the operating bank account, a calculated row called "Owed between funds" balances each column.
  - The row nets to zero in the total.
- **Changes in net assets:** for each column, beginning balance, excess or shortfall, transfers between funds, other changes and ending balance.
  - Closing entries are excluded, so the excess for the year is not counted twice.
  - These are entries with source `closing`, `year_end_close`, `year_end_closing` or `closing_entry`.
- **Expenses by function:** expenses by program, administration and fundraising.
  - A program code starting with Admin, Administration, Management, G&A, Governance or Overhead counts as administration. One containing Fundraising counts as fundraising. Lines with no program are shown as not assigned.
  - Other program codes count as programs.
  - When expenses are allocated across functions, ASNPO 4470 requires disclosing the allocation policy.

**Code:**
- The statements are built in `shared/fundStatements.ts`.
- `netAssetsByFund()` is the one place that computes each fund's net assets at a date. The year-end close should reuse it, so the closing entry and the statements agree.

### Transfers between funds

Transfers are listed on the By fund report. Each one:
- moves net assets from one fund to another, debiting the source fund's net-asset account and crediting the destination's, tagged with both funds;
- starts as a draft;
- must record its approval before it can be posted. The approval is a carried board motion, a completed written resolution, or a note saying where it was approved. Under ASNPO 4400, interfund transfers are presented on the statement of changes in net assets, and board approval is the usual evidence for internally restricted amounts;
- posts a journal entry with source `interfund_transfer`, which can be voided later.

## Grant budgets and money received ahead of spending (ASNPO 4410)

**Where:** each grant's page has a Budget and spending section.

**Budget lines:**
- Each line has a name, an amount and the expense accounts it is spent from.
- A line can be marked as not counting toward revenue, for example the society's own matching contribution.
- Lines can be copied from the grant's use of funds.

**What counts as the grant's spending:**
- posted journal lines tagged with the grant;
- posted journal lines tagged with a fund that is linked to the grant.

Spending on an account outside every budget line shows as "Spending outside the budget".

**Deferral method:** choose a liability account (deferred contributions) and an income account (grant revenue). At a chosen date:

- **received** = credits to the deferred account plus credits to income accounts, on lines for this grant
- **recognized so far** = credits to income accounts on lines for this grant
- **eligible spending** = expense debits on the eligible budget lines' accounts (on any expense account when there are no lines)
- **revenue should be** = the lesser of received and eligible spending, and never below zero
- **adjustment** = revenue should be − recognized so far

The release is semi-automatic:
- The grant page shows the review.
- Someone with Director access posts it. Before posting, the figures are worked out again, and nothing posts if they have changed since the review.
- The journal entry uses source `grant_deferral` and is tagged with the grant.
- A negative adjustment moves revenue that was recognized too early back to deferred contributions.
- Posting respects the books' close date.
- A release can be undone, which voids its entry.

The code is in `shared/grantFinance.ts` and `shared/functions/fundAccounting.ts`.

### Funder report downloads

- **Funder report (CSV):**
  - grant, funder and the "through" date;
  - budget, spent, remaining and percent used for each line, plus money received;
  - then every transaction behind each line.
- The **Canada Summer Jobs payroll worksheet** is available to payroll-record readers for grants identified as Canada Summer Jobs. It reports funded hours and wages, finalized payroll within the funded dates, recorded employer costs and pay periods that need to be split at the boundary. The wage estimate is limited by recorded wages, worked hours at the funded rate and planned funded wages.
- Use the signed agreement to confirm eligible wage and mandatory employer costs, including the minimum-wage limit on employer costs where applicable. [Canada Summer Jobs payment process](https://www.canada.ca/en/employment-social-development/services/funding/canada-summer-jobs/manage-agreement/payment-process.html) and [funding rules](https://www.canada.ca/en/employment-social-development/services/funding/canada-summer-jobs/applicant-guide/about.html)

## Checks

`tsx scripts/check-budgets-funds-grants.ts` (`test:budgets-funds-grants`) runs on synthetic data. It checks:
- spreading and largest-remainder rounding;
- variance signs and percentages;
- fund columns and the "Owed between funds" balancing row;
- the changes-in-net-assets roll-forward;
- deferral release and reversal math;
- the grant budget report and the CSJ caps;
- the post and undo flows for releases and transfers, through the portable handlers.

`playwright.budgets-funds-responsive.config.ts` runs the screens at desktop, 390 px and 360 px touch widths.

## Not covered

- **Closing entries:** the year-end close builds these. It should use `netAssetsByFund()` and the closing source names listed above.
- **Restricted fund method:** recognition under ASNPO 4410's restricted fund method is not automated. Societies using it can keep each grant in its own externally restricted fund and record revenue directly.
- **Invested in capital assets:** this category is not split out as its own column. Use an internally restricted fund if the board tracks it.
