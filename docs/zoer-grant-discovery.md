# Zoer grant discovery

Societyer can receive reviewed grant-discovery publications from the separate
`zoer-plugin-grants` package. The plugin owns public-source collection, captured
pages, extraction, source health and publication preparation. Societyer owns
workspace access, the discovery queue and each user's grant pipeline.

This first integration uses a bounded import into the existing discovery queue.
It does not extend the procurement catalog service or SharePoint publisher.
No change to the procurement plugin is required. Installing the plugin and
deploying this backend are separate steps; neither happens on a source checkout.

## First supported sources

The initial collector package implements CIHR ResearchNet, BC Arts Council,
PacifiCan, Northern Development Initiative Trust and Innovate BC. The complete
24-source library remains available as configuration, but the other 19 entries
are explicitly unsupported by this plugin version. Being present in the library
does not mean a source is collected or fully covered.

These directories include open and closed programs, financing and advisory
support. Records carry a funding type and opportunity status; unknown facts stay
unknown. Source receipts report listing records, processed detail pages,
processed documents, warnings and complete/partial/failed/unsupported status.
A successful HTTP fetch alone is not evidence of complete extraction.

## Pairing and use

1. Deploy the Societyer backend and frontend together. The additive schema adds
   four transport/monitoring tables and source metadata on discovery candidates.
   No migration of existing candidates is required.
2. As a workspace administrator with settings access, open Grants → Sources.
   Choose which of the supported sources this connection can publish, then
   create a pairing key in **Zoer grant discovery**.
3. In the installed Zoer grants plugin, enter the **Societyer address** and
   **Pairing key**. The address is the HTTPS origin serving Convex HTTP actions
   (`.convex.site` for Convex cloud), not the application's frontend URL.
4. Collect the selected sources. Review source receipts and discovered records.
   A source schedule can collect locally; publishing is an explicitly reviewed
   external write in this version.
5. Prepare a publication, inspect or download its frozen JSON, then publish it.
   The connection's selected sources must include the publication's sources.
6. Review the resulting discovery candidates in Societyer. **Accept** is a queue
   decision. **Add to pipeline** explicitly creates a Prospecting grant and
   links the candidate to it. Repeating that action returns the linked grant.

The browser generates a random 32-byte key and shows it once. Societyer stores
only its SHA-256 hash; Zoer holds the actual key in its endpoint store. Replacing,
disabling or removing a connection stops the old authority. Keys also stop
working if their creating administrator loses settings access, the grants
module is disabled or the workspace is being deleted. Exported workspace data
never contains the key hash; a destination deployment needs a new pairing.

## Publication protocol 1

The canonical contract is `shared/grantDiscovery/protocol.ts`, copied byte for
byte to the plugin. Requests are server-to-server:

```http
POST /grant-publisher
Authorization: Bearer <64 lowercase hexadecimal characters>
Content-Type: application/json

{"operation":"status","data":{}}
```

The receiver derives the workspace from the key; a request cannot choose a
different workspace. Unknown keys always receive 403. Request bodies are read
with a streaming 256 KiB ceiling. Malformed bodies receive 400; rejected
publications receive 409 without disclosing candidate data or credentials.

| Operation | Purpose |
| --- | --- |
| `status` | Returns protocol, connection identity, subscribed source IDs, latest/pending publication IDs and limits. |
| `begin` | Claims one publication ID with source receipts and the expected previously committed publication ID. |
| `batch` | Stages a sequential, checksummed batch. Identical replay is safe; a conflicting replay is rejected. |
| `commit` | Verifies the complete publication and atomically upserts discovery candidates and source health. |
| `abort` | Abandons a pending publication without changing candidates. |

Records use `(sourceId, programId, intakeId)` for identity. A later competition
or intake is a separate candidate. Factual revision hashes exclude observation
time and raw-page capture hashes, while retaining extracted facts and quoted
evidence. A changed navigation token does not create a source-change alert.

Each batch digest is SHA-256 of `stableStringify(records)`. The publication
digest is SHA-256 of `stableStringify(orderedBatchDigests)`. The shared stable
serializer sorts object keys. Counts, contiguous batch indexes, duplicate
identities, schemas and digests are validated before candidate writes. A
complete source receipt must have exactly its declared number of records;
partial receipts may publish fewer. Failed/unsupported receipts publish no
records. A zero-record publication can still report source health.

### Explicit limits

| Limit | Value |
| --- | ---: |
| Records in a batch | 50 |
| Batches in one publication | 10 |
| Records in one publication | 500 |
| Compact JSON record | 4,000 bytes |
| Combined staged batch JSON | 2,000,000 bytes |
| Source receipts per publication | 64 |
| Pending upload lifetime | 24 hours |
| Committed receipt/replay retention | 30 days |

Full captured HTML and document content stay with the collector. Published
records carry bounded facts and evidence URLs, quotes and hashes. Publications
over the limit fail explicitly; they are never silently truncated. Select fewer
sources per publication if necessary. A single source larger than 500 records
needs a future transport/catalog extension before it can be fully imported.

One connection may have one pending publication. The previous-publication
fence is checked at begin and commit, preventing an old prepared upload from
overwriting a newer commit. Key rotation and subscription changes invalidate
pending work. Older per-record observation timestamps are skipped, and an
older source receipt cannot replace newer source health.

After an interrupted upload, resume the same prepared publication so its
already-received batches can be replayed. Preparing a new publication does not
clear an old pending upload. To abandon an upload in this first UI, explicitly
turn publishing off and then on in Societyer; turning it off aborts pending
transport state. Then publish a newly prepared snapshot. An unused pending
upload also expires after 24 hours.

## Refreshes and pipeline ownership

On refresh the importer updates only source-owned candidate facts and evidence.
It retains the queue status and linked grant. Source changes are visible with
changed-field labels; unclear deadline wording remains source text. The
importer never edits the linked grant's requested amount, application, notes or
workflow status.

An absent record in a partial, failed or even complete snapshot is not interpreted
as closure or deletion. Closure must be an explicit source fact. Previously
collected records remain visible after a source outage.

When a source has not identified an intake, the candidate is a program overview.
If a later detail fetch reveals an explicit competition ID, that exact intake
gets its own candidate. The earlier overview is retained for review rather than
silently merged with an intake; existing pipeline records keep their copied facts.

Pipeline promotion copies the supported source facts, source references and
deadline wording, and links to the candidate atomically. A published maximum
award is not automatically the amount this workspace requests or receives.
If a linked grant was deleted, the user may explicitly create a replacement;
foreign-workspace links are refused.

Existing feed discovery also receives two correctness fixes: RSS publication
dates are no longer application deadlines, and saved mappings such as
`applicationDeadline`, `registrationDeadline`, `applicationUrl`, `amount` and
`eligibility` are recognized by the feed parser.

## Verification

Run `npm run test:grant-feed-parsers`, `npm run test:grant-candidate-promotion`,
`npm run test:grant-publisher`, `npm run test:portable-manifest`, and
`npm run build`. Candidate promotion is exercised through memory, local-store
and native Convex adapters. Publisher tests use real Convex transactions and
the HTTP route, including replay, authorization, source changes and rollback.

With the built plugin repository beside Societyer (or its path supplied in
`ZOER_GRANTS_PLUGIN_ROOT`), run `npm run test:grants-plugin-integration`. This
fixture uses the plugin's actual preparation and publication code against the
Societyer HTTP handler, then promotes and refreshes a candidate. It simulates a
lost response after the server receives a batch and verifies safe retry. It
does not contact or modify a deployed workspace.

Transport state is deployment-local and excluded from ordinary workspace
transfers. Workspace deletion removes publications and their child batches.
The hourly sweep only removes expired transport state; it does not remove
discovery candidates or grants.

## Follow-on work

Additional source adapters need saved-page fixtures, pagination checks, detail
and document coverage reports, and live qualification. Extending the existing
catalog service to a grants domain is appropriate when the bounded inbox
transport is too small or many workspaces should subscribe to one shared
catalog. Unattended external publication also needs an explicitly supported
host scheduling/authorization path; this plugin does not silently grant that
authority to local collection schedules.

The existing opportunity queue still reads all workspace candidates, including
their source snapshots. A publication's 500-record ceiling does not cap the
cumulative inbox. Add paginated, compact list reads before using this inbox as
a large or widely shared grants catalog.
