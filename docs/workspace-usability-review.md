# Societyer workspace usability review

December 15, 2026 · Reviewed against `2d135cd` using synthetic workspaces.

**Start with the task a person came to do.** A director checking an AGM date needs the date, its basis and a route back to the meeting. A staff member entering a grant expense needs to know which award they are charging. Both benefit more from seeing the right record and the next action than from a new set of menus.

The first pass keeps the current routes, saved favorites, table views, permissions and legal calculations. It changes how people find a page, read a result and get back to their work.

## Three places to try

1. Open **More** on a phone or use the desktop sidebar. Choose Governance, search for `banking recon`, then clear it. The original area remains selected. Search for `Dashboard` to find a pinned page.
2. In **Obligations**, tap the source under the AGM deadline. Read the excerpt, copy the highlighted link and close the panel. Opening the publisher is a separate action.
3. Open **Agreements → Community hall lease → Documents → Contract review** in the demo. Load the sample, compare its amendment and use **Back to agreement**. With real documents, save the review project before navigating away.

## Before and after

On a 390 px phone the extra row of commands makes Contract review identifiable. The list still fits all three demo records and now shows their renewal dates. The third image shows the citation controls on the Obligations screen.

| Agreements before | Agreements after | Citation after a tap |
| --- | --- | --- |
| ![Agreement register with two icons and abbreviated renewal text](workspace-usability/agreements-before.png) | ![Labelled agreement commands and visible renewal dates](workspace-usability/agreements-after.png) | ![A citation opens over the obligations list with source and copy actions](workspace-usability/citation.png) |

At 1440 px the filter moves above Favorites. Dark text carries the warning message and colour highlights the action. Open either screenshot for the full desktop view. Demo notification counts varied between sessions.

| Dashboard before | Dashboard after |
| --- | --- |
| [![Dashboard with orange paragraphs and a filter low in the sidebar](workspace-usability/dashboard-before.png)](workspace-usability/dashboard-before.png) | [![Dashboard with readable warning copy and navigation filter above Favorites](workspace-usability/dashboard-after.png)](workspace-usability/dashboard-after.png) |

## Changes in this branch

| Area | Problem observed | Behaviour to check |
| --- | --- | --- |
| Desktop sidebar and phone More drawer | The filter could sit below 13 default favorites, omit a pinned destination or miss an entire area. | Search stays reachable and includes permitted pages across areas. The result count states the scope. Arrow keys, Enter, Escape and Clear work without changing the saved tree. |
| Page headers and record lists | An unfamiliar diagram icon stood for Contract review. Secondary facts cut off early and one grant card extended the page by 68 px at 320 px. | Keep action labels where they fit. Let unfamiliar actions take a second row. Names can wrap, and generated phone cards have more room for dates and amounts. Wide tables keep their own scrolling. |
| Dashboard | Phone setup and key numbers ignored their saved order. Entire paragraphs used bright warning colours. | Reload after reordering the first two modules. Phone attention items still form a single group. Status colour and readable body text serve different purposes. |
| People | Inline links to related registers were hard to distinguish. Missing profiles lacked a page heading. | Follow the directory links to the people registers. Missing and merged profiles keep a heading and a recovery action. |
| Grants | New reports and ledger entries could silently inherit the first grant. | Preselect a sole grant. With several, require an explicit choice and clear errors when the form is cancelled. |
| Workflow setup | Tapping a step on a phone changed a panel below the visible list. Two launch buttons used different availability rules. | Move focus and scroll to the selected setup heading. Use the same launch checks from either button. |
| Module settings | A disabled page sent the user to a long catalogue without identifying the switch. | A permitted editor lands on the exact switch with no automatic change. Other users see who can help. Search accepts terms from categories, descriptions and included pages, including unaccented French. |
| Agreements | The Active total excluded negotiations but filtering included them. Review was detached from the originating record. | Counts and filters use the same sets. The URL reflects the filter. Review is reachable from the record, register and navigation. Return links are restricted to the source workspace. |
| Obligations and sources | Phone cards clipped dates and source text. A first tap could open an external tab. | Show status and citations with the obligation. Tap, click or press Enter for an in-place preview. Keep hover on desktop and restore keyboard focus on close. |
| Board site evidence | Two headings and two sets of GIS inputs made preparation and comparison look equally mandatory. | Prepare board evidence first. Expand the comparison when needed. Folding it preserves current inputs and validation feedback. |

## LegalKit decision

Use LegalKit for document comparison, source data and evidence validation. Societyer should own navigation, record context and permission decisions. The submodule points to the published [host controls and sample revision](https://github.com/ahzs645/legalkit/commit/de5538ccb5f2e933e6ad696f21fee304011f63e9). The reviewer uses the workspace dropdown and colours. The sample is available in the static demo. Societyer passes no signed agreement file into the reviewer automatically. The review does not mark an agreement reviewed, change a deadline or attach an export.

**Highest remaining risk — losing unsaved notes.** The reviewer tracks edits privately and warns on browser unload. An internal route change can unmount the reviewer without that event. The save instruction in this branch helps, but cannot stop that loss. Use **Save review project** to download the project, then reopen it with the matching Word files. A downloaded review report serves a different purpose.

1. Add a public dirty-state callback to LegalKit. Pass only whether work is unsaved. Include edits, notes, playbook changes, a new project, a restored project and successful saves.
2. Give Societyer one leave decision covering the return link, sidebar, history navigation and workspace changes. The current browser and Electron routers need equivalent handling. Offer **Stay and save** and **Discard and leave**. A failed or cancelled save must leave the work intact.
3. Verify that cancelling preserves notes, successful saving clears the warning, and switching workspaces never shows another workspace’s review. Keep Word content and notes out of analytics, navigation state and automatic shared storage.

**Next integration improvement.** Obligations can download a findings JSON file. The reader currently lives inside Contract review. Expose the reader as a public LegalKit component and place **Open findings report** beside the export in Obligations. Show producer, review date and read-only status. Opening an old snapshot must leave current compliance results untouched.

## Next interface work, in priority order

| Priority | Area | Change to test | Success criterion |
| --- | --- | --- | --- |
| 1 | Dashboard, Tasks, Deadlines and Obligations | Give repeat appearances of the same issue one destination with owner, due date, source and next action. Start with an upcoming AGM. | From any entry point the director reaches the same record and sees the same status after returning. |
| 1 | Documents, Document catalogue, Library, Minute book and Records archive | Show where a document lives and what those five destinations contain. Put the current version, access level and linked matter together. | A secretary can find the approved minutes from a meeting, inspect the source document and return to the originating tab. |
| 1 | Finance, invoices, banking and payroll | Keep desktop tables for reconciliation. On phones, put payee, amount, account, status and approval consequences above secondary details. Preserve the active view on return. | A reviewer can open a pending item, verify the total and go back to the same filtered list. Test restricted roles and long currency values. |
| 2 | Record previews | The default phone agreement card opens a preview. Its generic Open button leads to the full agreement, including Documents. Label this action **Open agreement** and hide desktop key hints on touch devices. Preserve each view’s existing choice of preview or direct navigation. | A first-time user can find Contract review from a phone card and return without losing the list filter. |
| 2 | Navigation and onboarding | Trial fewer starter favorites for new workspaces. Keep all existing user choices. Test an Agreements shortcut under governance or documents as well as Finance → Money in, since leases and supplier contracts also live there. | New board and finance users can each find the same contract without knowing its accounting category. |
| 2 | Meetings, motions and workflows | Show the next eligible step near the current status. Explain missing minutes, approvals or permissions beside disabled actions. | A phone user can identify the blocker and reach its source without opening several menus. |
| 2 | Grants, procurement, insurance and integrations | Distinguish a published opportunity, a local record and a disconnected service. Keep source, last update and recovery action together. | A user can identify what is editable locally and what requires reconnecting a provider. |
| 2 | Public forms, portals and invites | Test expired links and recovery messages with a keyboard, mobile browser and large text. Avoid exposing details about private records. | A recipient knows how to request a fresh link and can reach the recovery action at 200% zoom. |

## Verification and boundaries

The route manifest covers **198 patterns** including 176 workspace, 20 public and two fallback fixtures. It includes 32 dynamic patterns and 53 gated paths across 27 modules. The record-table inventory covers 58 direct tables and 29 object registers. These are code inventories. A route can deliberately lead to a disabled module, an invalid token or a missing record.

The review used production-build Chromium rendering at 320 × 740, 390 × 844, 768 × 1024 and 1440 × 900. The width sweep checked page overflow, header actions, empty screens and runtime errors. It used two initial widths with a second resize in each browser context. Seven interrupted loads were retried separately. After corrections and targeted rechecks, all 792 route and width combinations had one visible page heading and no measured page-level horizontal overflow. Nested tables, tab strips and clipped text still need individual testing. Focused Playwright tests exercise mouse, keyboard and emulated touch interactions. Agreement creation, editing, renewal and termination use an isolated local IndexedDB workspace.

For a repeatable check, prepare the submodules and dependencies as described in the repository setup, then run the relevant commands below. The full route suite opens each viewport independently.

```sh
npm run test:interface-route-coverage
npm run test:interface-routes
npx playwright test -c playwright.interface.config.ts tests/interface-navigation-filter.spec.ts tests/interface-settings-modules.spec.ts tests/interface-citations.spec.ts tests/interface-workspace-usability.spec.ts
npx playwright test -c playwright.agreements.config.ts
```

Rendering a fixture does not exercise every transaction or user role. Physical iOS and Android devices, Safari, screen readers, native Electron behaviour, real payments, external filing, live connectors and production access were outside this pass. Before release, test a real phone with the keyboard open, a narrow landscape display, dark and light themes, and a restricted workspace account. See [responsive workflow verification](interface-responsive-verification.md) for the existing finance and payroll scenarios.
