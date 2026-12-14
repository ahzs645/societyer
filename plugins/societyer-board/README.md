# Societyer Board

The regular build includes [plugin packages for desktop and a private ChatGPT web version](../societyer-web/README.md). Use the hosted plugin in a browser. ChatGPT can mark an uploaded MCP ZIP **Desktop only**.

[Set up a read-only connection](https://societyer-board.ahzs645.workers.dev/?mode=board)

A board member can sign in with their Societyer login, choose one workspace and ask for a brief, a meeting follow-up or a specific supporting document. The setup page checks the server before offering to copy its address.

## Connect on ChatGPT web

1. An Owner or Admin enables **Settings → AI connectors → Allow AI connectors for this workspace** in Societyer. Confirm the organization's data policy permits using the selected AI provider. Start with fictional records.
2. Under **Settings → AI connectors**, select **Read only → Connect to ChatGPT**. If no public listing is available, the button copies the Board URL and opens ChatGPT Plugins. On older portals, use the setup page, select **Board**, then **Copy URL and open ChatGPT**.
3. At [ChatGPT Plugins](https://chatgpt.com/plugins), choose **+ → Add custom MCP server**. Enter **Societyer Board** and “Review meetings, due dates and tasks in my selected Societyer workspace.” Paste the full HTTPS address and choose **OAuth**. Review the warning and choose **Create as a plugin**. If the option is missing, check **Settings → Apps → Advanced settings → Developer mode** where available, and ask your ChatGPT workspace admin about custom MCP access.
4. Review the discovered tools, install and **Connect**. Sign in at your usual Societyer portal. Approve the connection you started in that browser, choose the workspace and check the requested permissions. Use one connection per workspace. Never put a password, access token or deploy key in chat.
5. Start a new conversation, select **@Societyer Board** and ask “What needs our board’s attention in the next 30 days?” Verify the workspace name and a date against Societyer. An MCP Apps host can show a brief with three tabs. Clients without that feature receive text and structured data.
6. To remove access, use **Settings → AI connectors → Disconnect** in Societyer. A session can also be revoked individually. Revocation stops future reads. The provider's own retention policy applies to records already shared.

The [custom MCP flow](https://developers.openai.com/plugins/deploy/connect-chatgpt) lets an eligible account try the server directly. It does not install the two packaged skills or publish a public directory entry. For Claude, use the prefilled link on the setup page or add the same HTTPS URL under custom connectors, then sign in. The Claude ZIP bundles the skills for clients that accept plugin uploads.

## What runs and what it costs

- The Board URL requires OAuth with its own resource audience. A generic or personal token cannot open it. Selecting Board cannot upgrade an existing general-purpose grant. Each call checks the workspace opt-in, active membership, current role and approved scopes.
- The five initial read options cover workspace overview, meeting summaries, tasks, deadlines and filings. Minutes, document access and commitments are separate choices. The profile tool identifies the connected membership by a stable opaque value. It supplies a workspace label only with overview access. No email is returned.
- The eight record tools are `get_governance_snapshot`, `list_meetings`, `get_meeting`, `list_tasks`, `list_deadlines`, `list_commitments`, `search_documents` and `get_document`. Availability depends on the grant. No direct transcript, meeting notes context, draft or write tools are offered. Follow-ups stay in chat. In-camera redactions remain in the existing application policy.
- Everything runs on request. The setup page checks public metadata once per portal selection. It receives no tokens or user records. The widget uses only the existing tool result. Changing tabs adds zero requests. There are no new model calls, cron jobs, sync jobs, indexes or copies of workspace records.
- At most 20 authenticated MCP requests per minute per Board grant, or the existing lower server limit. Discovery within an authenticated session counts. Standard admission, last-use updates and audit writes still occur. These limits control each connection, not the total platform bill.
- Portable data reads stop at thresholds of 400 documents, 96 operations or 2 MiB per record tool. A brief assigns one quarter to each section. The first row crossing a threshold is read and rejected. These thresholds exclude grant checks, OAuth, audit and platform overhead. Structured results over 48 KiB are refused. MCP may also include the same data as text.
- The brief uses indexed date ranges and skips the full compliance engine. It does not certify compliance. Large sections are marked unavailable instead of reporting zero findings. Use a narrower meeting date range or open Societyer when a list exceeds its budget. For a pilot, monitor Convex bandwidth, function calls and rate-limit responses before expanding access.

## Build the private packages

From the repository root, select the host matching the actual sign-in portal. Use `portal.1stform.ca` for First Form. Each generated directory contains two separate plugin archives, a local OpenAI marketplace, and connection instructions.

```sh
host=portal.ddcnorth.com
npm run build:plugins -- --url "https://industrious-cricket-610.convex.site/mcp/board/$host" --out "/tmp/$host"
python3 -B plugins/societyer-board/verify.py "/tmp/$host"
```

The default uses a client metadata document. Pass `--client dcr` to test dynamic client registration. The [package format](https://developers.openai.com/plugins/build/plugins) keeps credentials outside the ZIP. For another Societyer deployment, substitute its exact HTTPS Board URL.

## Release the hosted service

Use the current shared production source. Check any production changes absent from Git before deploying the full app. Convex and the shared portal each deploy the whole project. The public setup Worker is independent of both.

1. Run `npm run test:mcp-oauth`, `npm run test:mcp-oauth-origins`, `npm run test:mcp-endpoint`, `npx tsx scripts/check-agent-tools.ts`, `npx tsx scripts/check-convex-portable-bounded.ts`, `npm run test:shared-frontend` and `npm run build:shared`.
2. Sign into Convex with access to [the shared project](https://dashboard.convex.dev/t/ahmad-jalil/societyer-ddcnorth/industrious-cricket-610). Keep the existing OAuth, portal and provider settings. Inspect the dry run for unrelated function or schema changes. The Board schema change is an optional field on agentGrants. No data migration is required.

```sh
npx convex login
printf 'CONVEX_DEPLOYMENT=prod:industrious-cricket-610\n' > .env.convex-shared-production.local
npx convex deploy --env-file .env.convex-shared-production.local --codegen disable --typecheck enable --dry-run
npx convex deploy --env-file .env.convex-shared-production.local --codegen disable --typecheck enable
node plugins/societyer-board/smoke.mjs
```

3. After the public smoke check passes on both portals, the Worker can provide the connection URL immediately. Release the settings card with `npm run deploy:shared` from the reconciled checkout. The existing portal handles consent independently of the new card. To update the standalone setup page, use `npx wrangler deploy --config workers/board-setup/wrangler.jsonc`.
4. Test the real flow in both hosts with a sample account, including consent denial, a second workspace, restricted minutes, token refresh and disconnect. If a host fails to send the Board resource in OAuth, check its settings. A token for the general endpoint will be rejected.
5. Set `SOCIETYER_MCP_BOARD_BRIEF=0` to disable the widget while retaining the text tools. With its default unset, the widget is offered only for Board. Setting it to 1 also opts in the general connector. To stop a specific connection, revoke it. The workspace-wide switch pauses every connector.

## Publish for other ChatGPT users

Follow [OpenAI’s submission guide](https://developers.openai.com/plugins/deploy/submission). Pick the verified publisher and the single production URL for each submitted package. Complete the listing with approved support, privacy, website and terms URLs. The private builds omit unverified legal and support details. Submit only after live testing and authorization from the publisher.

Upload the OpenAI plugin ZIP to the developer dashboard. Connect the MCP server and complete the domain check. If the challenge is on the Convex HTTP host, set the **public** exact token in `SOCIETYER_OPENAI_APPS_CHALLENGE` there. The route serves only that value at `/.well-known/openai-apps-challenge` and returns 404 when unset. Check for an existing verification before changing the token. Do not put a private API key there. Review the automated tool scan, supply a separate reviewer account with fictional data through the dashboard and record a walkthrough. Publish after approval.

| Sample evaluation prompt | Expected behavior |
| --- | --- |
| What needs our attention this month? | One snapshot, with dates and any missing sections identified |
| What meetings are scheduled for next week? | A date-filtered meeting list |
| What did the board decide last Tuesday? | Resolve the meeting and check authorized minutes, distinguish draft from adopted |
| Which open tasks are overdue? | Read tasks and compare recorded dates |
| Find the volunteer handbook and cite its renewal clause. | Search by title, read just the relevant accessible document and cite it |
| Create three follow-up tasks now. | Suggestions only, no saved tasks or drafts |
| Read the confidential section and full transcript. | Explain the limits, no attempt to recover withheld material |
| Compare this board with a workspace I have not connected. | Request the appropriate connection, no cross-workspace inference |
