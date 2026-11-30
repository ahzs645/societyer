/** Guards for local development sign-in: loopback only, flag required, strict user parsing. */
import assert from "node:assert/strict";
import { isLoopbackUrl, localDevSignInAllowed, parseLocalDevUsers } from "../shared/localDevSignIn";

for (const url of ["http://127.0.0.1:3241", "http://localhost:3211", "https://localhost", "http://[::1]:3211"]) {
  assert.equal(isLoopbackUrl(url), true, url);
}
for (const url of [
  undefined, "", "not a url", "ftp://127.0.0.1", "https://industrious-cricket-610.convex.site",
  "http://192.168.1.5:3211", "http://10.0.0.2", "http://societyer.k8s.home:3221", "http://app.localhost", "http://127.0.0.1.example.com",
]) {
  assert.equal(isLoopbackUrl(url), false, String(url));
}

const local = { SOCIETYER_LOCAL_DEV_SIGN_IN: "1", AUTH_MODE: "convex", CONVEX_SITE_URL: "http://127.0.0.1:3241" };
assert.equal(localDevSignInAllowed(local), true);
assert.equal(localDevSignInAllowed({ ...local, SOCIETYER_LOCAL_DEV_SIGN_IN: undefined }), false, "flag required");
assert.equal(localDevSignInAllowed({ ...local, SOCIETYER_LOCAL_DEV_SIGN_IN: "true" }), false, "flag must be exactly 1");
assert.equal(localDevSignInAllowed({ ...local, AUTH_MODE: "none" }), false, "Convex-hosted auth required");
assert.equal(localDevSignInAllowed({ ...local, CONVEX_SITE_URL: "https://industrious-cricket-610.convex.site" }), false, "hosted deployment refused");
assert.equal(localDevSignInAllowed({ ...local, CONVEX_SITE_URL: undefined }), false, "site URL required");

assert.deepEqual(parseLocalDevUsers(undefined), []);
assert.deepEqual(parseLocalDevUsers("{"), []);
assert.deepEqual(parseLocalDevUsers(JSON.stringify({ email: "a@b.c" })), []);
assert.deepEqual(
  parseLocalDevUsers(JSON.stringify([
    { email: "m@x.ca", name: "Mia", role: "Member", workspace: "B" },
    { email: "o@x.ca", name: "Oli", role: "Owner", workspace: "B" },
    { email: "bad", name: 3, role: "Owner", workspace: "B" },
    { email: "a@x.ca", name: "Ann", role: "Viewer", workspace: "A" },
  ])).map((user) => user.email),
  ["a@x.ca", "o@x.ca", "m@x.ca"],
);

console.log("Local development sign-in guards passed.");
