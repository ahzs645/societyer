# Societyer payroll implementation and interface review

Reviewed December 2, 2026 against the supplied B.C. payroll proposal. The checkout started at `7416f42d`. The proposal describes the earlier `ab98d28` revision. Chromium exercised the application's IndexedDB runtime at desktop and emulated touch sizes. The results below include the register and design fixes in this checkout.

## Follow-up on main

The newer register protects the provider’s original amounts and notes. An imported run now has its own editable **Register note**. Clearing the annotation or saving an ordinary manual run preserves the financial record. The original browser and native evidence below documents the checkout that was audited.

**Manual entry is available in a new workspace.** Finance editors can open **Payroll → New pay run** and store payroll without a licensed connection, external arrangements, a CRA PDOC comparison or professional sign-off. The settings drawer accepts any of those records independently. The register and planner surface an explicitly recorded open difference without blocking payroll entry. [Manual entry and optional provider setup](../../payroll-provider-setup.md)

**External verification is still open.** The provider tests used synthetic credentials and responses. The audit did not exercise a licensed workspace connection or find an actual CRA Payroll Deductions Online Calculator comparison or a Canadian payroll professional’s sign-off. Employee deposits, remittance payments and agency submissions take place externally. Societyer can retain the resulting records and confirmations.

| Follow-up verification | Evidence |
| --- | --- |
| Manual storage | In an empty workspace, a finance editor saved and reopened a pay run, edited its note, recorded a synthetic CRA payment receipt with its RP account, and saved a draft T4 and an ROE to issue. The Convex check verified the payroll settings table still had no row for that workspace and the provider had received zero calls. It also verified that a later open PDOC difference allowed another pay run to be saved. [Storage and payment checks](../../../scripts/check-payroll-setup.ts) · [Browser scenarios](../../../tests/payroll-calculation.spec.ts) |
| Optional arrangements and reviews | A finance editor saved external procedures, recorded an open PDOC difference, reconciled it, recorded a synthetic sign-off and cleared its reference. Reloading retained the values and showed the incomplete sign-off as partially recorded. Empty fields had no pending status. [Desktop settings](design/setup-1440-light.png) · [Phone settings](design/setup-390-dark.png) |
| Provider connections | The hosted action and catalog were exercised against the Convex test runtime with a synthetic Deel transport. Tests covered sandbox and production request construction, pagination, empty results, rejected credentials, throttling, malformed or foreign-account results and permission denials. A second test definition supplied different authentication, a POST lookup and a different response mapping. [Executable contract tests](../../../scripts/check-payroll-setup.ts) |
| Native storage and access | A separate isolated Convex backend exercised the public schema and functions. Legacy and partial settings saves retained existing evidence. Configuring and removing a synthetic deployment credential changed the visible connection state. A finance reader could see that status, and the action denied them a provider lookup. A manual run saved, and editing or clearing a register annotation preserved the original imported employee lines and provider memo. |
| Calculations and shared interfaces | The payroll, payroll operations and cost-planning test suites passed. The portable manifest, local write parity, route checks, CSS tokens and record-table checks passed. The shared CSS check identified two undefined spacing-token references in the sales-tax layout, which now use the standard 16-pixel token. |

The initial pass covered 12 register, calculator tools, setup and provider checks and three more navigation checks across the calculator and related finance pages. The manual-entry follow-up passed 15 browser cases at 1440, 390 and 360 pixels. Each size exercised a fresh pay run and remittance receipt, draft slips and ROEs, CSV import, optional review records and the provider controls. The production build passed.

Eight comparisons at 320, 390, 768 and 1440 pixels in light and dark themes found matching typography and input styling for new and existing settings fields. The drawer stayed within each viewport. Both the external-arrangements and optional provider disclosures met the 44-pixel touch target. [Setup measurements](design/setup-measurements.json)

The browser provider-control test uses a synthetic transport to exercise a denied request, a successful retry, pagination and an unassigned provider in the same drawer components used by hosted workspaces. [Browser scenarios](../../../tests/payroll-calculation.spec.ts)

## Implementation and worked cases

| Area | What the review verified |
| --- | --- |
| B.C. earnings | Work-date minimum wage, daily and weekly overtime, statutory holiday pay, sick days, vacation entitlement and pay, fifth-year adjustments and final-pay timing. A 13-hour day at $25 produced $400. |
| Canadian deductions | Payment-date selection of the January and July 2026 CRA editions, Options 1 and 2, bonuses, 26/27-pay years, same-employer year-to-date balances and contribution limits. The proposal's $2,000 example produced $110.99 employee CPP, $32.60 employee EI, $110.99 employer CPP and $45.64 employer EI. Gross plus those employer contributions was $2,156.63. |
| Employer costs and planning | Documented WorkSafeBC rates and worker limits, EHT with qualifying nonprofit locations, vacation, benefits, pension and allocations. Semester forecasts and actual posted outflows were checked separately. |
| Register and CRA deadlines | Two provider runs sharing the same dates imported separately. A missing deduction required explicit zero confirmation. The regular run retained two employees, $300 combined withholding and $4 CPP2 on each side. Reimporting the same file skipped both existing runs. The 2026 T4 deadline fixture produced March 1, 2027. |
| Calculation to ledger and statement | A reviewed TD1 change in the browser moved net pay from $167.28 to $142.78. The saved calculation, register and downloaded pay statement agreed. The posted journal contained $216.82 on both sides. A later profile change left the finalized statement reproducible. |
| Reporting and operations | Browser workflows exercised remittances and partial settlement, reviewed TD1 evidence, vacation and ROE follow-up. The generated T4, T4A/T619 and ROE files passed validation against the bundled official schemas. |

## Register fixes on the audited checkout

The drawer used to send an empty internal correction ID on ordinary saves. Both a manual create and an imported run's note edit failed. It now omits the optional ID when blank. Clearing an existing note now sends an explicit empty value so that the backend removes the old text.

The browser regression imports a regular and a bonus run on the same date, changes and clears the regular run's note, enters a manual run, and reloads to verify the stored values. A separate isolated native Convex check exercised the actual register mutations and schema. It also verified insurable hours and correction links using both an internal ID and a provider's original run ID. All records used in this review were synthetic. [Browser result](fixed-browser-register-result.json) · [Native Convex result](fixed-native-register-result.json) · [Repeat import result](native-import-result.json)

## Design and navigation

The calculator now uses Societyer's shared page header and tabs. The payroll tools use the shared labeled checkbox and text-link styling. Touch measurements on the calculator showed 44 pixels for the settings link and 40 pixels for labeled tool checkboxes.

Five screens were compared at 320, 390, 768 and 1440 pixels in light and dark themes. The calculator, supporting tools, register, employee list and semester planner used matching heading typography at each width. All 40 comparisons passed the layout checks, including page width and header action containment. Keyboard navigation, visible focus and touch selection were exercised. [Desktop calculator](design/calculator-1440-light.png) · [Phone calculator](design/calculator-390-dark.png) · [Phone register](design/register-390-dark.png) · [Measurements](design/results.json)

## Scope for live use

Native deductions cover ordinary B.C. employment with 2026 payment dates. Other provinces, years and exceptional employment policies require their own reviewed rules. The application imports provider CSVs and retains employer-reviewed TD1 evidence. Licensed provider APIs and employee-certified electronic TD1 submission are separate capabilities. Deposits, remittance payments and agency submission take place outside Societyer. Paid-run reversals require a separate repayment or cancellation workflow.

The payroll mileage calculator takes the employee's earlier business kilometres as input. WorkSafeBC assessment notices are recorded separately from payroll. The review found no automatic annual trip carry-forward into the payroll calculator, annual notice-to-payroll reconciliation, recorded comparison against CRA's Payroll Deductions Online Calculator, or sign-off by a Canadian payroll professional. [Implementation and test map](../../payroll-implementation-coverage.md) · [Reviewed CRA editions](../../../shared/payrollRates/README.md)

## Test results on the audited checkout

All 61 browser scenario and viewport executions passed.

| Browser suite | Passed |
| --- | ---: |
| Payroll register, calculation, rules and TD1 | 24 |
| CRA remittances | 9 |
| ROE workflow | 9 |
| Settings through statement and ledger | 2 |
| Filing exports | 3 |
| Vacation leave | 2 |
| Employer health tax | 1 |
| TD1 PDF parsing | 2 |
| Semester planning | 3 |
| Semester planning at desktop and phone widths | 3 |
| All payroll sections and connected finance pages | 3 |

The payroll calculation and operations suites, planner calculations, frontend and Convex type checks, CSS token and record-table checks, route coverage and production build passed. An earlier concurrent shell run and a planner scenario reached their wall-clock limits. The shell passed on rerun with its standard limit. The final planner run used a longer overall time allowance with the same assertions.

[Browser test results](browser-tests.json) · [Sample finalized statement](propagated-frozen-pay-statement.pdf) · [Statement and ledger evidence](data-flow-evidence.json)
