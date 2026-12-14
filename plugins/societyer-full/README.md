# Societyer Full

The regular build includes [plugin packages for desktop and a private ChatGPT web version](../societyer-web/README.md). Use the hosted plugin in a browser. ChatGPT can mark an uploaded MCP ZIP **Desktop only**.

For personal ChatGPT, start with [DDC North](https://societyer-board.ahzs645.workers.dev/?mode=full&portal=portal.ddcnorth.com) or [First Form](https://societyer-board.ahzs645.workers.dev/?mode=full&portal=portal.1stform.ca). The shortcut verifies the public server address. ChatGPT starts the sign-in request.

## Connect your AI assistant

1. An Owner or Admin enables **Allow AI connectors for this workspace** under Settings → AI connectors in Societyer. Confirm that sharing the selected information with your AI provider is allowed.
2. Under **Settings → AI connectors**, select **Read and propose changes → Connect to ChatGPT**. The button opens the matching public listing when available. Otherwise it copies the server URL and opens ChatGPT Plugins. The setup instructions stay in Settings if clipboard access is blocked. On older portals, use a shortcut above and choose **Copy URL and open ChatGPT**. For read-only access, choose Board instead.
3. In [ChatGPT Plugins](https://chatgpt.com/plugins), choose **+ → Add custom MCP server**. Name it **Societyer Full**, paste the server URL, and select **OAuth**. Choose **CIMD** if asked for client mode. Review the warning and choose **Create as a plugin**. Install and connect. If the plugin is already available in your account, open it and connect directly.
4. Sign in on your usual Societyer portal. Choose one workspace. Write permissions start unchecked. Select only the records and proposals you want to authorize. Changing permissions for the same Full connection disconnects its earlier sessions.
5. Start a new chat with **@Societyer Full**. Try “List grant reports due this quarter. Propose a reminder task for each report that lacks one.” Confirm details before requesting a proposal. Open the returned link to review the draft under **Agent tools → Approval inbox**. Approving runs the change under the reviewer's current permissions. Rejecting leaves the records unchanged.
6. Revoke access under **AI connectors → Disconnect**. Removing access stops future calls. Your AI provider's data policy applies to records already shared.

Never paste passwords or deployment credentials into chat. Test first with a fictional workspace and two roles. Verify sign-in, account selection, a permitted read, a proposal, approval, rejection, refresh and disconnect in each actual host.

## What the 21 operations cover

| Area | Read | Propose for approval |
| --- | --- | --- |
| Identity and overview | Connected profile, board brief | — |
| Meetings | List, details with permitted minutes, notes context, authorized transcript pages | Action items, transcript speaker labels |
| Documents | Search metadata and read excerpts | Add a new text document marked for review |
| Governance | Tasks, deadlines, commitments | Add tasks and open deadlines |
| Grants | Grant register and grant reports | Schedule a report against an existing grant |
| Insurance | Coverage type, insurer and renewal dates | Record a new policy term |

Every proposal is a pending record. The assistant cannot approve its own proposals, delete records, submit reports, make payments or purchase insurance. The scope labels for insurance correspond to the underlying finance permissions. The Full allowlist limits those permissions to insurance operations. No general ledger tools are exposed. Module availability and the current role can narrow access further.

## Integration design

The agent tool registry defines argument validation, result schemas and required permissions once. MCP and REST share the same execution code and approval policy. The existing Express integration gateway still serves its wider API under `/api/openapi.json` and Swagger UI at `/api/docs` when that gateway is running. The hosted Full actions live on the Convex HTTP origin.

| Interface | Address relative to the Convex HTTP origin |
| --- | --- |
| ChatGPT or Claude MCP | `/mcp/full/<portal-host>` |
| OpenAPI 3.1 | `/mcp/full/<portal-host>/openapi.json` |
| REST | `POST /mcp/full/<portal-host>/actions/<operationId>` |

Single-origin deployments can omit the final portal hostname in the MCP address. Use the exact URL from settings as the OAuth resource. Clients use authorization code with PKCE S256 and a supported registered callback. Each REST action takes the same JSON argument object as its MCP tool. Clients must obtain an OAuth access token for that exact Full connection. General, personal and Board tokens cannot authorize these actions.

For example, POST `{"horizonDays":30,"maxItems":5}` to `actions/get_governance_snapshot`. A read returns HTTP 200. A successful change request returns HTTP 202 with `pending_approval`, a draft ID and an approval path. Never retry a proposal automatically. For rate limits, honor `Retry-After`.

The Board and Full connections are limited to 20 authenticated requests per minute per grant or a lower deployment setting. Data tools share thresholds of 400 portable rows, 96 read operations and 2 MiB of portable data. The first row crossing a threshold is rejected after reading it. A brief divides the budget across four sections and identifies those it cannot show. It skips the full compliance engine. Serialized tool results are capped at 48 KiB before MCP framing. Standard authentication, approval, audit and database overhead still apply. No new AI provider calls, synchronization jobs, queues or periodic scans are required.

## ChatGPT installation links

A personal plugin belongs to its creator. Keep personal plugin IDs out of shared configuration. For team distribution a ChatGPT administrator can use **Admin → Plugins → Add → Create MCP plugin** and set the allowed roles. See [custom MCP servers](https://developers.openai.com/api/docs/guides/custom-mcp-server).

After public publication, put the verified public plugin ID from ChatGPT in `shared/mcp/chatgptListings.json` under the exact OAuth resource URL it serves. Only IDs beginning with `plugin_asdk_app_` are accepted. Deploy the updated panel and Worker. Other portal and mode combinations keep their own setup path. Never put credentials, arbitrary redirect URLs or user information in this file.

The public helper cannot see whether a person has connected. The signed-in panel uses the personal OAuth sessions from the existing workspace subscription. It shows the connected state only for a live grant and a matching live callback session. Run `npx tsx scripts/check-assistant-connections.ts` to verify these rules.

## Build and release

Run these from the repository root, substituting the other portal host when needed.

```sh
host=portal.ddcnorth.com
url="https://industrious-cricket-610.convex.site/mcp/full/$host"
folder="/tmp/$host/full"
npm run build:plugins -- --url "$url" --out "$folder"
python3 -B plugins/societyer-board/verify.py "$folder"
npx tsx plugins/societyer-full/export-openapi.ts "$url" > "$folder/openapi.json"
node plugins/societyer-full/export-docs.mjs "$folder"
npm run test:mcp-oauth-origins
npm run test:mcp-oauth
npm run test:mcp-endpoint
npx tsx scripts/check-agent-tools.ts
npm run test:authorization-policy
npm run test:shared-frontend
npm run build:shared
```

Follow the shared project release instructions in `plugins/societyer-board/README.md`. Inspect the Convex dry run and reconcile any unpublished production revisions before replacing either shared deployment. The Full and Board fields on agentGrants are optional. No workspace opt-in or grant migration is required. After deployment run `node plugins/societyer-full/smoke.mjs` and the Board smoke test. The standalone setup page can supply the connection addresses independently of the in-app settings card.

These are private packages. Developer verification, approved website, support, privacy and terms URLs, a reviewer account and a walkthrough are still needed for public distribution. See [ChatGPT connection instructions](https://developers.openai.com/plugins/deploy/connect-chatgpt) and [directory submission](https://developers.openai.com/plugins/deploy/submission).
