# Societyer Full for ChatGPT web

This is a private ChatGPT Sites plugin. An OpenAI ZIP that declares a server can show **Desktop only** in ChatGPT. The web version uses a hosted Worker and a private plugin provisioned by Sites. It requires neither the desktop app nor an uploaded archive. For public distribution use the [ChatGPT directory submission process](https://developers.openai.com/plugins/deploy/submission).

## Connect

1. In ChatGPT, open **Plugins → Personal → Created by you → Societyer Full**. Install or connect if prompted. The plugin belongs to the owner of the Site.
2. Open the private Site in the same account. Select **Continue with Societyer**, sign in, choose one enabled organization and review permissions. The initial selections are read-only. Enabling a proposal permission still requires a reviewer to approve changes in Societyer.
3. In a new chat, select **Societyer Full** and ask “Which organization am I connected to?” The workspace name requires overview permission. To switch, disconnect on the Site and reconnect. To revoke access independently, use **Settings → AI connectors** in Societyer.

## Build

Run `npm run build:plugins`, then `npm run test:plugins` (Node 22.13+). The ordinary web, shared and Pages builds also generate `dist-plugins/<portal>/<mode>/` offline. Use `full/web/` for Sites. The two ZIP files in each mode target clients accepting local plugin archives. Full includes `openapi.json` and the compiled web Worker. Board is a dedicated read-only remote MCP resource and can be added directly in ChatGPT. Each deployment uses one exact resource. Build a custom portal with `npm run build:plugins -- --url https://example.convex.site/mcp/full/portal.example.org --out /tmp/full`.

## Deploy a private copy

1. Register an owner-private ChatGPT Site that supports Workers, MCP and D1. Keep its exact HTTPS origin and project ID. Only deploy this Worker behind the Sites identity gateway. The gateway verifies the site-scoped user header. Never expose the Worker directly on workers.dev.
2. Add the exact Site origin followed by `/oauth/callback` to the Convex deployment's comma-separated `SOCIETYER_MCP_OAUTH_REDIRECT_URIS`. Preserve all other entries. Remove this entry before giving up the Site address. Never use a wildcard.
3. Register one public OAuth client at the issuer's `POST /oauth/register` with `client_name` set to Societyer Full, `client_uri` set to the Site origin, `token_endpoint_auth_method` set to `none` and `redirect_uris` containing only that callback. Keep the resulting client ID stable across releases.
4. Set runtime `APP_ORIGIN` (no trailing slash), `CLIENT_ID` and secret `CONNECTION_KEY` (32 random bytes encoded in standard base64) in Sites. Keep the key stable. Changing it requires disconnecting old sessions in Societyer and clearing the encrypted connections. Keep personal Site and plugin identifiers outside the public repository.
5. In the private Site source, merge `hosting.template.json` with the Site's `project_id` as `.openai/hosting.json`. Use the generated `server/index.js` as the Worker entry. Include the ordered `drizzle/` migrations in source and output. Use the included `build.sh` to stage the Worker. The deployment archive root contains `.openai/hosting.json`, `dist/server/index.js` and `drizzle/`. Publish as owner with private access. Check that the Site reports a connected MCP plugin. Republish after rebuilding to refresh the list of tools. Do not put a private plugin ID in the shared portal listing.
6. Verify a browser sign-in, profile check, permitted read, proposal, manual rejection and disconnect using a test workspace. If Sites is unavailable, [connect the hosted server directly](https://developers.openai.com/plugins/deploy/connect-chatgpt) using the resource in `connection.md`.

Tool discovery uses the compiled OpenAPI definitions and makes no Convex calls. The catalog shows capabilities. Societyer checks workspace opt-in, role, module availability and scopes on every execution. One action produces one request, with token refresh only when needed. The Site stores a single encrypted connection or pending authorization per Site user and no workspace records. Disconnect removes that row and asks Societyer to revoke the session. Uninstalling a plugin alone may leave an OAuth grant in place. There are no scheduled jobs or background model calls.
