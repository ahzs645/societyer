# Local development sign-in

On a local backend, the sign-in page can list every active membership as a
"Sign in as" button. A click runs the ordinary password sign-in with one shared
local password, so the session, workspace choice and permissions are the real
ones. It is for testing roles quickly (Owner, Director, Member, Viewer) without
typing credentials.

## Where it works

All of these must hold, or it is off:

- **Backend:** `SOCIETYER_LOCAL_DEV_SIGN_IN=1`, `AUTH_MODE=convex`, and the
  deployment's own `CONVEX_SITE_URL` is `localhost`, `127.0.0.1` or `[::1]`.
  A hosted Convex deployment can't satisfy the last check, so
  `localDevAuth:provision` refuses there even if the flag were set.
- **Browser:** the Vite dev server only (`import.meta.env.DEV`; production
  builds drop the panel), `VITE_LOCAL_DEV_SIGN_IN=1`, and a loopback
  `VITE_CONVEX_URL`.

`localDevAuth:provision` is internal, so only someone holding the deployment's
admin key (the Convex CLI) can call it.

## Set it up

With the CLI pointed at your local deployment (for example
`CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`, or `--env-file`):

```sh
npx convex env set SOCIETYER_LOCAL_DEV_SIGN_IN 1
npm run dev:local-users            # add -- --env-file PATH if needed
```

The script:

1. Calls `localDevAuth:provision` with a shared local password (kept stable
   across runs; generated the first time).
2. For each active membership with an email address, it finds or creates the
   Better Auth login, marks the email verified, sets the shared password, and
   binds the membership to that login. Memberships bound to a login from another
   deployment (for example a restored backup) are rebound locally; a membership
   already bound to a different local login is skipped and reported. Each bind
   is recorded in the workspace's activity log.
3. Writes `VITE_LOCAL_DEV_SIGN_IN`, `VITE_LOCAL_DEV_PASSWORD` and
   `VITE_LOCAL_DEV_USERS` to `.env.development.local` (git-ignored, mode 0600),
   keeping any other lines in that file.

Restart Vite to pick up a new list. Run the script again after adding members.

## Notes

- The shared password is a local convenience, not a secret worth protecting,
  but it does sit in `.env.development.local` and is passed to the Convex CLI as
  an argument. Don't reuse it anywhere.
- Signing in by email and password still works next to the buttons.
- The guards are covered by `scripts/check-local-dev-sign-in.ts`.
