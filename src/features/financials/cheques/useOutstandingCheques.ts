import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";

export type OutstandingChequeLink = { journalLineId: string; chequeId: string; number: string; payeeName: string };

/**
 * Outstanding cheques on one bank account by their journal line, so a
 * statement's outstanding payments can name and link each cheque
 * (cheques:outstandingForAccount). Empty while loading or for readers
 * without finance access.
 */
export function useOutstandingCheques(societyId: string, bankAccountId: string): Map<string, OutstandingChequeLink> {
  const rows = useQuery(api.cheques.outstandingForAccount, societyId && bankAccountId ? { societyId, bankAccountId } : "skip") as OutstandingChequeLink[] | undefined;
  return useMemo(() => new Map((rows ?? []).map((row) => [row.journalLineId, row])), [rows]);
}
