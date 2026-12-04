import { useMemo } from "react";
import { pickableAccounts, type ArchivableAccount } from "../../../shared/accountPicker";

/**
 * A picker's accounts: archived chart accounts are left out unless the
 * record already uses one (shared/accountPicker.ts). `chosen` is the id or
 * ids the record holds now.
 */
export function usePickableAccounts<T extends ArchivableAccount>(
  accounts: readonly T[] | null | undefined,
  chosen?: string | null | readonly (string | null | undefined)[],
): T[] {
  const key = chosen == null ? "" : typeof chosen === "string" ? chosen : chosen.join("|");
  // `key` stands for `chosen`, so a new array with the same ids does not recompute.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => pickableAccounts(accounts ?? [], chosen ?? undefined), [accounts, key]);
}
