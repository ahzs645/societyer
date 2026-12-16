# Tables and everyday work in Societyer

December 15, 2026 · Second pass after [navigation and LegalKit](workspace-usability-review.md). The comparisons use the same synthetic workspace as the first pass.

**The design assumption** is that people on a phone want to identify the right record, see what needs attention and open it. People working across a larger table often need to compare values or act on multiple rows. Screen width can change the initial presentation. It should never silently change a saved view, approve a request or change a stored amount.

## Two places to see the difference

On a 390 × 844 phone the Documents register started about 623 px down the page. It now starts at about 298 px. **Quick access** still reports four items needing action. Expand it to see those items, recent documents and work in progress.

| Before | After |
| --- | --- |
| ![Document shortcuts and two visible register records](workspace-usability/documents-list-before.png) | ![Four pending actions in a compact summary above six visible records](workspace-usability/documents-list-after.png) |

On a 1440 px touch-enabled desktop the Grants table header moved from about 576 px to 403 px. The remaining balance stays above the tabs. Expand **Grant funds** for the award breakdown or use **View as table**. Use **More columns** for the additional register fields. Open either screenshot for a larger view.

| Before | After |
| --- | --- |
| [![Expanded funding chart and a grant table extending beyond its frame](workspace-usability/grants-register-before.png)](workspace-usability/grants-register-before.png) | [![Grant balance and a shorter list of columns with row actions in reach](workspace-usability/grants-register-after.png)](workspace-usability/grants-register-after.png) |

These measurements describe the demo at the illustrated sizes. They are not speed measurements or a user study. Badge counts and relative dates can change between sessions.

## What stays on screen

| Register | Keep prominent | Move out of the way when room runs short |
| --- | --- | --- |
| Agreements | Name, status, value, renewal due, signing authority and review | Kind, full term, then counterparty |
| Grants | Name, status, readiness, award, next action and due date | Committee, public intake, then sources |
| Documents | Name, category, review and outstanding work | Tags, linked count, then source system. Expand Quick access for queues. |
| Members | Person and membership state | Joined date, then email |
| Directors | Person, term end and consent issues | Term start and explanatory guidance |
| Meetings | Meeting name, date and status | Motion count, type, then location |
| Tasks | Task, state, assignment and due date | Goal, then committee |

This table describes priorities for the columns already enabled in an untouched built-in table. The same columns can matter differently on different pages. On a 768 px touch tablet with 708 px available, the Agreements table narrowed from 1,262 to 857 px and Grants from 1,368 to 950 px. A few columns still require sideways scrolling inside the table so dates, amounts and review information stay available.

- **More columns** and **Fewer columns** affect the current display. Options and Export list the folded fields. Searching brings the full selection back. Fields used to sort, filter, group or calculate totals stay available. Resizing while a cell has focus keeps that column open.
- A personal view or a manual column change takes precedence. Previewing a record uses the existing split-view rules. Other registers retain their existing column choices.
- On phones, the automatic card uses a title, a useful badge and up to two facts. A due date takes priority over a creation timestamp. Repeated titles, placeholder dashes and long notes give way to useful facts. A zero currency value and warnings such as Overdue remain meaningful. Dedicated phone cards can show different information.
- A preview identifies where the next button goes, such as **Open agreement**. Blank optional fields can be expanded and edited. Fields marked required, linked labels, zeroes and unchecked boxes stay visible. An entirely blank record keeps the fields open. Empty Notes tabs disappear. Keyboard hints are hidden on touch screens.

## Decisions in the remaining views

| Area | Default presentation | Still available |
| --- | --- | --- |
| Dashboard, deadlines and obligations | Emphasize the issue, timing, source and action. Keep actual warning text readable and avoid a second introduction to the same list. | Open citations in place or visit the publisher. Contract review stays linked to its source record. |
| Organization, members, directors and meetings | Show contact details once. Bring meeting actions closer to the status. Keep outstanding consents and review links visible. | Profile tabs, consent guidance, linked records and meeting work remain available. |
| Governance registers and business evidence | Summarize empty sections and show the person, decision and review state first. | Open the empty section for setup links or **Record details** for labelled facts. Restrictions and active tools keep their own panels. |
| Banking, reconciliation and invoices | Keep meaningful balances, payment state and exceptions visible. Remove repeated labels and unused space. | Review individual entries and amounts in the original registers. Reconciliation still supports side-by-side comparisons. |
| Budgets and reports | On phones, start with totals and periods. Leave desktop comparisons open. | Expand largest differences or chart summaries, then switch the chart to a table. |
| Employees and payroll | Show the employee, request type and submission date. Keep proposed addresses, masked bank details and tax changes out of the queue, its search data and its exports. | Opening a request takes an authorized reviewer to the corresponding item in the employee panel. Approval still requires a separate action. |
| Policies, assets and insurance | Show policy identity, due or renewal date, coverage and relevant warnings. Drop empty review cards, repeated filenames and irrelevant stock counts. | Expand purchase records on asset cards. Open the policy for evidence, affected parties and history. |
| Settings and integrations | Put usable connections and common appearance preferences first. Keep connection prerequisites readable. | Expand planned providers, permissions, activity logs and technical details. Unsupported actions stay disabled. |
| Other tables, public pages, access and invalid links | Keep domain-specific columns, authorization boundaries, validations and recovery messages. | The route matrix identifies fixtures, redirects and fallbacks. A route check does not demonstrate that a valid private invitation or real provider connection works. |

### A display error found in review

The Community hall lease stores 2,160,000 cents. The register showed $21,600 while the generic preview treated the stored number as dollars. The field now carries the cents unit, including a read-time fallback for previously seeded workspaces. The CSV value is 21600.00. The change does not rewrite agreements or convert between currencies. The employee queue is also a deliberate exception to keeping all exported fields, since personal details were removed from that list.

## What to test next with people

1. Ask a board member to find a renewal, inspect signing authority, open Contract review and return. Test unsaved notes before releasing the reviewer more broadly. The [LegalKit follow-up](workspace-usability-review.md#legalkit-decision) remains open.
2. Ask a treasurer to find the next grant action on a phone and compare awards on a tablet. Check whether they frequently restore Sources. If so, consider a user-selected saved view before changing the default for everyone.
3. Ask a secretary to find the latest approved minutes from Documents, Library and Minute book. Those destinations still overlap. Use the task to decide which links need to identify the authoritative copy.
4. Test large text, long French labels, keyboard-only navigation and physical iOS and Android devices. Exercise restricted workspaces, valid invite links and provider recovery separately from the demo.

## How to read the checks

[The route checklist](workspace-usability/route-layout-check.csv) lists 176 workspace patterns, 20 public patterns and two fallbacks. The first columns are observations. The final columns describe design priorities by task, including recommendations for pages that retained their existing layout. They do not claim an individual redesign or usability study for each route.

A pass means Chromium rendered a nonempty screen with one visible page heading, without a detected runtime failure, page-level horizontal overflow over 2 px or a flagged page-header action. The 320 and 390 px checks shared a touch context. The 768 and 1440 px checks shared a mouse context. Focused tests additionally used a 768 px touch tablet. The sweep used production builds with demo data. After the currency and grant column adjustments, the four agreement and grant list and detail fixtures were checked again at all four widths. The application changed the destination for 19 paths, including account pages that lead to the demo dashboard. The manifest includes six invalid-token fixtures and four missing records. Passing at the destination says nothing about completing a live sign-in or a full transaction.

The code inventory covers 58 direct tables and 29 object registers. The tests check individual interactions including switching columns, resizing with keyboard focus, exporting nine agreement columns, opening queue items and reading chart values in a table. The consent date test uses a time when Toronto and Vancouver are on different days under both older and newer time-zone data. Its date assertions and the application's consent logic are unchanged.

Use the existing route and agreement test commands in the [first review](workspace-usability-review.md#verification-and-boundaries). To repeat the focused checks with the project dependencies installed, run

```sh
npm run test:interface-route-coverage
node --import tsx scripts/check-record-table-utils.ts
node --import tsx scripts/check-record-table-acceptance.ts
node --import tsx scripts/check-director-consent-state.ts
npx playwright test -c playwright.interface.config.ts tests/interface-*-density.spec.ts tests/interface-integrations.spec.ts tests/interface-record-panel-stack.spec.ts tests/interface-citations.spec.ts
```
