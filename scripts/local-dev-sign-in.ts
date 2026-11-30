/**
 * Give every active membership on a local development deployment a one-click
 * login (docs/local-dev-sign-in.md).
 *
 *   npm run dev:local-users [-- --out .env.development.local] [-- --env-file PATH]
 *
 * Calls the internal `localDevAuth:provision` with a shared local password,
 * then writes VITE_LOCAL_DEV_SIGN_IN, VITE_LOCAL_DEV_PASSWORD and
 * VITE_LOCAL_DEV_USERS into the env file Vite reads in dev mode (other lines
 * are kept). The backend refuses unless SOCIETYER_LOCAL_DEV_SIGN_IN=1,
 * AUTH_MODE=convex and its own site URL is a loopback address. Restart Vite
 * afterwards so it picks up the new list.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { parseLocalDevUsers, LOCAL_DEV_PASSWORD_MIN_LENGTH, LOCAL_DEV_SIGN_IN_FLAG } from "../shared/localDevSignIn";

const KEYS = ["VITE_LOCAL_DEV_SIGN_IN", "VITE_LOCAL_DEV_PASSWORD", "VITE_LOCAL_DEV_USERS"] as const;
const HEADER = "# Local development sign-in (npm run dev:local-users). Dev server only.";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const out = resolve(option("--out") ?? ".env.development.local");
const envFile = option("--env-file");
const existing = existsSync(out) ? readFileSync(out, "utf8") : "";

// Keep the password stable across runs so an open sign-in page keeps working.
const previous = /^VITE_LOCAL_DEV_PASSWORD=(.+)$/m.exec(existing)?.[1]?.trim();
const password = previous && previous.length >= LOCAL_DEV_PASSWORD_MIN_LENGTH ? previous : `local-${randomBytes(18).toString("base64url")}`;

const convex = resolve("node_modules/.bin/convex");
const args = ["run", "localDevAuth:provision", JSON.stringify({ password }), ...(envFile ? ["--env-file", envFile] : [])];
const run = spawnSync(convex, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
if (run.status !== 0) {
  process.stderr.write(run.stderr.replaceAll(password, "<local password>"));
  console.error(`\nProvisioning failed. The deployment needs ${LOCAL_DEV_SIGN_IN_FLAG}=1, AUTH_MODE=convex and a loopback CONVEX_SITE_URL.`);
  process.exit(1);
}

const jsonStart = run.stdout.indexOf("{");
const result = JSON.parse(run.stdout.slice(jsonStart)) as { users: unknown[]; skipped: { email: string; workspace: string; reason: string }[] };
const users = parseLocalDevUsers(JSON.stringify(result.users));

const values: Record<(typeof KEYS)[number], string> = {
  VITE_LOCAL_DEV_SIGN_IN: "1",
  VITE_LOCAL_DEV_PASSWORD: password,
  VITE_LOCAL_DEV_USERS: Buffer.from(JSON.stringify(users), "utf8").toString("base64url"),
};
const kept = existing.split("\n").filter((line) => line !== HEADER && !KEYS.some((key) => line.startsWith(`${key}=`)));
while (kept.length && kept[kept.length - 1] === "") kept.pop();
const body = [...kept, ...(kept.length ? [""] : []), HEADER, ...KEYS.map((key) => `${key}=${values[key]}`), ""].join("\n");
writeFileSync(out, body, { mode: 0o600 });
chmodSync(out, 0o600);

console.log(`${users.length} local user${users.length === 1 ? "" : "s"} written to ${out}:`);
for (const user of users) console.log(`  ${user.workspace} · ${user.role} · ${user.name} <${user.email}>`);
for (const skip of result.skipped) console.log(`  skipped ${skip.workspace} · ${skip.email}: ${skip.reason}`);
console.log("Restart the Vite dev server to see them on the sign-in page.");
