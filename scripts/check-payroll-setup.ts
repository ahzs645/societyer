import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import { betterAuthIssuer } from "../convex/lib/authIdentity";
import { payrollLiveUseStatus } from "../shared/payrollLiveUse";
import { payrollProviderCatalog, readPayrollProvider } from "../convex/providers/payroll/service";
import type { PayrollProviderDefinition } from "../convex/providers/payroll/definition";

const backend = convexTest(schema, {
  "./_generated/api.js": () => import("../convex/_generated/api"),
  "./_generated/server.js": () => import("../convex/_generated/server"),
  "./authorization.js": () => import("../convex/authorization"),
  "./payroll.js": () => import("../convex/payroll"),
  "./costPlanning.js": () => import("../convex/costPlanning"),
});
const issuer = betterAuthIssuer();
const { societyId, foreignId } = await backend.run(async (ctx) => {
  const society = { isCharity: false, isMemberFunded: false, updatedAt: 0 };
  const societyId = await ctx.db.insert("societies", { ...society, name: "Payroll setup fixture" });
  const foreignId = await ctx.db.insert("societies", { ...society, name: "Second payroll fixture" });
  for (const [id, role, subject] of [[societyId, "Owner", "owner"], [societyId, "Viewer", "viewer"], [foreignId, "Owner", "other"]] as const) {
    await ctx.db.insert("users", { societyId: id, role, displayName: role, email: `${subject}@example.test`, authSubject: subject, authIssuer: issuer, status: "Active", createdAtISO: "2025-01-01T00:00:00.000Z" });
  }
  return { societyId, foreignId };
});
const owner = backend.withIdentity({ issuer, subject: "owner" });
const viewer = backend.withIdentity({ issuer, subject: "viewer" });
const other = backend.withIdentity({ issuer, subject: "other" });
const settings = { societyId, remitterType: "regular" };
const save = (liveUseSetup: Record<string, string>) => owner.mutation(api.payroll.saveSettings, { ...settings, liveUseSetup });
const stored = async () => (await owner.query(api.payroll.workspace, { societyId })).settings.liveUseSetup;
assert.equal(await stored(), undefined);
await save({ deposits: "  Treasury procedure 1  ", pdocDate: "2025-05-12", pdocOutcome: "differences" });
await save({ pdocReference: "Synthetic comparison A" });
await owner.mutation(api.payroll.saveSettings, settings);
assert.equal((await stored()).deposits, "Treasury procedure 1");
assert.deepEqual(payrollLiveUseStatus(await stored()), { externalRecorded: 1, externalTotal: 4, differencesOpen: true, comparisonRecorded: false, signoffRecorded: false });
await save({ pdocOutcome: "reconciled", reviewer: "Synthetic reviewer", signoffDate: "2025-05-13" });
assert.equal(payrollLiveUseStatus(await stored()).signoffRecorded, false);
await save({ signoffReference: "Synthetic sign-off B" });
const planning = await owner.query(api.costPlanning.workspace, { societyId });
assert.equal(planning.payrollReadiness.liveUseStatus.signoffRecorded, true);
assert.equal(planning.payrollReadiness.liveUseStatus.comparisonRecorded, true);
assert.ok(!JSON.stringify(planning).includes("Synthetic sign-off") && !JSON.stringify(planning).includes("Synthetic reviewer"));
await save({ signoffReference: "", pdocReference: "  " });
assert.equal((await stored()).pdocReference, undefined);
assert.equal(payrollLiveUseStatus(await stored()).signoffRecorded, false);
await assert.rejects(() => save({ signoffDate: "2099-02-01" }), /review date/);
await assert.rejects(() => save({ pdocDate: "2025-02-29" }), /review date/);
await assert.rejects(() => save({ pdocOutcome: "verified" }), /comparison result/);
await assert.rejects(() => save({ reviewer: "x".repeat(501) }), /500/);
await assert.rejects(() => viewer.mutation(api.payroll.saveSettings, { ...settings, liveUseSetup: { deposits: "changed" } }), /financials:write/);

const bindingsVar = "SOCIETYER_PAYROLL_PROVIDER_BINDINGS_JSON";
const tokenRef = "SOCIETYER_PAYROLL_SECRET_SYNTHETIC";
const credential = "synthetic-test-token";
const legalEntity = "17aca861-22dc-4af2-a0dd-000000000001";
const binding = { environment: "sandbox", account: { legalEntity }, credentials: { token: tokenRef } };
const operation = { societyId, provider: "deel", operation: "cycles", inputs: { start: "2025-05-01", end: "2025-05-30" } };
const originalFetch = globalThis.fetch;
const savedBindings = process.env[bindingsVar], savedSecret = process.env[tokenRef];
const restore = (key: string, value?: string) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
let expectedHost = "api-staging.letsdeel.com";
let calls = 0;
let status = 200;
const cycle = { type: "REGULAR", date_start: "2025-05-01T00:00:00.000Z", date_end: "2025-05-15T00:00:00.000Z", legal_entity_id: legalEntity };
let upstream: unknown = { data: [cycle], has_more: true, next_cursor: "next-page", items_per_page: 10 };
let nextQuery: URLSearchParams;
try {
  delete process.env[bindingsVar];
  globalThis.fetch = async (input, init) => {
    calls++;
    const url = new URL(String(input)); nextQuery = url.searchParams;
    assert.equal(url.origin, `https://${expectedHost}`);
    assert.equal(url.pathname, `/rest/legal-entities/${legalEntity}/payroll-events`);
    assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${credential}`);
    assert.equal(init?.method, "GET"); assert.equal(init?.redirect, "manual");
    return new Response(JSON.stringify(upstream), { status, headers: { "Content-Type": "application/json" } });
  };
  const manualWorkspace = () => other.query(api.payroll.workspace, { societyId: foreignId });
  const manualSettings = () => backend.run((ctx) => ctx.db.query("payrollSettings").withIndex("by_society", (q) => q.eq("societyId", foreignId)).first());
  const run = { societyId: foreignId, periodStart: "2025-05-01", periodEnd: "2025-05-15", payDate: "2025-05-15", grossCents: 10000, incomeTaxCents: 1200, netCents: 8800 };
  assert.equal(await manualSettings(), null);
  const runId = await other.mutation(api.payroll.savePayRun, run);
  await other.mutation(api.payroll.savePayRun, { ...run, id: runId, notes: "Checked against the register" });
  const manual = await manualWorkspace();
  assert.equal(manual.runs[0].source, "manual");
  assert.equal(manual.runs[0].notes, "Checked against the register");
  assert.equal(manual.runs[0].providerName, undefined);
  assert.equal(manual.remittances.length, 1);
  const payment = { id: manual.remittances[0]._id, paidCents: 1200, paidOn: "2025-06-02" };
  const account = "123456789RP0001", confirmationNumber = "TEST-MANUAL-12";
  await assert.rejects(() => other.mutation(api.payroll.recordRemittance, { ...payment, confirmationNumber }), /exact CRA payroll program account/);
  await assert.rejects(() => other.mutation(api.payroll.recordRemittance, { ...payment, payrollAccountNumber: "invalid", confirmationNumber }), /exact CRA payroll program account/);
  await assert.rejects(() => other.mutation(api.payroll.recordRemittance, { ...payment, payrollAccountNumber: account }), /actual payment confirmation/);
  await other.mutation(api.payroll.recordRemittance, { ...payment, payrollAccountNumber: "123456789 rp0001", confirmationNumber });
  await assert.rejects(() => other.mutation(api.payroll.recordRemittance, { ...payment, payrollAccountNumber: "987654321RP0001", confirmationNumber }), /differs from the CRA payroll account on record/);
  const paid = (await manualWorkspace()).remittances[0];
  assert.equal(paid.status, "paid");
  assert.equal(paid.payrollAccountNumber, account);
  assert.equal(paid.confirmationNumber, confirmationNumber);
  await other.mutation(api.payroll.saveSlip, { societyId: foreignId, year: 2025, slipType: "T4", recipientName: "Example recipient", employmentIncomeCents: 10000, cppCents: 0, eiCents: 0, incomeTaxCents: 1200, status: "draft" });
  await other.mutation(api.payroll.saveRoe, { societyId: foreignId, employeeName: "Example recipient", lastDayPaid: "2025-05-15" });
  const filings = await manualWorkspace();
  assert.equal(filings.slips[0].status, "draft");
  assert.equal(filings.roes[0].status, "to_issue");
  assert.equal(await manualSettings(), null);
  await other.mutation(api.payroll.saveSettings, { societyId: foreignId, remitterType: "regular", liveUseSetup: { pdocOutcome: "differences" } });
  await other.mutation(api.payroll.savePayRun, { ...run, periodStart: "2025-06-01", periodEnd: "2025-06-15", payDate: "2025-06-15" });
  const followup = await manualWorkspace();
  assert.equal(followup.runs.length, 2);
  const june = followup.remittances.find((row: { periodStart: string }) => row.periodStart === "2025-06-01");
  await other.mutation(api.payroll.saveSettings, { societyId: foreignId, remitterType: "regular", payrollAccountNumber: "987654321RP0001" });
  await assert.rejects(() => other.mutation(api.payroll.recordRemittance, { ...payment, id: june._id, payrollAccountNumber: account, confirmationNumber }), /differs from the CRA payroll account on record/);
  assert.equal(calls, 0);
  assert.equal((await owner.query(api.payroll.providerCatalog, { societyId }))[0].status, "unconfigured");
  await assert.rejects(() => owner.action(api.payroll.readProvider, operation), /no connection assigned/);
  process.env[bindingsVar] = JSON.stringify({ [societyId]: { deel: binding } });
  delete process.env[tokenRef];
  assert.equal((await owner.query(api.payroll.providerCatalog, { societyId }))[0].status, "configuration_error");
  process.env[tokenRef] = credential;
  const catalog = await viewer.query(api.payroll.providerCatalog, { societyId });
  assert.equal(catalog[0].environment, "sandbox"); assert.equal(catalog[0].status, "configured");
  assert.ok([credential, tokenRef, legalEntity].every((value) => !JSON.stringify(catalog).includes(value)));
  await assert.rejects(() => viewer.action(api.payroll.readProvider, operation), /financials:write/);
  await assert.rejects(() => other.action(api.payroll.readProvider, operation));
  await assert.rejects(() => backend.action(api.payroll.readProvider, operation));
  assert.equal((await other.query(api.payroll.providerCatalog, { societyId: foreignId }))[0].status, "unconfigured");
  await assert.rejects(() => other.action(api.payroll.readProvider, { ...operation, societyId: foreignId }), /no connection/);
  await assert.rejects(() => owner.action(api.payroll.readProvider, { ...operation, operation: "release" }), /registered/);
  await assert.rejects(() => owner.action(api.payroll.readProvider, { ...operation, inputs: { url: "https://outside.example" } }), /Unknown/);
  await assert.rejects(() => owner.action(api.payroll.readProvider, { ...operation, inputs: { start: "2025-02-30" } }), /value for/);
  await assert.rejects(() => owner.action(api.payroll.readProvider, { ...operation, inputs: { start: "2025-05-31", end: "2025-05-01" } }), /through date/);
  assert.equal(calls, 0);
  const result = await owner.action(api.payroll.readProvider, operation);
  assert.deepEqual(result, { rows: [{ label: "2025-05-01 – 2025-05-15", detail: "Regular" }], nextCursor: "next-page" });
  assert.equal(nextQuery!.get("date_start"), operation.inputs.start); assert.equal(nextQuery!.get("date_end"), operation.inputs.end); assert.equal(nextQuery!.get("limit"), "10");
  upstream = { data: [], has_more: false, items_per_page: 10 };
  assert.deepEqual(await owner.action(api.payroll.readProvider, { ...operation, cursor: result.nextCursor }), { rows: [] });
  assert.equal(nextQuery!.get("cursor"), "next-page");
  expectedHost = "api.letsdeel.com";
  process.env[bindingsVar] = JSON.stringify({ [societyId]: { deel: { ...binding, environment: "production" } } });
  await owner.action(api.payroll.readProvider, operation);
  upstream = { data: [{ ...cycle, legal_entity_id: "different" }], has_more: false };
  await assert.rejects(() => owner.action(api.payroll.readProvider, operation), /unreadable/);
  upstream = { detail: "sensitive upstream diagnostic" };
  for (const [code, message] of [[401, /denied access/], [403, /denied access/], [429, /limiting requests/], [503, /HTTP 503/]] as const) {
    status = code;
    await assert.rejects(() => owner.action(api.payroll.readProvider, operation), (error: Error) => message.test(error.message) && !error.message.includes("sensitive upstream"));
  }
  assert.equal((await owner.query(api.payroll.workspace, { societyId })).runs.length, 0);

  // A second definition exercises a different credential, request and mapping through the same service.
  const custom: PayrollProviderDefinition = {
    key: "fixture", name: "Fixture", documentation: "https://example.test/docs", origins: { sandbox: "https://example.test", production: "https://example.test" },
    credentials: ["apiKey"], validAccount: (a) => a.organization === "test",
    async authHeaders({ apiKey }, binding) {
      assert.equal(binding.environment, "sandbox"); assert.equal(binding.account.organization, "test");
      return { "X-Fixture": apiKey };
    },
    operations: [{ key: "lookup", label: "Look up", inputs: [{ key: "code", label: "Code", type: "text", required: true }],
      request: (account, fields) => ({ path: "/lookup", method: "POST", json: { account: account.organization, code: fields.code } }),
      mapResponse: () => ({ rows: [{ label: "Mapped", detail: "OK" }] }) }],
  };
  const vars: Record<string, string> = { [bindingsVar]: JSON.stringify({ [societyId]: { fixture: { environment: "sandbox", account: { organization: "test" }, credentials: { apiKey: tokenRef } } } }), [tokenRef]: credential };
  const env = (key: string) => vars[key];
  assert.equal(payrollProviderCatalog(societyId, env, [custom])[0].operations[0].key, "lookup");
  const extra = await readPayrollProvider({ ...operation, provider: "fixture", operation: "lookup", inputs: { code: "X" } }, env, async (url, init, options) => {
    assert.equal(url, "https://example.test/lookup"); assert.equal(init.method, "POST"); assert.equal(new Headers(init.headers).get("X-Fixture"), credential);
    assert.deepEqual(JSON.parse(String(init.body)), { account: "test", code: "X" }); assert.equal(options.maxRedirects, 0);
    return { ok: true, status: 200, text: "{}", url, bytes: new Uint8Array(), arrayBuffer: new ArrayBuffer(0), headers: new Headers() };
  }, [custom]);
  assert.equal(extra.rows[0].label, "Mapped");
} finally {
  globalThis.fetch = originalFetch; restore(bindingsVar, savedBindings); restore(tokenRef, savedSecret);
}
console.log("Manual payroll records without setup, remittance receipts, optional reviews, planning projection, workspace permissions, Deel contract and provider extension checks passed.");
