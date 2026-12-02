# Payables connectors

Status: first slice built (file import, matching, review page). Pull and push are designed here but not built.
Date: 2026-12-01.

## The problem

Over the Edge pays contributors per article. The articles, rates, bonuses and "paid" flags live in a separate app, OTE manager. The e-transfers that actually paid people are in Societyer, imported from Wave and Vancity. Nobody can easily answer:

- what do we still owe, per person and per month?
- which e-transfer paid which articles?
- where do the app and the bank disagree: paid but not marked, marked but not paid, or paid a different amount?

Other organizations have the same gap with other tools: a timesheet app, a freelancer CMS, a stipend spreadsheet. So the answer should be a small connector layer that any service can plug into, with OTE manager as the first connector.

## Shape of the solution

```
 outside service ──(adapter: file | pull | push)──▶ payable items ──┐
                                                                    ├─▶ matcher ─▶ suggestions ─▶ person confirms / rejects
 bank & card lines (Wave, Vancity, CSV) ────────────────────────────┘                 │
                                                                                      ▼
                                              consolidation per payee and month + problems list
```

- An **adapter** only translates. It turns whatever the service hands over into `PayableItem`s.
- Storage, de-duplication, matching, the review screen and (later) the books are Societyer's job, and they work the same for every adapter.
- In this phase nothing changes bank lines, bills or journal entries. Links are a separate record, so the feature can be adopted, or removed, without touching the books.

## What OTE manager exposes (checked 2026-12-01)

It's a TanStack Start app at `https://otemanager.k8s.overtheedgepaper.ca/`. The paths `/api`, `/api/docs`, `/openapi.json`, `/swagger`, `/graphql` and `robots.txt` all return 404, so it has no documented API.

**There is no login.** Every page renders for an anonymous visitor:

- The dashboard: 278 articles, 90 authors.
- `/authors` server-renders all 90 author records into the page, including `email`, `etransferEmail`, `studentType` and `autoDepositAvailable`.
- `/analytics` exposes per-author earnings and paid/unpaid totals.
- `/utilities/payment-manager` is reachable.
- **`GET /api/backup/export?type=database` returned a 420 KB zip to an anonymous request.** That is a full database download. We discarded the body unread.

This needs fixing on the OTE side before anything else; see "OTE manager: what to change" below.

The app's data (field names read from its own JavaScript, not from its data):

| Object | Fields that matter here |
|---|---|
| Article | `id`, `title`, `paymentAmount` (cents), `paymentStatus` (paid flag), `paidAt`, `paymentIsManual`, `paymentBankReference` (shown as "Vancity reference"), `articleTier`, `paymentRateSnapshot` (JSON: `tierName`, `baseAmount`, `bonuses[{type, amount}]`, `totalAmount`), `author`, `issue.issueNumber`, `issue.volume.volumeNumber` |
| Author | `id`, `givenName`, `surname`, `email`, `etransferEmail`, `authorType`, `studentType`, `autoDepositAvailable` |
| Payment batch (Utilities › Payment manager) | `kind: "ote-payment-batch"`, `schemaVersion: 1`, `batchId`, `createdAt`, `currency`, `grouping` (`article` \| `author`), `payments[{id, authorId, recipientName, recipientEmail, emailSource, autoDepositRecorded, amountCents, articles[{id, title, issue, amountCents, items[{description, amountCents}]}], message, warnings}]`, `skipped[{articleId, title, reason}]` |
| Bank receipt it records | `{bank: "Vancity", status: "sent", currency, reference, recipientEmail, amountCents, feeCents, message, transferDate, receiptDate, recipientName, sourceAccountLastFour}`. It checks the receipt against the batch payment (email, amount, message, article total). |

The adapter reads both the original versioned payment batch and the paid-and-unpaid history file. TanStack server function IDs change on every build, so an automated connector would need a stable, authenticated API.

What Societyer already holds for this workspace (counts from the local restore, read-only):

- 1,878 bank and card lines.
- 430 marked "Interac e-Transfer". Vancity lines carry a 12-character Interac reference in the memo and `vancity:FT…` ids. Wave lines carry a 20-digit number in the description.
- 239 bills imported from Wave across 61 vendors: one line each, mostly e-transfer payments, 145 already linked to a bank line.

Those bills are the contributor payments as Wave recorded them. That matters for the ledger section below.

## Adapter contract

`shared/payables/contract.ts`:

```ts
type PayableItem = {
  externalId: string;          // the service's id: re-importing the same id updates the same row
  payeeKey: string;            // the service's payee id (author:…), else a normalised name
  payeeName: string;
  payeeEmail?: string;         // e-transfer address, used only for matching
  amountCents: number;         // positive integer
  currency: string;            // "CAD"
  description: string;         // "Winter on campus"
  group?: string;              // issue / pay period / project
  earnedOn?: string;           // YYYY-MM-DD: sets the month and the matching window
  status: "owed" | "paid" | "void";
  paidOn?: string;
  paymentReference?: string;   // bank / Interac reference the service recorded: the strongest signal
  paymentGroupId?: string;     // the service's own payment or batch id: items paid together
  parts?: { label: string; amountCents: number }[];  // "Tier 2", "Research bonus"
};

type PayableParseResult = { items: PayableItem[]; skipped: { ref: string; reason: string }[]; warnings: string[]; batchExternalId?: string };

type PayableSourceAdapter = {
  id: string;                  // stored on the source row; never renamed
  label: string; summary: string; fileHelp: string; accept: string;
  delivery: readonly ("file" | "pull" | "push")[];
  parseFile(text: string, fileName: string): PayableParseResult;      // every adapter
  pull?(request: PayablePullRequest): Promise<PayableParseResult>;      // optional
};
```

The rules an adapter must keep:

1. It must be pure. No storage, no globals, and the network only through the `fetch` passed into `pull`. That way the same code runs in the browser for a file import, in a Convex action for a pull, and in the check script.
2. `externalId` must be stable for the same real-world thing. If the service has no id, the generic adapter makes one from the row's content and warns that edited rows will come in as new ones.
3. Amounts must be integer cents above zero. Anything unreadable goes to `skipped` with a reason in plain words; it is never guessed.
4. An adapter never decides matches and never writes to the books.

`payableItemProblem()` validates every item again on the server, so a bad adapter cannot store a bad row.

The registry (`shared/payables/registry.ts`) lists the adapters. Adding a service means writing one file and adding it to that list. The import screen, storage and matching pick it up with no other changes.

The adapters that exist now:

- **`generic-file`**: any CSV or JSON list. Columns are found by name: ID, Payee/Name/Contributor/Author, Email, Amount or Amount cents, Date, Status or Paid, Paid on, Reference, Payment/Batch id, Title/Description, Issue/Period. With it, any service that can export a spreadsheet works on day one.
- **`ote-manager`**: reads the `ote-payment-batch` v1 file (real format), plus an article list with the app's own field names (`{ articles: [...] }` or a bare list). The article list is an assumed envelope: OTE manager doesn't export it yet. It also has `pull` against a proposed endpoint, `GET /api/payables/articles?since=` with a bearer token. That endpoint doesn't exist yet; it is stubbed so the contract is exercised end to end.

## Data model (additive)

All four tables are in `convex/tables/payables.ts` and are scoped by `societyId`. They're included in backups, exports and workspace transfer (`copy`).

| Table | One row per | Key fields |
|---|---|---|
| `payableSources` | connected service | `adapterId`, `name`, `status`; for pull only: `baseUrl`, `credentialVaultItemId`, `lastImportAtISO`, `lastError` |
| `payableImports` | file or pull run | `sourceId`, `fileName`, `contentHash` (SHA-256 of the file), `batchExternalId`, counts added / updated / unchanged / skipped, who and when |
| `payableItems` | thing owed | the `PayableItem` fields (as `sourceStatus`), `fingerprint`, `firstImportId` / `lastImportId`; index `by_source_external (sourceId, externalId)` |
| `payableMatches` | a person's decision | `transactionId`, `itemIds[]`, `decision` (`confirmed` \| `rejected`), `matchKey`, `kind`, `paidCents`, `itemsCents`, who and when; indexes `by_transaction`, `by_society_key` |

Suggestions are not stored. They are computed on every read from the open items and the bank lines, so they always reflect the latest import and the latest bank feed. Only a person's decisions are stored.

## Delivery: file, pull, push

**File (built).** The person exports from the service and drops the file in. The adapter parses it in the browser and shows a preview: items found, total, rows left out and why, warnings, and "you imported this same file on …". Only then does `payables:importItems` run. File import is the floor every adapter supports, and the one that never needs credentials.

**Pull (designed).** For services with an API:

- A `payablesActions:pull` Convex action resolves the source.
- It reads the token from the workspace access vault (`internal.secrets._revealForServer`). The token is never on the source row.
- It checks the address with `assertConvexOutboundUrl(baseUrl, { source: "tenant", operation: "payables" })`, calls `adapter.pull({ config, credential, sinceISO: lastImportAtISO, fetch })`, then runs the same `importItems` path.
- A cron can run it daily for active sources.
- Connecting stores the token with `writeIntegrationCredentialToVault` (the Paperless and Wave pattern: Admin only, reused only for the same address). Disconnecting or removing the source calls `revokeIntegrationCredential`.
- In the local and demo runtimes this is an explicit capability rejection in `staticConvexParity.ts`, as Paperless and Wave are.

**Push (designed).** The service calls `POST /payables/webhook/<sourceId>`:

- The body is `{ eventId, items: PayableItem[] }`, signed with HMAC-SHA256 using a per-source secret kept in the vault.
- The route verifies the signature and timestamp (5-minute skew), refuses an `eventId` it has already seen (a `payableImports.batchExternalId` on that source), and runs the same import.
- This fits the existing `apiPlatform` webhook model better than a bespoke route. Push is the right long-term shape for OTE manager, because it knows the moment a payment is recorded.

## Idempotency and dedup

- **Items:** they are upserted by `(sourceId, externalId)`. A `fingerprint` (FNV-1a over the item's fields) means an unchanged item isn't rewritten. Re-importing the same file reports "0 new, 0 changed, N up to date".
- **Files:** the browser sends a SHA-256 `contentHash`, and the preview warns when the same file was already imported. It's only a warning, because importing again is harmless.
- **Within a file:** a repeated `externalId` refuses the import. Identical id-less rows in a CSV get `#2`, `#3` suffixes so two real payments are not merged.
- **Missing items are not deleted.** A payment batch only lists what was unpaid when it was made, so absence means nothing. Removal happens only by an explicit `void` status or by removing the source.
- **Decisions:** they are keyed by `matchKey` (the bank line plus the sorted item ids). Confirming twice updates one row. A bank line can be confirmed for only one set of items, and an item can be in only one confirmed match. A rejected pairing is never suggested again until the rejection is undone.
- **Push:** `eventId` is the idempotency key, as PayPal's `sender_batch_id` and Tipalti's `refCode` are [8][9].

## Matching

`shared/payables/matching.ts` is pure and deterministic. The candidates are money-out bank lines in a date window: from 3 days before the earliest item to 120 days after the latest, or ±7 days around a paid date the service gives. Lines already confirmed are left out. A line that a bill or payroll already claims is still a candidate, and the screen says so ("Also recorded as a bill payment"), because for OTE the same e-transfer is both a Wave bill payment and the payment for some articles.

The signals, strongest first:

| Kind | Rule | Base score |
|---|---|---|
| `reference` | The item's `paymentReference` (letters and digits, upper-cased) equals a 6+ character token on the bank line's description, memo or id. Above 8 characters, one may contain the other. All items carrying that reference go together. | 100 |
| `group` | The payee is named on the line, and the amount equals the sum of one `paymentGroupId`. For OTE, that is one e-transfer per batch payment. | 90 |
| `single` | The payee is named, and the amount equals one open item. | 80 |
| `combined` | The payee is named, and the amount equals the smallest set of that payee's open items, oldest first (bounded subset-sum over at most 24 items). | 75 |
| `partial` | The payee is named, and the amount is less than their open items. The oldest items covering it are suggested and the difference is shown. | 45 |
| `amount_only` | No other candidate for the line, and exactly one open item has that amount. | 35 |

How the payee name is checked: accents are folded and text lower-cased. All parts of the name on the line scores 1. The surname, or another part of 4+ letters, scores 0.5. The e-transfer address on the line scores 1.

The score adds the name strength ×10 and a date-closeness bonus (0–10, losing a point per week from the paid date or the latest item date).

How suggestions are picked:

- Candidates are sorted by score, fewer items first on a tie.
- They are assigned greedily, so each bank line and each item appears in at most one suggestion.
- Rejected `matchKey`s are skipped.

Confidence, shown as plain words:

- **Sure** (high): a reference with equal amounts; or group/single/combined with the full name, when no other bank line fits the same items equally ("contested").
- **Likely** (medium): an exact amount with only part of the name, a contested pairing, or a reference whose amounts differ.
- **Possible** (low): a part payment, or the amount alone.

"Confirm N sure matches" confirms only the Sure ones. Everything else needs a click per match.

The rules follow how the big products behave:

- QuickBooks suggests only exact amounts, in a window from 90 days before to 20 days after the bank line, and leaves combined deposits and amounts changed by fees to a manual "Find other match" [3][4].
- Xero's Find & Match lets one statement line settle several items, with adjustments for fees [5]. Its suggestions rank exact amount, then contact and reference [6].

Our window runs forward from the item rather than back from the bank line, because contributors are paid after the work, often an issue or two later. Bank fees are separate lines in Vancity and Wave ($0.90 e-transfer fees), so the matcher never nets them in.

## Consolidation and problems

`shared/payables/consolidation.ts` rolls items up per payee and month (by `earnedOn`, else `paidOn`). For each it reports:

- owed;
- paid according to the app;
- paid according to the bank (the items in confirmed matches);
- still open.

It also lists the problems:

| Problem | When |
|---|---|
| Paid there, not found in the bank | The service says paid (more than 7 days ago) and no confirmed match holds the item. |
| Paid from the bank, still unpaid there | A confirmed match holds an item the service still shows as owed. Someone should mark it paid in the app. |
| Amount differs | A confirmed bank amount is not equal to its items' total (a part payment, or a typo on either side). |
| Cancelled there, but paid | A confirmed match holds an item the service later voided. |
| Unpaid for a while | Owed for over 60 days with no payment found. |

## The review page, in plain words

Finance → **Payouts** (`/app/payouts`, under the Bills module):

1. **Where it's owed.** The connected apps.
   - "Add a source": pick OTE manager or Spreadsheet/JSON file, then give it a name.
   - "Import file": choose the export. You see how many items, the total, what was left out and why, and any warnings, before anything is saved. Then "Import N items".
2. **Three tiles:**
   - Still owed (no bank payment linked).
   - Paid and linked.
   - To look at (matches to check plus problems).
3. **To check.** Each suggestion shows:
   - the bank line (amount, date, description, account, "Also recorded as a bill payment");
   - beside it, the person and the items it seems to pay;
   - a Sure / Likely / Possible label with the reasons ("Payee named on the bank line · Same amount as one payment of 2 items");
   - **Confirm** or **Not this**. Turned-down suggestions don't come back.
4. **Problems.** Where the app and the bank disagree, with what happened in a sentence.
5. **By person.** Person × month: items, owed, paid (app says), paid (bank), still open, problems.
6. **Linked.** Every confirmed link, who made it and when, with **Undo**.

## Relation to the books

This phase posts nothing. That is deliberate:

- **Cash basis (most small societies):** the bank line is already the expense. Wave or a bank rule categorised it, usually as contributor fees. The payables link only explains which articles it paid. Posting anything would double count.
- **The OTE workspace already has the payments as Wave bills** (239 bills, one line each, 145 linked to bank lines). The link layer must not create a second payable for the same money.

Later, per workspace, there are two options:

1. **Category hint (cash basis).** A source gets a default expense account, for example "Contributor fees". Confirming a match on an uncategorised bank line offers to categorise it there, through the existing transaction update path. That path keeps the rule and undo history.
2. **Bills (accrual basis).** "Make bills" turns a payee's open items for a period into one bill:
   - Vendor = the payee as an `accountingCounterparties` vendor.
   - One line per item.
   - `provider` = the adapter id and `externalId` = the payee and period, so it is idempotent.
   - The bill goes through the normal approval flow: Dr expense / Cr Accounts payable.
   - A confirmed match then calls `bills:linkBankPayment`: Dr Accounts payable / Cr bank.
   - Where a Wave bill already covers the bank line (`matchedKind: "bill"`), the link points at that bill instead of creating one.

   This is how Xero (ACCPAY invoices with batch payments) and QuickBooks (Bill plus BillPayment lines with `LinkedTxn`) separate the obligation from the payment, and how one payment settles many bills [1][2].

## Credentials

- The vault is the only place a secret lives:
  - pull tokens: `secretVaultItems`, referenced by `payableSources.credentialVaultItemId`;
  - push signing secrets: the same, one per source.
- Saving is Admin only. A token is reused only for the same `baseUrl`, and never sent to a new host. This is the Paperless and Wave rule.
- Removing a source revokes its vault item.
- Workspace backups follow the existing sealed-secret rules. Workspace transfer drops the vault reference, so a moved workspace must reconnect.
- The adapter receives the credential only as an argument for the length of one pull.

## OTE manager: what to change

In order:

1. **Put the whole app behind a login.** At minimum, protect `/api/backup/export`, `/api/backup/import`, `/authors`, `/analytics` and every `/_serverFn` call. Today an anonymous request can download the full database and read every contributor's e-transfer address. After locking it down, rotate anything the backup contains (any keys or tokens).
2. **Add a read-only export** for Societyer, either:
   - `GET /api/payables/articles?since=<ISO>` returning `{ articles: [...] }` with the fields in the table above, behind a per-client bearer token; or
   - a push of the same body to Societyer's webhook when a payment is recorded.

   The `ote-manager` adapter already parses that shape.
3. **Keep `paymentBankReference` filled.** OTE already records the Vancity/Interac reference when a receipt is checked, and with it the matcher can be certain.

## Adding a new service

1. Write `shared/payables/adapters/<service>.ts` that exports a `PayableSourceAdapter`:
   - `parseFile` at minimum;
   - `pull` if the service has an API.
2. Add it to `PAYABLE_SOURCE_ADAPTERS` in `shared/payables/registry.ts`.
3. Add cases to `scripts/check-payables-matching.ts` with a made-up sample of the service's export.

No schema, function or page changes are needed.

## What's built in this slice

- **Contract, registry and two adapters:** `shared/payables/{contract,registry}.ts`, `adapters/genericFile.ts`, `adapters/oteManager.ts`. The OTE `pull` is a stub.
- **Matcher and consolidation:** `shared/payables/{matching,consolidation}.ts`.
- **Schema:** `convex/tables/payables.ts`.
- **Functions:** `shared/functions/payables.ts` (portable: hosted, local and demo) and `convex/payables.ts`:
  - `workspace`
  - `createSource`
  - `importItems`
  - `decideMatch`
  - `removeMatch`
  - `removeSource`
- **Page:** `src/pages/Payouts.tsx`, `src/features/payables/*`, `src/styles/_payouts.scss`, at `/app/payouts`.
- **Check script:** `scripts/check-payables-matching.ts` (`npm run test:payables-matching`).

OTEManager's **Export paid and unpaid articles** downloads versioned `ote-payables` JSON for the selected publication scope. Import it into the same OTE manager source used for prepared batches. Stable article IDs update those records and retain match links. The file carries saved payment dates and bank references and leaves out contributor emails and raw receipts. The export requires a key configured on the OTEManager web server.

Confirmed bank lines store allocations in cents per item. For a partial match against multiple selected items, the oldest balances receive the payment first and the remaining balances stay open for later installments. Existing links use the recorded bank amount to derive allocations. The Linked view shows each allocation and lets the operator undo that payment without moving other confirmed allocations.

Not built yet:

- pull and push, and the vault connection form;
- manual linking (choosing a bank line for an item by hand);
- the books options above;
- payee aliases feeding the name match.

## Sources

1. Xero Accounting API (OpenAPI): ACCPAY invoices, Payment, BatchPayment. https://github.com/XeroAPI/Xero-OpenAPI/blob/master/xero_accounting.yaml
2. QuickBooks Online, linked transactions (BillPayment.Line.LinkedTxn). https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions
3. QuickBooks Online, match bank transactions (exact amount; 90 days before to 20 days after). https://quickbooks.intuit.com/learn-support/en-au/help-article/bank-feeds/match-online-bank-transactions-quickbooks-online/L6qyw0PvP_AU_en_AU
4. QuickBooks Online, bank rules. https://quickbooks.intuit.com/learn-support/en-us/help-article/banking/set-bank-rules-categorize-online-banking-online/L0mjJl0nD_US_en_US
5. Xero Central, Find & Match. https://central.xero.com/0/article/Reconcile-a-bank-statement-line-using-Find-Match
6. Xero product ideas (suggestion ranking, not official). https://productideas.xero.com/forums/939198-for-small-businesses/suggestions/46600471-bank-reconciliation-suggestions-matching-by-in
7. QuickBooks cash vs accrual reports. https://quickbooks.intuit.com/learn-support/en-us/help-article/product-preferences/choose-cash-accrual-accounting-methods-reports/L64yocn6B_US_en_US
8. PayPal Payouts, `sender_batch_id` de-duplication. https://developer.paypal.com/docs/payouts/standard/integrate-api/customize/
9. Tipalti payments API, `refCode`. https://soap-support.tipalti.com/Content/Topics/PayerAPI/PaymentsAndFees/ProcessPayments/v3.htm
10. Stripe idempotent requests. https://docs.stripe.com/api/idempotent_requests
11. Interac e-Transfer for Business (ISO 20022 remittance data). https://www.interac.ca/business/our-solutions/interac-e-transfer/
