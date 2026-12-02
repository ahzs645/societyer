/**
 * Every payables adapter Societyer knows. Adding a service means writing one
 * adapter file (see contract.ts) and listing it here; the import screen,
 * storage and matching pick it up without other changes.
 */
import type { PayableSourceAdapter } from "./contract";
import { genericFileAdapter } from "./adapters/genericFile";
import { oteManagerAdapter } from "./adapters/oteManager";

export const PAYABLE_SOURCE_ADAPTERS: readonly PayableSourceAdapter[] = [oteManagerAdapter, genericFileAdapter];

export function payableSourceAdapter(id: string): PayableSourceAdapter | null {
  return PAYABLE_SOURCE_ADAPTERS.find((adapter) => adapter.id === id) ?? null;
}

export function isPayableAdapterId(id: string): boolean {
  return payableSourceAdapter(id) !== null;
}
