import { isCalendarDate } from "../../../shared/businessRegisters";
import { providerDeploymentEnv } from "../../../shared/providerWorkspaceBindings";
import type { PayrollProviderEnvironment, PayrollProviderInfo, PayrollProviderPage } from "../../../shared/payrollProviderTypes";
import { fetchConvexOutbound } from "../../lib/outboundUrlPolicy";
import { deel } from "./deel";
import { isRecord, type PayrollProviderDefinition, type ProviderOperation, type ProviderValues } from "./definition";

export const payrollProviders: readonly PayrollProviderDefinition[] = [deel];
const bindingsVariable = "SOCIETYER_PAYROLL_PROVIDER_BINDINGS_JSON";
type Env = (name: string) => string | undefined;
type Binding = { environment: PayrollProviderEnvironment; account: ProviderValues; secrets: ProviderValues };
const configurationError = () => new Error("Ask the deployment administrator to check this workspace’s payroll provider configuration.");

function workspaceBinding(provider: PayrollProviderDefinition, societyId: string, env: Env): Binding | null {
  const serialized = env(bindingsVariable);
  if (!serialized?.trim()) return null;
  const bindings: unknown = JSON.parse(serialized);
  if (!isRecord(bindings)) throw configurationError();
  if (!Object.hasOwn(bindings, societyId)) return null;
  const workspace = bindings[societyId];
  if (!isRecord(workspace)) throw configurationError();
  if (!Object.hasOwn(workspace, provider.key)) return null;
  const binding = workspace[provider.key];
  if (!isRecord(binding) || (binding.environment !== "production" && binding.environment !== "sandbox") || !isRecord(binding.account) || !isRecord(binding.credentials)) throw configurationError();
  if (!Object.values(binding.account).every((value) => typeof value === "string")) throw configurationError();
  const account = binding.account as ProviderValues;
  if (!provider.validAccount(account)) throw configurationError();
  const secrets: ProviderValues = {};
  for (const key of provider.credentials) {
    const ref = binding.credentials[key];
    if (typeof ref !== "string" || !/^SOCIETYER_PAYROLL_SECRET_[A-Z0-9_]+$/.test(ref)) throw configurationError();
    const value = env(ref)?.trim();
    if (!value || /[\r\n]/.test(value)) throw configurationError();
    secrets[key] = value;
  }
  return { environment: binding.environment, account, secrets };
}

export function payrollProviderCatalog(societyId: string, env: Env = providerDeploymentEnv, providers = payrollProviders): PayrollProviderInfo[] {
  return providers.map((provider) => {
    const info = { key: provider.key, name: provider.name, documentation: provider.documentation, operations: provider.operations.map(({ key, label, inputs }) => ({ key, label, inputs })) };
    try {
      const binding = workspaceBinding(provider, societyId, env);
      return binding ? { ...info, status: "configured", environment: binding.environment } : { ...info, status: "unconfigured" };
    } catch {
      return { ...info, status: "configuration_error" };
    }
  });
}

function operationInputs(operation: ProviderOperation, raw: ProviderValues) {
  const values: ProviderValues = {};
  if (Object.keys(raw).some((key) => !operation.inputs.some((input) => input.key === key))) throw new Error("Unknown payroll provider input.");
  for (const input of operation.inputs) {
    const value = raw[input.key]?.trim() ?? "";
    if (input.required && !value) throw new Error(`Enter a value for ${input.label}.`);
    if (!value) continue;
    if (value.length > 500 || (input.type === "date" && !isCalendarDate(value))) throw new Error(`Check the value for ${input.label}.`);
    values[input.key] = value;
  }
  return values;
}

export async function readPayrollProvider(
  args: { societyId: string; provider: string; operation: string; inputs: ProviderValues; cursor?: string },
  env: Env = providerDeploymentEnv, transport = fetchConvexOutbound, providers = payrollProviders,
): Promise<PayrollProviderPage> {
  const provider = providers.find((entry) => entry.key === args.provider);
  const operation = provider?.operations.find((entry) => entry.key === args.operation);
  if (!provider || !operation) throw new Error("Choose a registered payroll provider and operation.");
  let binding: Binding | null;
  try { binding = workspaceBinding(provider, args.societyId, env); } catch { throw configurationError(); }
  if (!binding) throw new Error("This provider has no connection assigned to this workspace.");
  if (args.cursor !== undefined && (!args.cursor.trim() || args.cursor.length > 512)) throw new Error("Invalid payroll provider page. Run the lookup again.");
  const inputs = operationInputs(operation, args.inputs);
  const request = operation.request(binding.account, inputs, args.cursor);
  const origin = provider.origins[binding.environment];
  const url = new URL(request.path, origin);
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) throw configurationError();
  let authorization: ProviderValues;
  try {
    authorization = await provider.authHeaders(binding.secrets, { account: binding.account, environment: binding.environment });
  } catch {
    throw new Error("The provider could not authorize the workspace credential.");
  }
  const headers = { Accept: "application/json", ...authorization };
  const init: RequestInit = { method: request.method ?? "GET", headers };
  if (request.json !== undefined) {
    init.headers = { ...headers, "Content-Type": "application/json" };
    init.body = JSON.stringify(request.json);
  }
  let response: Awaited<ReturnType<typeof transport>>;
  try {
    response = await transport(url.href, init, { source: "operator", operation: "payroll-provider-read", maxRedirects: 0, timeoutMs: 10_000, maxResponseBytes: 128_000 });
  } catch {
    throw new Error("The payroll provider could not be reached. Try the lookup again.");
  }
  if (response.status === 401 || response.status === 403) throw new Error("The payroll provider denied access. Check the workspace credential and its read permissions.");
  if (response.status === 429) throw new Error("The payroll provider is limiting requests. Try again later.");
  if (!response.ok) throw new Error(`The payroll provider could not complete the lookup (HTTP ${response.status}).`);
  let payload: unknown;
  try { payload = JSON.parse(response.text); } catch { throw new Error("The payroll provider returned an unreadable response."); }
  try { return operation.mapResponse(payload, binding.account); }
  catch { throw new Error(`${provider.name} returned an unreadable response for this lookup.`); }
}
