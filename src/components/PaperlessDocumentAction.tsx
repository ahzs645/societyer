import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { Id } from "../../convex/_generated/dataModel";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { usePaperless } from "../hooks/usePaperless";
import { useToast } from "./Toast";
import { Badge } from "./ui";
import { ExternalLink, RefreshCw, UploadCloud, WifiOff } from "lucide-react";
import { useState } from "react";
import { isLocalDataRuntime, isStaticDemoRuntime } from "../lib/staticRuntime";
import { openableExternalUrl } from "../lib/externalUrl";
import { PAPERLESS_UNREACHABLE_TITLE, SourceUnavailableError, usePaperlessReachability } from "../lib/sourceReachability";
import { SourceLink } from "./SourceLink";

/**
 * A document's Paperless controls: its link at Paperless, sync status and
 * Sync. Nothing shows until the workspace connects Paperless. In browser mode
 * the upload runs from this browser, with this device's Paperless token.
 */
export function PaperlessDocumentAction({
  documentId,
  societyId,
  disabled,
  syncLabel = "Sync",
}: {
  documentId: Id<"documents">;
  societyId?: Id<"societies">;
  disabled?: boolean;
  syncLabel?: string;
}) {
  const society = useSociety();
  const resolvedSocietyId = societyId ?? society?._id;
  const permissions = usePermissions();
  const paperless = usePaperless(resolvedSocietyId, { enabled: permissions.can("documents:read") });
  const sync = useQuery(api.paperless.syncForDocument, paperless.active ? { documentId } : "skip") as
    | { _id: string; status?: string; lastError?: string; paperlessDocumentUrl?: string; paperlessTaskId?: string }
    | null
    | undefined;
  const toast = useToast();
  const localOnly = isLocalDataRuntime() && !isStaticDemoRuntime();
  const canEdit = permissions.loaded && permissions.can("documents:write") && !localOnly;
  const [busy, setBusy] = useState(false);
  // Browser mode works only where this device can reach Paperless (the office network).
  const reachability = usePaperlessReachability(paperless.browserMode ? paperless.baseUrl : undefined, paperless.baseUrl);

  if (!paperless.active) return null;
  const needsDeviceToken = paperless.browserMode && !paperless.hasDeviceToken;
  const offNetwork = paperless.browserMode && reachability.state === "unreachable";
  const pending = sync?.paperlessTaskId && (sync.status === "queued" || sync.status === "processing") ? sync : null;

  const run = async () => {
    if (!resolvedSocietyId || !canEdit || busy || needsDeviceToken) return;
    setBusy(true);
    try {
      if (pending) {
        await paperless.refreshSync(pending);
        return;
      }
      const result = await paperless.syncDocument({ documentId });
      toast.success(result.status === "complete" ? "Synced to Paperless-ngx" : "Sent to Paperless-ngx for consumption");
    } catch (error) {
      if (error instanceof SourceUnavailableError) toast.error(PAPERLESS_UNREACHABLE_TITLE, error.message);
      else toast.error(error instanceof Error && error.message ? error.message : pending ? "Couldn't check the Paperless status" : "Paperless-ngx sync failed");
    } finally {
      setBusy(false);
    }
  };

  const paperlessUrl = openableExternalUrl(sync?.paperlessDocumentUrl);
  const title = localOnly
    ? "Paperless synchronization requires a connected workspace"
    : needsDeviceToken
      ? "Add your Paperless token on this device first (Paperless-ngx page)"
      : paperless.browserMode
        ? "Send the current document file to Paperless-ngx from this browser"
        : "Send the current document file to Paperless-ngx with Societyer tags";

  return (
    <>
      {paperlessUrl && (
        <SourceLink
          className="btn-action"
          href={paperlessUrl}
          title="Open in Paperless-ngx"
          offlineLabel="Paperless not reachable"
        >
          <ExternalLink size={12} /> Paperless
        </SourceLink>
      )}
      {sync && !paperlessUrl && (
        <span title={sync.lastError ?? `Paperless status: ${sync.status}`}>
          <Badge tone={sync.status === "failed" ? "danger" : "info"}>
            {sync.status ? sync.status.charAt(0).toUpperCase() + sync.status.slice(1) : sync.status}
          </Badge>
        </span>
      )}
      {offNetwork ? (
        <button className="btn-action" disabled title={`${PAPERLESS_UNREACHABLE_TITLE}. It may be down, or only available on its local network.`}>
          <WifiOff size={12} aria-hidden /> Paperless not reachable
        </button>
      ) : (
        <button
          className="btn-action"
          disabled={busy || disabled || !resolvedSocietyId || !canEdit || needsDeviceToken}
          onClick={run}
          title={pending ? "Check whether Paperless has finished processing this file" : title}
        >
          {busy || pending ? <RefreshCw size={12} /> : <UploadCloud size={12} />}
          {pending ? (busy ? "Checking…" : "Check Paperless status") : (busy ? "Syncing" : syncLabel)}
        </button>
      )}
    </>
  );
}
