import { useEffect } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../../../hooks/useSociety";
import { useFinancePermissions } from "../../../hooks/useFinancePermissions";

/** Workspaces asked once in this session (the server keeps its own "once" per workspace). */
const asked = new Set<string>();

/**
 * Renders nothing. The first time someone who may write to the books opens a
 * finance page, asks the server to build the stored totals in the background
 * if the workspace has never had them, or had them before cash movements were
 * kept (shared/functions/ledgerRollup.ts ensureBuiltPortable). Reports keep
 * adding up the journal until the build is checked, so nothing on screen
 * changes meanwhile; Books settings shows the progress.
 */
export function StoredTotalsStarter() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const ensure = useMutation(api.financeSnapshots.ensureRollupBuilt);
  const societyId = society?._id ? String(society._id) : null;
  useEffect(() => {
    if (!societyId || !canWrite || asked.has(societyId)) return;
    asked.add(societyId);
    // Background work: a refusal (another job running, no access) changes nothing on screen.
    void ensure({ societyId }).catch(() => undefined);
  }, [canWrite, ensure, societyId]);
  return null;
}
