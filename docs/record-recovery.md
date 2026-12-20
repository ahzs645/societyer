# Record recovery in Societyer

## Find or restore a deleted record

Open **Recycle Bin** from the workspace menu or global search. This works in Simple and Advanced views. After moving something, the notification also offers **Undo** and **View bin**. An item stays in its original workspace.

Search and filters apply to the current page of up to 50 entries. Other pages may contain matches. Filter by record type, person or expiry. Choose **Restore** on a record or select multiple records to restore them together. The service checks your permissions again before making changes.

Restoring uses the original record IDs. Independent tasks and library documents stay available when their source meeting moves to the bin. Recovery reconnects unchanged links and leaves conflicting links alone. Review any skipped links. If a child record or shared attachment is already in the bin, restore it first so it can move with the group. A restored task, meeting, deadline, filing or grant report may need to be reviewed and saved to resume calendar sharing or reminders. Restored workflows stay paused. Review the trigger and authorize the schedule again.

## Choose the right action

* For a meeting created by mistake, use **Move to Recycle Bin** in its list, timeline or detail actions. Its eligible agenda, draft minutes, private notes, recordings, transcripts and other owned material move as a group. Untouched pending motions generated when scheduling can move with it. Recorded votes, approved minutes, confidential minutes, published agendas, linked governance history and some transcription jobs prevent removal.
* For a scheduled event that will no longer happen, set the meeting status to **Cancelled**. Archive a meeting to take it off the active list while keeping its history. The **Archived** filter lets you reopen archived meetings. Correct approved minutes through the amendment process.
* For a mixed bulk selection of meetings or tasks, review the protected count and reasons. Confirm only the eligible records. The server checks the selection again in one transaction. If an eligible item becomes protected, refresh the selection and retry.
* For a departing member, use the inactive status. For a director, end the term. A restore never grants account access. Manage invitations, credentials and workspace roles in access settings.
* For issued invoices, signed documents, posted payments, filed evidence and similar records, use the applicable void, reversal, amendment or retention process. A record's presence in the bin never authorizes bypassing a hold.

### Supported record families

| Area | Eligible records |
| --- | --- |
| Meetings and governance | Meetings, recordings, meeting templates, motion templates, unlinked draft motions, unsigned written resolutions |
| Work and planning | Tasks with subtasks and attachments, notes, goals, deadlines, unused workflows |
| Library and compliance | Documents with versions, draft policies, draft agreements, unfiled filings |
| People | Employees without employment or payroll history, eligible volunteers and unused screening requests |
| Funding and operations | Grants with eligible reports and employee links, unused spend budgets, unused inventory items, draft invoices |

Eligibility also depends on existing references, evidence and the permissions for that area. For example, a draft invoice number remains reserved while in the bin. A restored meeting template will not replace a newer default. Record types outside this list retain their existing controls. Removing an individual link, changing a field, removing account access, deleting a whole workspace and cleaning up notifications are separate operations.

## Workspace settings and permissions

Owners can open **Settings → Record recovery**, or use **Recovery settings** in the bin.

| Action | Default access |
| --- | --- |
| Move an eligible item | Users with the relevant write permission and record access |
| View and restore own removals | The person who removed the item, while still authorized |
| Review and restore other people's removals | Owners and Admins within their access |
| Change settings, place or release a hold | Owner |
| Delete one item forever | Owner, with optional delegation to named active Admins |
| Empty eligible items on a page | Owner, with a separate delegation to named active Admins |

Owners can limit move and restore to Owners and Admins by record type. Delegated rights stop applying when a user loses their Admin role. Private note content is excluded from summaries. The activity log records changes to recovery settings, removal, restore, holds and permanent deletion. Use a short reason without sensitive record contents.

A hold blocks both restore and permanent deletion. Releasing a hold with automatic expiry enabled gives at least one more day for review. The expiry job checks retention rules again. Review the applicable retention policy separately before permanently deleting documents.

**Delete forever** and **Empty bin** require a reason and the exact workspace name. Hosted sessions must also supply verified sign-in evidence from the last 15 minutes. Providers that lack this evidence cannot perform manual permanent deletion. Trusted local workspaces use their local identity. The bulk action covers one unfiltered page of eligible records, skips held records and checks that the page has not changed. It does not empty other pages.

## Expiry, files and rollout

The default recovery period is **30 days**. Owners may select 7, 30, 60 or 90 days for future removals or turn automatic expiry off. Turning it off pauses scheduled cleanup. Previously scheduled overdue items may expire after it resumes. New items moved while it is off stay manual. An existing scheduled item's original expiry is preserved when the period changes.

Hosted cleanup runs every 15 minutes, scheduling up to 50 groups per sweep in separate transactions. Failed groups can retry. Local cleanup checks up to 10 due groups when an Owner opens the workspace. Timing is approximate. A group over the 300-row safety limit must be reduced or archived. Permanent deletion cannot be undone in Societyer.

The hosted service checks ownership and other references before deleting supported Convex file objects. Provider originals, local files, backups and files with ambiguous ownership need separate review. Restoring a record does not recreate a file removed independently. Recovery only applies to removals made through supported operations after this feature is installed. Older hard-deleted data requires a surviving copy.

For maintainers, deploy the optional schema fields, indexes, handlers and scheduled job together before releasing the client. Check access, the configured session provider and the expiry setting in a test workspace first. Run `npm run test:record-recovery` for isolated Convex checks and `tests/interface-recovery.spec.ts` with the interface Playwright configuration for the demo flows. Keep destructive tests on fictional data.
