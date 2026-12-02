import type { PayrollProviderEnvironment, PayrollProviderOperationInfo, PayrollProviderPage } from "../../../shared/payrollProviderTypes";

export type ProviderValues = Record<string, string>;
export type ProviderOperation = PayrollProviderOperationInfo & {
  request(account: ProviderValues, inputs: ProviderValues, cursor?: string): { path: string; method?: "GET" | "POST"; json?: unknown };
  mapResponse(payload: unknown, account: ProviderValues): PayrollProviderPage;
};
export type PayrollProviderDefinition = {
  key: string;
  name: string;
  documentation: string;
  origins: Record<PayrollProviderEnvironment, string>;
  credentials: readonly string[];
  validAccount(account: ProviderValues): boolean;
  authHeaders(secrets: ProviderValues, binding: { environment: PayrollProviderEnvironment; account: ProviderValues }): ProviderValues | Promise<ProviderValues>;
  operations: readonly ProviderOperation[];
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
