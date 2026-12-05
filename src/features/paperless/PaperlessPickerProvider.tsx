import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { useLocation } from "react-router-dom";
import { useCurrentUserId, hasRole } from "../../hooks/useCurrentUser";
import { useSociety } from "../../hooks/useSociety";
import { useModuleEnabled } from "../../hooks/useModules";
import { useOptionalQuery } from "../../hooks/useOptionalQuery";
import { usePermissions } from "../../hooks/usePermissions";
import type { PaperlessConnectionRow } from "../../hooks/usePaperless";
import { api } from "../../lib/convexApi";
import { useBrowserPaperlessToken } from "../../lib/paperlessBrowser";
import { isLocalDataRuntime } from "../../lib/staticRuntime";
import { isPaperlessConnectionActive, paperlessConnectionMode } from "../../../shared/paperless/connection";
import { pickerClient } from "./pickerClient";
import { PaperlessOriginalUploadContext, PaperlessPickerContext, type PickerTarget } from "./PaperlessPickerContext";

const Picker = lazy(() => import("./PaperlessPicker"));

export function PaperlessPickerProvider({ children }: { children: ReactNode }) {
  const createDocument = useMutation(api.documents.create);
  const societyId = useSociety()?._id;
  const userId = useCurrentUserId();
  const permissions = usePermissions();
  const enabled = useModuleEnabled("paperless");
  const connection = useOptionalQuery(api.paperless.listConnection, enabled && societyId && permissions.can("documents:read") ? { societyId } : "skip") as PaperlessConnectionRow | null | undefined;
  const mode = paperlessConnectionMode(connection);
  const baseUrl = connection?.baseUrl;
  const { token } = useBrowserPaperlessToken(societyId, mode === "browser" ? baseUrl : undefined);
  const allowed = !!userId && !!societyId && isPaperlessConnectionActive(connection) && !connection?.demo &&
    (mode === "browser" ? !!baseUrl : !isLocalDataRuntime() && permissions.can("settings:write") && hasRole(permissions.role, "Director"));
  const revision = connection?.connectedAtISO;
  const client = useMemo(() => {
    if (!allowed || !societyId || !userId || !revision) return null;
    return pickerClient({ societyId, actingUserId: userId, connectionDate: revision }, mode === "browser" && baseUrl ? { societyId, baseUrl, token } : null, createDocument);
  }, [allowed, societyId, userId, revision, mode, baseUrl, token, createDocument]);
  const location = useLocation();
  const [request, setRequest] = useState<{ target: PickerTarget; client: typeof client; locationKey: string } | null>(null);
  useEffect(() => { setRequest(null); }, [client, location.key]);
  const configured = enabled && societyId && permissions.can("documents:read") && connection === undefined
    ? undefined : enabled && isPaperlessConnectionActive(connection) && !connection?.demo;
  const originals = client && permissions.can("documents:write") && (mode !== "browser" || token) ? client : null;
  return <PaperlessOriginalUploadContext.Provider value={{ configured, societyId, client: originals }}>
    <PaperlessPickerContext.Provider value={client ? target => setRequest({ target, client, locationKey: location.key }) : null}>
      {children}
      {client && request?.client === client && location.key === request.locationKey && <Suspense fallback={null}>
        <Picker client={client} target={request.target} onClose={() => setRequest(null)} />
      </Suspense>}
    </PaperlessPickerContext.Provider>
  </PaperlessOriginalUploadContext.Provider>;
}
