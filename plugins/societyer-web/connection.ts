import { BOARD_DEFAULT_SCOPES } from "../../shared/mcp/board";

// The Sites gateway supplies a site-scoped user identity. Bind each encrypted
// session to that identity, this deployment, its client and its resource.
interface Statement {
  bind(...args: (number | string)[]): Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
}
export type Env = {
  DB: { prepare(sql: string): Statement };
  APP_ORIGIN: string;
  CLIENT_ID: string;
  CONNECTION_KEY: string;
};
type Session = { access: string; refresh: string; expires: number };
type Row = { sealed: string | null; lease: number };
const utf8 = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (str: string) => Uint8Array.from(atob(str), c => c.charCodeAt(0));
const safe = (bytes: Uint8Array) => b64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const digest = async (s: string) => safe(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(s))));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const options = { redirect: "error" as const, method: "POST" };

export async function connection(env: Env, user: string, resource: string) {
  const issuer = new URL(resource).origin;
  const client_id = env.CLIENT_ID;
  const redirect_uri = env.APP_ORIGIN + "/oauth/callback";
  if (!user || !client_id || !/^https:\/\/[a-z0-9.-]+$/.test(env.APP_ORIGIN) || decode(env.CONNECTION_KEY).length !== 32) {
    throw Error("Invalid site configuration");
  }
  const owner = await digest(JSON.stringify([user, resource, client_id, redirect_uri]));
  const query = (sql: string, ...params: (number | string)[]) => env.DB.prepare(sql).bind(...params);
  const key = await crypto.subtle.importKey("raw", decode(env.CONNECTION_KEY), "AES-GCM", false, ["encrypt", "decrypt"]);
  const params = (iv: Uint8Array) => ({ name: "AES-GCM", iv, additionalData: utf8.encode(owner) });
  async function seal(session: Session) {
    const iv = random(12);
    const data = await crypto.subtle.encrypt(params(iv), key, utf8.encode(JSON.stringify(session)));
    return b64(iv) + "." + b64(new Uint8Array(data));
  }
  async function open(value: string): Promise<Session> {
    const [iv, encrypted] = value.split(".");
    const bytes = await crypto.subtle.decrypt(params(decode(iv)), key, decode(encrypted));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  // Derive a non-public verifier. Only the random state travels via the browser.
  async function verifier(state: string) {
    const signingKey = await crypto.subtle.digest("SHA-256", utf8.encode("pkce:" + env.CONNECTION_KEY));
    const mac = await crypto.subtle.importKey("raw", signingKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return safe(new Uint8Array(await crypto.subtle.sign("HMAC", mac, utf8.encode("pkce:" + owner + ":" + state))));
  }
  async function exchange(values: Record<string, string>): Promise<Session | null> {
    const response = await fetch(issuer + "/oauth/token", {
      ...options, body: new URLSearchParams({ ...values, client_id, resource }), signal: AbortSignal.timeout(10000),
    });
    if (response.status === 400 || response.status === 401) return null;
    if (!response.ok) throw Error("Authorization server unavailable");
    const token = await response.json();
    if (!token.access_token || !token.refresh_token || !Number.isFinite(token.expires_in)) throw Error("Invalid token response");
    return { access: token.access_token, refresh: token.refresh_token, expires: Date.now() + token.expires_in * 1000 };
  }
  async function revoke(session: Session) {
    const response = await fetch(issuer + "/oauth/revoke", {
      ...options, body: new URLSearchParams({ client_id, token: session.refresh }), signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("Revocation unavailable");
  }
  const row = () => query("SELECT sealed, lease FROM connections WHERE owner = ?", owner).first<Row>();
  return {
    async linked() { return !!(await row())?.sealed; },
    async start() {
      const state = safe(random(32));
      const result = await query(
        `INSERT INTO connections(owner, state, started) VALUES (?, ?, ?)
         ON CONFLICT(owner) DO UPDATE SET state = excluded.state, started = excluded.started
         WHERE connections.sealed IS NULL`, owner, state, Date.now(),
      ).run();
      if (!result.meta.changes) return env.APP_ORIGIN + "/";
      const values = new URLSearchParams({
        client_id, redirect_uri, state, resource, response_type: "code",
        code_challenge_method: "S256", code_challenge: await digest(await verifier(state)),
        scope: BOARD_DEFAULT_SCOPES.join(" "),
      });
      return issuer + "/oauth/authorize?" + values;
    },
    async finish(search: URLSearchParams) {
      const state = search.get("state");
      const code = search.get("code");
      if (search.get("iss") !== issuer || !state || !code || search.has("error")) return false;
      // Claim this state once before redeeming the code. A later disconnect
      // or new sign-in must win even when the network response arrives late.
      const claim = safe(random(32));
      const pending = await query(
        "UPDATE connections SET state = ? WHERE owner = ? AND state = ? AND started > ? AND sealed IS NULL",
        claim, owner, state, Date.now() - 600000,
      ).run();
      if (!pending.meta.changes) return false;
      const session = await exchange({ grant_type: "authorization_code", redirect_uri, code, code_verifier: await verifier(state) });
      if (!session) return false;
      const saved = await query(
        "UPDATE connections SET sealed = ?, state = NULL, started = NULL WHERE owner = ? AND state = ?",
        await seal(session), owner, claim,
      ).run();
      if (!saved.meta.changes) await revoke(session);
      return !!saved.meta.changes;
    },
    async access() {
      const current = await row();
      if (!current?.sealed) return null;
      const session = await open(current.sealed);
      if (session.expires > Date.now() + 30000) return session.access;
      // A refresh token can be used once. Never race another call to rotate it.
      const lease = Date.now() + 20000;
      const lock = await query(
        "UPDATE connections SET lease = ? WHERE owner = ? AND sealed = ? AND lease < ?",
        lease, owner, current.sealed, Date.now(),
      ).run();
      if (!lock.meta.changes) throw Error("Refresh in progress");
      const next = await exchange({ grant_type: "refresh_token", refresh_token: session.refresh });
      if (!next) {
        await query("DELETE FROM connections WHERE owner = ? AND lease = ?", owner, lease).run();
        return null;
      }
      const saved = await query(
        "UPDATE connections SET sealed = ?, lease = 0 WHERE owner = ? AND sealed = ? AND lease = ?",
        await seal(next), owner, current.sealed, lease,
      ).run();
      if (saved.meta.changes) return next.access;
      await revoke(next);
      return null;
    },
    async disconnect() {
      const previous = await query("DELETE FROM connections WHERE owner = ? RETURNING sealed", owner).first<Row>();
      if (previous?.sealed) await revoke(await open(previous.sealed));
    },
  };
}
