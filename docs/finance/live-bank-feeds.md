# Live bank feeds (design)

Status: design only. Nothing here is built.
Date: 2026-12-01. Web sources were read on 2026-12-01 unless a source says otherwise.

## Summary

Societyer gets bank lines from file imports (OFX, QFX, QBO and CSV with saved column layouts per bank), the Wave sync, and one scripted Vancity pull. This document plans a live feed that brings new bank and card lines in without anyone downloading a file.

Recommendation in one breath: keep file import as the main path. Turn the scripted Vancity pull into an opt-in browser connector that runs only on the desktop app. Then pilot Plaid's pay-as-you-go plan for hosted workspaces at banks that share data through an API (RBC and TD have announced API agreements). When Canada's consumer-driven banking rules come into force, move to accredited API access. Flinks makes sense only once enough workspaces use feeds to justify its $500/month minimum. Every option lands in the same pipeline: `financialConnections`, `refreshFinancialProviderDataPortable`, rules, merge routing and reconciliation.

## 1. Goals and non-goals

Goals

- New posted bank and card lines show up in the right money account each day, without a file download.
- Lines go through the pipeline file imports already use: dedup per account, transaction rules, payee aliases, merge routing, ledger posting and reconciliation.
- A society can see who connected each account, when, what they agreed to, and how to stop it.
- Bank passwords never reach Societyer's hosted servers. Aggregator tokens live in the workspace vault.
- Problems are shown in plain words ("Vancity needs you to sign in again"), with one clear action.

Non-goals

- Moving money. Feeds are read-only. No payments, transfers or Real-Time Rail initiation.
- Investment and brokerage feeds (Questrade, Wealthsimple Invest, and similar holdings APIs). Only cash, card and loan lines are in scope.
- Identity or account-number verification (KYC, pre-authorized debit setup).
- Replacing Wave as a ledger source for workspaces that keep their books in Wave.
- Storing an aggregator's raw payloads, or personal accounts that are not the organization's.

Why file import stays the fallback

- It works for every bank, credit union and card issuer, with no contract, no third party and no consent expiry.
- Canadian aggregator connections break often. Some banks block aggregators outright, and PocketSmith stopped supporting broken Canadian feeds and pointed users to file upload [S16].
- The statement file is the bank's own record. Auditors and reviewers accept it, and the reconciliation can always fall back to it.
- Local-only (Electron/Dexie) workspaces can't hold an aggregator's client secret (see section 6), so files are their path anyway.
- If a feed misses a gap, the person imports the statement for those dates and dedup absorbs the overlap.

## 2. The Canadian landscape (late 2026)

### Open banking law: passed, not yet running

- **2024:** The first Consumer-Driven Banking Act passed in the Budget 2024 implementation bill (Bill C-69). It named the FCAC as the overseer.
- **Budget 2025 and Bill C-15:** Royal Assent came on 2026-03-26. The 2024 Act was repealed and replaced (S.C. 2026, c. 3), and oversight moved from the FCAC to the **Bank of Canada** [S1][S3][S4].
- **Draft regulations:** These were pre-published in Canada Gazette Part I on 2026-06-27, with comments closing 2026-08-26 [S2][S4]. Main points:
  - The framework covers "consumers, including individuals and businesses", with no size threshold [S2].
  - Large banks above a retail-volume threshold are mandated to take part. Provincial credit unions such as Vancity **opt in** [S2].
  - Consent lasts at most 12 months, and renewal requires reauthentication [S2][S4].
  - Participants must make at least 24 months of data available [S2][S4].
  - "Liability flows with the data": whichever party is at fault for a direct loss pays the consumer [S2].
  - Third-party accreditation costs $2,500 once, plus $10,000 a year for an accredited third-party service provider [S4].
- **2026-11-20:** Finance designated **FDX** (its new Canada Council) as the technical standards body and **OBSI** as the complaints body. The Bank of Canada will keep a public registry of participants and accredited providers [S3].
- **Screen scraping:** The Act contains a prohibition, but it "will not be brought into force until broader consultation and policy development have taken place". No date has been set [S2][S3].
- **Timeline:** The rules come in stages, aiming for within one year of final publication in Gazette Part II [S4]. As of today the final regulations are not published.
  - **Our estimate, not verified:** read access through accredited APIs will not be broadly usable before late 2027. Credit unions will lag until they opt in.
- **Credit unions:** They are already building toward API access. The Large Credit Union Coalition picked Caspian One. First West, Prospera, Libro, Meridian, Affinity and Uni went live on Caspian's FDX-compliant platform in 2025 [S13][S14]. **We found no source saying Vancity, Coast Capital or BlueShore are on it.**

### Aggregators compared

How to read this table:

- "Credential" means the aggregator signs in as the user with their password (screen scraping or a private bank API).
- "API" means a token-based bank agreement (OAuth). Exact routing per bank is rarely public.
- Coverage marked "listed by third parties" is not confirmed by the vendor.
- Prices are in US dollars unless noted. Plaid's and Flinks' pricing pages do not show a currency code.

| | Flinks | Plaid (Canada) | MX | Finicity / Mastercard Open Banking | Yodlee | Inverite |
|---|---|---|---|---|---|---|
| Home / owner | Montreal; National Bank majority owner since 2021 (82.9% at close) [S9] | US; Toronto office | US (Utah) | US; Mastercard | US; sold by Envestnet to STG, closed 2025-09-02 [S12] | Canada |
| Big five | All five in Flinks' public list [S6] | All five since 2018 launch; API agreements with RBC (2022) and TD (2023) [S7][S10][S11] | CIBC data-access agreement; TD, Scotia listed by third parties [S20] | TD North American agreement (2020); RBC listed by third parties [S21] | RBC API agreement (2022) [S10] | "All major banks" per its help centre [S22] |
| National, Desjardins, Tangerine, Simplii, EQ | All listed [S6]; API with National and EQ via its bank-side product [S9] | Desjardins page; National, Simplii, Tangerine in old coverage posts [S7][S8] | Desjardins listed by third parties | Not confirmed | Not confirmed | Not itemized |
| Vancity | Not in Flinks' public sample list [S6], but third parties say Vancity connects through Flinks (chequing, savings, Visa, LOC) [S17] | Named in a 2019 coverage post [S8]; current status not confirmed | Not confirmed | Not confirmed | Not confirmed | Says it covers credit unions; list not public |
| Other BC CUs | Coast Capital listed [S6]. First West/Envision/Valley First, BlueShore, Prospera: not confirmed. Central 1 partnership for CU systems (2024) [S15] | Coast Capital named in 2019 [S8]; others not confirmed | Not confirmed | Not confirmed | Not confirmed | Not confirmed |
| Servus (AB) | Listed by third parties | Not confirmed | Not confirmed | Not confirmed | Not confirmed | Not confirmed |
| Wealthsimple (cash) | Wealthsimple itself uses Flinks or Plaid [S19]; as a source, not in Flinks' list | Routed through Plaid per one app [S19] | — | — | — | — |
| Card issuers | Bank-issued cards with the bank; Amex, MBNA, Rogers, Brim, Neo not in public list | Amex reported through Plaid [S19] | — | — | — | — |
| Method | Mostly credential; API where banks signed | Mix: API for RBC, TD; credential elsewhere | Mix | Mix | Mix | Credential, aimed at one-time verification |
| Data | Accounts, balances, transactions with ids; also holder name, address, email (we would discard these) [S23] | Accounts, balances, transactions; cursor-based `/transactions/sync`; pending lines with a link from posted to pending [S24] | Similar (not reviewed in depth) | Similar | Similar | Up to 365 days of categorized transactions per verification |
| Ongoing updates | Nightly refresh where the bank allows unattended sign-in; otherwise the user must be present. Webhooks set up through support [S23] | `SYNC_UPDATES_AVAILABLE` webhook; consent-expiry warning `PENDING_DISCONNECT` [S24][S25] | Yes | Yes | Yes | Built for single pulls, not daily feeds |
| Price | Public. Connect Starter $500/mo for 200 monthly unique connections; Scale $1,250/mo for 1,100; 1-year term with monthly minimum [S5] | Pay-as-you-go plan with no minimum; Transactions billed monthly per Item while the token exists. Canadian price shown only after applying for Production; third parties report about $0.25–$0.30 per Item per month (**unverified**) [S18] | Not public | Not public | Not public | Third-party listing: CA$0.50–$0.75 per verification, no minimum (**unverified**) [S22] |
| Data residency | Not stated publicly; ask in contract | Not stated in what we read; **assume US processing** until confirmed | Assume US | Assume US | Assume US | Canadian company; not stated |
| Re-auth | Depends on bank; some banks force the user to be present | Depends on bank; update mode renews consent [S25] | — | — | — | Per verification |

Notes on the table

- **Vancity:** Every source we found says Vancity is reached by signing in with the member's own credentials through an aggregator. We found no Vancity API agreement. So for Vancity today, an aggregator is not safer than the user's own browser: it moves the password to a third party.
- **Flinks' "supported institutions" page** is a short sample. The full list comes from its `/Institutions` endpoint, so absence from the page is not proof that a bank is missing [S6].
- **Coverage changes fast.** Before signing anything, test Vancity, Coast Capital, First West and BlueShore in each sandbox and production trial. Record the date tested.
- **Out of scope:** brokerage APIs (Questrade-style), Interac's verification service (identity, not transactions), and payments platforms such as VoPay or Zūm Rails, which resell aggregator data for payments.

### Other accounting products, for comparison

- **Xero:** Partnered with Flinks for Canadian feeds, starting with National Bank and EQ direct feeds [S26].
- **Servus:** Tells its commercial members they can link QuickBooks or Xero "via bank feed or screen scraping" [S27].
- **What it means for us:** Even large vendors mix API feeds with credential scraping in Canada and still keep file import.

## 3. Option: a scheduled browser connector (local only)

This turns the one-off Vancity script into a feature: the person's own logged-in bank session, on their own computer, read on a schedule.

### How it runs

- **Where:** Only in the Electron desktop app, never on hosted servers. The existing Docker `connector-runner` / `blitzbrowser` stack (`docs/browser-connectors.md`) is for operator tasks and must not host bank sessions.
- **Sign-in:** A dedicated browser partition per workspace and bank (for example `persist:bankfeed:<societyId>:vancity`). The person signs in on the bank's real page in a visible window. Societyer never sees or stores the password.
- **Collecting data:** Once signed in, a per-bank adapter reads the bank's own JSON, the same calls the Vancity script used:
  - accounts: `id`, `lastFour`, `type`, `currency`, `currentBalance`, `availableBalance`;
  - transactions: `transactionDate`, `transactionAmount`, `debitCreditFlag`, `transactionDescription`, `transactionReference`, `confirmationNumber`, `transType`, `balance`.
  - The adapter turns these into `ProviderAccountInput` and `ProviderTransactionInput` and calls the same import mutation as any provider.
- **Schedule:** While the app is open, check once a day, and on launch if the last check is more than 24 hours old.
  - If the bank session has expired, do not try to sign in. Show "Sign in to Vancity to fetch new transactions" with a button that opens the bank window.
  - There is no background daemon and no run when the app is closed.
- **Stable ids for dedup:**
  - `externalId = vancity:<accountId>:<transactionReference or confirmationNumber>` when the bank gives one.
  - Otherwise `vancity:<accountId>:<date>:<amountCents>:<hash(description)>:<n>`, where `n` counts identical lines on the same day.

### MFA

- The person completes any one-time code or device prompt themselves, in the bank's window.
- Societyer never stores a TOTP seed, SMS code or security answer, and never fills a password or code automatically.
- If the bank asks again on a scheduled run, the run stops and asks the person.

### Fragility

- The bank's JSON is undocumented. A site redesign, new field names, bot detection or a new device check can break the adapter with no warning.
- Each bank needs its own adapter. We would support only banks a real customer uses (Vancity first). A broken adapter shows "Vancity changed its website; import a statement file until we update" and links to file import.
- Contract tests run against saved, scrubbed sample responses, so a format change fails loudly instead of importing nonsense.

### Terms of service and liability

- **Bank agreements:** Canadian banks' electronic access agreements put losses from sharing credentials on the customer.
  - RBC lets customers share a password with an aggregator but takes no responsibility for resulting losses [S28].
  - CIBC and National Bank say the same [S29][S30].
  - The FCAC warns that sharing online banking credentials can cost you the bank's protection against unauthorized transactions [S31].
  - **Vancity:** We did not find Vancity's online banking agreement text. **Read it before shipping.** Many agreements also forbid automated access.
- **Why the local design is the least risky version:**
  - The password stays with the person who typed it into the bank's page. No third party holds it.
  - The automation runs on the person's own machine, under their own session.
  - The person is told plainly that the bank's terms may still treat automated reading as a breach.
- **Debit Card Code:** The Canadian Code of Practice for Consumer Debit Card Services is a voluntary code overseen by the FCAC. Banks usually cover losses only if the cardholder protected their card and PIN [S32].
  - It covers *consumer* debit cards. A society's business account is usually governed by a business banking agreement that puts more risk on the organization.
  - Our position: assume no bank refund applies to anything that goes wrong through a connector.
- **Real-Time Rail:** It launched 2026-11-09, with participants onboarding in waves through 2027 [S33].
  - Instant, final payments make a hijacked bank session more costly, which is another reason the connector must never click anything but "read".
  - RTR payments will also bring new description formats, so transaction rules may need new patterns.
- **The new Act:** Once in force, the screen-scraping prohibition may cover this connector. **Open legal question:** does a user's own app reading their own session count?

### Why opt-in and local-only

- No hosted server ever holds a bank session cookie. A breach of Societyer's cloud can't reach anyone's bank.
- The person who knows the bank relationship turns it on, sees it run, and can sign out of the bank at any time.
- Turning it on shows a one-screen notice covering:
  - the bank's terms, and that losses may be the organization's;
  - that it is read-only;
  - that it stops when the app is closed;
  - how to turn it off.
- It is off by default. It's per bank and per workspace, and only Owner or Admin can enable it (section 4).
- It retires bank by bank as accredited API access arrives.

## 4. Consent

### Who can connect

- **Who:** An Owner or Admin with `financials:write`, the same gate as `financialHub:saveWaveCredential`. The workspace's MFA policy applies (`workspaceRequiresMfa`).
- **Attestation:** The person must confirm they are an authorized online banking user of the account, or have the signing authorities' permission.
  - For a society, we suggest (but don't require) a board resolution or treasurer authorization. It can be attached to the consent record as a document.
- **Others:** Directors and Members see the connection status, not tokens. Viewers see nothing about connections.

### What the society agrees to

Shown before the aggregator or bank window opens, in plain words:

- Which provider will read the data (Plaid, Flinks, or "your own browser on this computer").
- What it reads: account list, balances and transactions, how far back, and how often. What it does not read: the password (aggregator), identity details, account numbers, statements.
- Where data is processed. For example: "Plaid may process data in the United States." Societyer's own hosting location is shown too.
- How long consent lasts. Aggregators: 12 months, matching the new federal rule [S2], even where the aggregator would allow longer. Browser connector: until turned off.
- How to stop it, and what happens to data afterwards (section 5).
- That bank terms may put losses on the organization (browser connector and credential-based aggregator links).

### The record of consent

The draft rules require keeping consent records [S4]. An append-only `bankFeedConsents` row stores:

- who, when, and their role at the time;
- the provider and institution;
- the accounts chosen;
- the scope and history window;
- the version of the notice text;
- the expiry;
- the attestation;
- an optional authorizing document.

Renewal and revocation add new rows; old rows are never edited. An `activity` entry is also written, as the vault already does.

### Revocation

- **Who:** Any Owner or Admin, or the person who connected, can disconnect.
- **Disconnecting does three things:**
  1. Calls the aggregator's delete or remove call. Plaid `/item/remove` also ends the monthly charge [S18].
  2. Revokes the vault token (`revokeIntegrationCredential`).
  3. Sets the connection to `disconnected`.
- **Browser connector:** Disconnect clears the browser partition (cookies and storage).
- **What stays:** Past lines remain in the books. They are bookkeeping records, not feed state.
- **Revoked elsewhere:** If the bank or aggregator tells us consent ended (for example Plaid `PENDING_DISCONNECT` or a revoked Item), the connection shows "Access ended at the bank" and records a revocation row.

### Privacy (PIPA and PIPEDA)

- **Which law:** BC societies and corporations handle personal information under BC PIPA. PIPEDA applies to commercial activity across borders and to federal works. See `docs/pipa-privacy-policy-help.md` for the obligations Societyer already explains.
- **What's personal in bank lines:** Descriptions carry personal information about third parties: e-transfer names and emails, members paying dues, donors, employees, refund recipients.
  - Collecting them is reasonable for keeping books.
  - The organization's privacy policy should say it receives bank data from a provider, and name the provider if data leaves Canada.
- **Minimization:**
  - Request only balances and transactions.
  - Never request identity, account-number or statement products.
  - Drop holder name, address, email and phone fields before anything is stored (Flinks returns these by default [S23]).
  - Keep only the fields the pipeline uses: date, amount, description, the bank reference, method, status.
  - Don't store raw aggregator or bank JSON.
  - Accounts the person didn't choose, such as a treasurer's personal account visible under the same login, are never written.
- **Retention:**
  - Imported lines follow the workspace's financial-records retention, as file-imported lines do (`retention review` cron).
  - Sync logs keep counts and error codes only, for 90 days.
  - Webhook bodies are not stored.

## 5. Credentials and tokens in the workspace vault

What's stored where

| Secret | Where | Who can read it |
|---|---|---|
| Aggregator client id and secret (Plaid `client_id`/`secret`, Flinks customer id and keys) | Deployment environment, like `SECRET_VAULT_ENCRYPTION_KEY` | Server only |
| Per-connection token (Plaid `access_token`, Flinks `LoginId`) | `secretVaultItems` via `writeIntegrationCredentialToVault`, linked by `financialConnections.credentialVaultItemId` | Server only, read with `_revealForServer` |
| Plaid `item_id`, Flinks request ids, sync cursor | On the connection row (not secret on their own) | Admins see a masked form |
| Bank password, MFA codes | **Never stored.** The aggregator's own UI (Plaid Link, Flinks Connect) or the bank's page collects them | Nobody in Societyer |
| Browser connector session | Electron partition on the person's computer, protected by the OS user account | Local only |

Details

- **Encryption:** Vault values are AES-GCM encrypted with the deployment's vault key (`v1.<iv>.<ciphertext>`). A hosted deployment refuses to store a secret without `SECRET_VAULT_ENCRYPTION_KEY` (`convex/secrets.ts`).
- **Vault record fields:**
  - `credentialType: "bank_feed_token"`, a new value so backups and screens can treat it specially;
  - `service: "Plaid"` or `"Flinks"`, `sensitivity: "high"`, `accessLevel: "restricted"`;
  - a new `revealPolicy: "server_only"`, which nobody can reveal in the UI, Owner included. An Owner gains nothing by seeing an aggregator token, and the token works only with our client secret.
- **Rotation:** Plaid lets you rotate an access token (`/item/access_token/invalidate`). Rotate on a suspected leak, on a vault key change, and yearly at consent renewal. Rotation goes through `writeIntegrationCredentialToVault` with the existing item id, so the link stays and an `activity` row is written.
- **Backups and transfers:**
  - Sealed backups (`secrets.sealed.json`) exist so a workspace can move.
  - Aggregator tokens are bound to the operator's aggregator account, so they are useless on another deployment and risky in a ZIP. **Never export `bank_feed_token` values**, even when the Owner chooses "passwords and tokens".
  - The connection row is exported. On restore it arrives as `needs_validation` with "Reconnect Vancity to resume the feed". `restoreSecrets` already handles connection readiness this way.
- **Deletion:**
  - Removing a connection revokes the aggregator item, then the vault value.
  - Deleting a workspace (30-day lock, then `purgeDue`) must revoke every aggregator item *before* the vault rows are purged. Otherwise the aggregator keeps reading and billing.
  - Add a step to the deletion plan that calls the aggregator's remove call for each feed connection and records the outcome on the tombstone.
- **Local-only workspaces:** These have no hosted server to hold the client secret or receive webhooks. They get file import and the browser connector only. **Open question:** offering aggregator feeds through an operator relay.

## 6. Data model and pipeline

### Reuse `financialConnections`

No new connection table. Additive fields (all optional):

| Field | Purpose |
|---|---|
| `provider` | New values: `plaid`, `flinks`, `bank_browser` |
| `syncMode` | New values: `aggregator`, `browser_local` |
| `institutionId`, `institutionName` | Aggregator's institution id; name shown to people |
| `providerItemId` | Plaid `item_id` / Flinks login reference, for webhook routing (index `by_provider_item`) |
| `syncCursor` | Plaid cursor, or last synced date for date-window providers |
| `historyStartDate` | Cutover: lines before it are not imported (see dedup) |
| `feedState` | `ok`, `syncing`, `reauth_required`, `consent_expiring`, `institution_down`, `adapter_broken`, `revoked` |
| `errorCode` | Machine code. `lastError` stays the plain sentence |
| `consentExpiresAtISO`, `lastConsentId` | Points at the latest `bankFeedConsents` row |
| `lastSuccessfulSyncAtISO`, `nextSyncAtISO` | Schedule; separate from `lastSyncAtISO`, which also counts failed attempts |
| `connectedByUserId`, `disconnectedAtISO` | Who and when |

New small table `bankFeedConsents` (append-only; section 4). It is separate because consent history must outlive the connection row.

On `financialAccounts`:

- `externalId` holds the aggregator or bank account id, as now.
- New `feedEnabled` (boolean). New `mask` (last four).

On `financialTransactions`:

- The existing `status` (`posted` | `pending`) and `method` fields already fit.
- New `sourceExternalIds` (array): extra ids this line answers to from other sources. It is the line-level twin of `aliasExternalIds`.
- Needs a new index `by_account_external` on (`accountId`, `externalId`).

### Mapping aggregator accounts to money accounts

After the aggregator returns the account list, the person picks, for each account, one of:

- **"Add as a new account"**: inserted under this connection, as provider syncs do now.
- **"Same as an existing account"**: say the Vancity chequing that already has CSV or OFX lines.
  - We insert the feed's account under this connection and immediately set `mergedIntoAccountId` to the chosen account, the same tombstone the Accounts page merge creates.
  - `refreshFinancialProviderDataPortable` already routes lines to the merge survivor and stamps `mergedFromAccountId`, so undoing that merge works as it does today.
- **"Don't import"**: `feedEnabled: false`. Nothing from that account is stored.

Matching suggestions use last four digits, currency and type. The person always confirms.

### Sync flow

```
webhook or schedule ──▶ action: read token from vault, call aggregator (cursor / date window)
                         │  drop disabled accounts, drop personal-info fields, drop lines before historyStartDate
                         ▼
                  normalize to ProviderAccountInput / ProviderTransactionInput
                         ▼
          mutation importBankFeedBatch (new; portable)
            1. cross-source dedup against lines already on the survivor account
            2. refreshFinancialProviderDataPortable (upsert; merge routing; payment protection)
            3. rules + payee aliases on newly inserted, uncategorized lines (same helpers as CSV import)
            4. update cursor, feedState, counts — in the same transaction as the lines
```

The cursor is saved in the same mutation as the lines, so a failed write never skips data. The action pages through all updates before calling the mutation, as Plaid recommends [S24]. Large batches split by account and date into several mutations, each idempotent.

### Changes needed in the shared refresh

- **History bound:** `refreshFinancialProviderDataPortable` reads *every* existing line of the connection and stops at 3,000 (`MAX_TRANSACTIONS`). A feed that runs for years will pass that.
  - Add an incremental variant that loads only the stored rows whose `externalId` is in the incoming batch. It uses the new `by_account_external` index on each feed account and on its merge survivor.
  - It keeps every protection the full refresh has: protected payments, posted journals, payroll guard, and rules for merged-account tombstones.
- **Rules:** The refresh does not run transaction rules or payee aliases today; CSV import does. Factor `rulePatchForTransaction` and the alias lookup out of `importBankCsvTransactions` into a shared helper that both call. Rules apply only to lines with no local coding, as the refresh already respects `categorizedBy` and the other locally-coded fields.

### Pending vs posted

- **Phase 1 and 2: posted lines only.** Pending lines are not stored. This avoids lines that change amount, vanish, or get reconciled before they settle.
- **Later, optionally:** pending lines stored with `status: "pending"`, never posted to the ledger and never reconcilable.
  - When the posted line arrives, Plaid links it through `pending_transaction_id`. We move any memo, receipt or category from the pending row to the posted row, then delete the pending row.
  - Pending rows with no posted match after 14 days are removed.

### Dedup with lines that came from files

File lines and feed lines have different ids, so the shared `externalId` key alone can't catch them:

- OFX FITID;
- CSV: today `csv:<accountId>:<date>:<amountCents>:<rowIndex>` when no id is given. The row index makes it unstable across files, and the parallel work moves it to date + amount + description.
- Feed: the aggregator id.

So:

1. **Cutover (default):** `historyStartDate` = the day after the newest file-imported line on that account. The feed brings only newer lines; older history stays as imported.
2. **Overlap check:** For the first sync, and any time the person asks for backfill, each incoming line is compared with survivor-account lines from other sources in a ±3-day window. A match needs the same amount in cents and a matching normalized description (case, spaces and reference numbers stripped).
   - **Exactly one unmatched candidate:** adopt it. Add the feed id to that line's `sourceExternalIds`, and insert nothing. Later syncs find it by that id.
   - **Two or more candidates** (for example two $20 e-transfers the same day): insert nothing yet. List the line under "Possible duplicates" for a person to pair or keep.
3. **After cutover:** A statement file imported later for the same dates goes through the same overlap check in reverse, so files and feed can be mixed safely.

### Reconciliation and balances

- Feed lines are ordinary bank lines. Matching to invoices, bills, payroll and receipts, and the reconciliation periods, work unchanged.
- The account balance from the feed is stored on `balanceCents`, as other providers do. It is shown next to the book balance with its "as of" time, never silently swapped in.
- A sign check on the first sync catches feeds that report money out as positive. Card accounts are confirmed with the person.

### Webhooks vs polling

- **Hosted, aggregator:**
  - Webhooks go to a Convex HTTP action, which verifies the signature (Plaid's signed webhook JWT; Flinks HMAC [S23]). It then schedules the sync action for the connection found through `by_provider_item`. The body is not stored.
  - Fallback: a cron in `convex/crons.ts`, for example `crons.interval("bank feed scan", { hours: 6 }, internal.bankFeeds.scan, {})`, picks connections whose `nextSyncAtISO` has passed. This is the same pattern as `workflow scan`.
  - Each connection syncs at most once an hour. The per-connection lock is the `syncing` state with a timeout.
- **Browser connector:** Polling from the desktop app only (section 3). No webhooks.
- **Consent expiry:** The daily `scan upcoming compliance` notifications pick up `consentExpiresAtISO` 14 days ahead.

### States people see

| State | What the page says | Action |
|---|---|---|
| ok | "Up to date. Checked 2 hours ago; 6 new lines." | — |
| syncing | "Checking Vancity…" | — |
| reauth_required | "Vancity needs you to sign in again before we can fetch new lines. Nothing already imported is affected." | Sign in again |
| consent_expiring | "Your permission for Plaid to read these accounts ends on 15 March." | Renew |
| institution_down | "Vancity isn't answering right now. We'll try again this afternoon." | Import a statement instead |
| adapter_broken | "Vancity changed its website, so automatic reading stopped. Import a statement until it's fixed." | Import a statement |
| revoked | "Access ended on 2 Dec (disconnected by Pat Lee). Past lines stay in your books." | Reconnect |
| account missing | "The bank no longer lists the account ending 4417. It may be closed." | Keep or hide account |

## 7. Cost model and recommendation

### Rough cost per organization

Assume a small society with 2 institutions and 3–4 accounts, around 100 lines a month.

| Option | Cash cost | Hidden cost |
|---|---|---|
| File import (CSV/OFX) | $0 | 10 minutes a month of someone's time |
| Local browser connector | $0 | Engineering time each time a bank changes its site; ToS risk stays with the org |
| Plaid pay-as-you-go | About $0.25–$0.30 per Item per month (third-party figure, **unverified**), so about $1 or less a month for 2 Items. No minimum per Plaid's billing docs [S18] | Production approval and security review; possibly US data processing; credit-union reliability unknown |
| Flinks Connect Starter | $500/month minimum on a 1-year term (≥ $6,000/year) for 200 monthly unique connections [S5]. That's about $2.50 a connection at full use, but $500/month even with one workspace | Only sensible at roughly 70+ active feed workspaces |
| MX, Finicity, Yodlee | Not public; enterprise contracts (we expect minimums; **not verified**) | Sales cycle |
| Inverite | CA$0.50–$0.75 per pull (third-party listing, **unverified**) [S22] | Built for one-time verification; daily pulls cost about CA$15–$25 a month per account |
| Becoming an accredited provider ourselves | $2,500 once + $10,000/year, plus insurance and a Canadian place of business [S4] | Not worth it. Use an accredited aggregator |

The aggregator contract is the operator's (whoever runs the deployment), not each society's. Societyer would pass the cost on or include it in a plan.

### Phases

**Phase 1: now**

- Finish OFX/QFX and saved mappings.
- Add the shared pipeline pieces: cutover, cross-source dedup, incremental refresh, rules on refresh, plain states.
- Formalize the Vancity pull as the opt-in, desktop-only browser connector, behind a notice, for the workspaces that already use it.
- Read Vancity's online banking agreement first.

**Phase 2: early 2027**

- Plaid pay-as-you-go pilot for hosted workspaces, starting with banks Plaid reaches through API agreements (RBC, TD), where it removes password sharing.
- Test Vancity and other BC credit unions in Plaid production and Flinks' sandbox. Write down success rates and re-auth frequency.
- Only reconsider Flinks if credit-union coverage is clearly better and enough workspaces use feeds.

**Phase 3: after the federal rules are in force (likely 2027–2028)**

- Use an aggregator that is on the Bank of Canada's accredited registry, with the 12-month consent and records the rules require.
- Switch each bank from credential to API as it joins; credit unions as they opt in (Caspian/FDX).
- Retire the browser connector for any bank with API access, and drop it entirely if the screen-scraping prohibition comes into force.

## Open questions

1. Does Vancity's online banking agreement forbid automated reading of a member's own session? Does Vancity plan FDX/Caspian access, and when?
2. Would the Act's screen-scraping prohibition, once in force, cover a member's own desktop app reading their own session?
3. Where does Plaid process and store Canadian data, and is a Canada-only option available? Same question for Flinks hosting.
4. Plaid's actual Canadian per-Item price, and whether pay-as-you-go includes Transactions in Canada.
5. Should local-only workspaces get aggregator feeds through an operator relay, which would hold the token on a server?
6. Is a board resolution required, or only suggested, before a society connects a bank feed?
7. How many days of overlap should the duplicate check use for credit unions that post e-transfers a day or two late?
8. Do we ever want pending lines, or is posted-only good enough for bookkeeping?

## Sources

All accessed 2026-12-01. Dates in brackets are publication dates where shown.

- [S1] Consumer-Driven Banking Act, S.C. 2026, c. 3, Justice Laws: https://laws.justice.gc.ca/eng/acts/C-36.75/
- [S2] Canada Gazette Part I, Vol. 160, No. 26, proposed Consumer-Driven Banking Regulations [2026-06-27]: https://gazette.gc.ca/rp-pr/p1/2026/2026-06-27/html/reg3-eng.html
- [S3] Finance Canada, "Canada takes next steps in implementing the Consumer-Driven Banking Framework" [2026-11-20]: https://www.canada.ca/en/department-finance/news/2026/11/canada-takes-next-steps-in-implementing-the-consumer-driven-banking-framework.html
- [S4] DLA Piper, "Preparing for open banking: key takeaways from Canada's draft consumer-driven banking regulations" [2026-08-14]: https://www.dlapiper.com/en/insights/publications/2026/08/preparing-for-open-banking-key-takeaways-from-canadas-draft-consumer-driven-banking-regulations ; and "The new Consumer-Driven Banking Act explained" [2026-04]: https://www.dlapiper.com/en-ca/insights/publications/2026/04/the-new-consumer-driven-banking-act-explained
- [S5] Flinks pricing (no date on page): https://flinks.com/pricing/
- [S6] Flinks supported institutions (no date on page): https://docs.flinks.com/guides/connect/supported-institutions
- [S7] Plaid institution page, Desjardins: https://plaid.com/institutions/desjardins/ ; Plaid support, "What institutions does Plaid support": https://support.plaid.com/hc/en-us/articles/17549112773783-What-institutions-does-Plaid-support
- [S8] Finextra, "Plaid expands Canadian coverage" (names Vancity, Coast Capital; about 2019): https://www.finextra.com/pressarticle/77834/plaid-expands-canadian-coverage ; Plaid blog [2019-03-28]: https://plaid.com/blog/canadian-coverage-and-country-filter/
- [S9] S&P Global, National Bank completes Flinks acquisition [2021-12]: https://www.spglobal.com/market-intelligence/en/news-insights/articles/2021/12/national-bank-of-canada-completes-acquisition-flinks-technology-67887832 ; Fintech Futures, Flinks and National Bank open banking: https://www.fintechfutures.com/open-banking/flinks-and-national-bank-of-canada-launch-open-banking-solution
- [S10] Digital Transactions, "RBC inks deals with Plaid and Yodlee" [2022-06-15]: https://www.digitaltransactions.net/rbc-inks-deals-with-plaid-and-yodlee-to-help-jumpstart-open-banking-in-canada/
- [S11] TD Bank Group and Plaid North American data access agreement [2023-12-14]: https://td.mediaroom.com/2023-12-14-TD-Bank-Group-and-Plaid-enter-into-North-American-data-access-agreement
- [S12] Envestnet, "Envestnet completes sale of Yodlee to STG" [2025-09-02]: https://newsroom.envestnet.com/2025-09-02-ENVESTNET,-INC-COMPLETES-SALE-OF-YODLEE,-INC-TO-STG
- [S13] Open Banking Expo, LCUC selects Caspian One: https://www.openbankingexpo.com/news/open-banking-platform-partner-selected-by-collective-of-canadian-credit-unions/ ; Caspian One FDX-compliant go-live [2025-08]: https://globalfintechseries.com/fintech/caspian-one-open-data-launches-fdx-compliant-ecosystem-unifying-canadian-credit-unions-around-their-digital-strategies/
- [S14] GlobeNewswire, Caspian One Open Data and First West [2025-07-15]: https://www.globenewswire.com/news-release/2025/07/15/3115933/0/en/Caspian-One-Open-Data-and-First-West-partner-to-roll-out-the-Interac-verification-service.html
- [S15] CUInsight, Central 1 partners with Flinks [2024]: https://www.cuinsight.com/press-release/central-1-partners-with-flinks-to-introduce-open-banking-functionality-to-its-credit-union-members-and-financial-institution-clients/
- [S16] PocketSmith, "Canada: Sorry, the connection just isn't there anymore" and 2023 update: https://www.pocketsmith.com/blog/canada-sorry-the-connection-just-isnt-there-anymore ; https://www.pocketsmith.com/global-personal-finance-software/canada/
- [S17] Waypoint Budget, Vancity page (vendor marketing; © 2026): https://waypointbudget.com/budget-app/vancity ; Open Banking Tracker, Flinks + Vancity: https://openbankingtracker.com/flinks/vancity
- [S18] Plaid billing docs: https://plaid.com/docs/account/billing/ ; Plaid pricing: https://plaid.com/pricing ; third-party estimate (Activepieces, 2026): https://www.activepieces.com/blog/plaid-pricing-2026-cost-per-connection-and-request
- [S19] Wealthsimple help, Flinks or Plaid: https://help.wealthsimple.com/hc/en-ca/articles/12626962738971 ; FinlyWealth supported banks (single-source routing claims): https://www.finlywealth.com/money/help/articles/supported-banks
- [S20] BetaKit, CIBC partners with MX: https://betakit.com/?p=338812 ; Open Banking Tracker, Canada aggregators: https://openbankingtracker.com/country/canada/aggregators
- [S21] Mastercard, TD North American data access agreement with Finicity [2020]: https://www.mastercard.com/am/en/news-and-trends/Insights/2020/Td-creates-north-american-data-access-agreement-with-finicity.html
- [S22] Inverite help centre: https://intercom.help/inverite-insights/en/articles/14172901-what-is-inverite-and-what-does-it-do ; Smarter Loans listing (pricing, third-party): https://smarter.loans/company/inverite
- [S23] Flinks docs: GetAccountsDetail, nightly refresh, webhooks, HMAC: https://docs.flinks.com/api/connect/endpoints/account-linking/get-accounts-detail.md ; https://docs.flinks.com/guides/connect/nightly-refresh.md ; https://docs.flinks.com/api/connect/webhooks.md ; https://docs.flinks.com/reference/hmac
- [S24] Plaid Transactions docs (sync, webhooks, pending/posted): https://plaid.com/docs/transactions/ ; https://plaid.com/docs/transactions/webhooks/ ; https://plaid.com/docs/transactions/transactions-data/
- [S25] Plaid update mode and consent expiry: https://plaid.com/docs/link/update-mode/
- [S26] Xero, "Xero partners with Flinks": https://www.xero.com/ca/media-releases/xero-flinks-partner-in-canada-us/
- [S27] Servus, link accounting software (commercial): https://onlinemobilebanking.servus.ca/link-accounting-software-commercial
- [S28] RBC Electronic Access Agreement: https://www.rbcroyalbank.com/onlinebanking/electronic-access-agreement.html
- [S29] CIBC Electronic Access Agreement: https://www.cibc.com/en/legal/agreements/electronic-access.html
- [S30] National Bank online banking terms: https://nbc.ca/content/dam/bnc/particuliers/pdf/online-banking-terms-and-conditions.pdf
- [S31] FCAC consumer alert on sharing banking information with third parties [2018-03]: https://www.canada.ca/en/financial-consumer-agency/news/2018/03/consumer-alert-fcac-reminds-consumers-of-the-risks-in-giving-banking-information-to-third-party-online-services.html
- [S32] FCAC, Canadian Code of Practice for Consumer Debit Card Services: https://www.canada.ca/en/financial-consumer-agency/services/industry/laws-regulations/debit-card-code-conduct.html
- [S33] Payments Canada, RTR testing and launch: https://www.payments.ca/systems-services/payment-systems/real-time-rail-payment-system/testing-and-launch ; McCarthy Tétrault, RTR by-law published [2026]: https://www.mccarthy.ca/en/insights/blogs/techlex/canada-s-real-time-rail-moves-closer-to-launch-rtr-by-law-officially-published

Not verified, and flagged above: Vancity's agreement terms; current Plaid credit-union coverage; Plaid and Flinks data residency; Plaid's Canadian per-Item price; MX, Finicity and Yodlee pricing; Inverite pricing; any in-force date for the regulations or the screen-scraping ban.
