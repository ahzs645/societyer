/** Public contracts for the payroll settings drawer. Provider credentials stay on the server. */
export type PayrollProviderInput = { key: string; label: string; type: "date" | "text"; required?: boolean };
export type PayrollProviderOperationInfo = { key: string; label: string; inputs: readonly PayrollProviderInput[] };
export type PayrollProviderEnvironment = "sandbox" | "production";
export type PayrollProviderInfo = {
  key: string;
  name: string;
  documentation: string;
  status: "unconfigured" | "configuration_error" | "configured";
  environment?: PayrollProviderEnvironment;
  operations: PayrollProviderOperationInfo[];
};
export type PayrollProviderPage = {
  rows: { label: string; detail: string }[];
  nextCursor?: string;
};
