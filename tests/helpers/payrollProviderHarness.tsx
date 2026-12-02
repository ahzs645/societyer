import { createRoot } from "react-dom/client";
import { ConvexError } from "convex/values";
import type { PayrollProviderInfo } from "../../shared/payrollProviderTypes";
import { PayrollProviderOptions } from "../../src/features/businessRegisters/PayrollProviderPanel";

/** Exercise the hosted provider controls in the real settings drawer with a synthetic transport. */
export function mountProviderFixture(section: HTMLElement, providers: PayrollProviderInfo[], canWrite: boolean) {
  const host = document.createElement("div");
  section.appendChild(host);
  createRoot(host).render(<PayrollProviderOptions providers={providers} canWrite={canWrite} read={async (args) => {
    const response = await fetch("/__payroll-provider-fixture", { method: "POST", body: JSON.stringify(args) });
    if (!response.ok) throw new ConvexError("The synthetic provider denied access.");
    return response.json();
  }} />);
}
