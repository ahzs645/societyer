export type RuntimeMode =
  | "convex-cloud"
  | "convex-self-hosted"
  | "local-indexeddb"
  | "electron-local";

export type DocumentStorageProvider =
  | "convex"
  | "rustfs"
  | "r2"
  | "sharepoint"
  | "local-filesystem"
  | "demo"
  | "none";

export type RuntimeCapabilities = {
  localData: boolean;
  nativeFiles: boolean;
  liveCollaboration: boolean;
  serverActions: boolean;
};

export type RuntimeDescriptor = {
  mode: RuntimeMode;
  documentStorage: DocumentStorageProvider;
  capabilities: RuntimeCapabilities;
};

export function getRuntimeMode(): RuntimeMode {
  const configured = import.meta.env.VITE_RUNTIME_MODE as RuntimeMode | undefined;
  if (configured && isRuntimeMode(configured)) return configured;

  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  if (!convexUrl) return "convex-self-hosted";
  if (isLocalConvexUrl(convexUrl)) return "convex-self-hosted";
  return "convex-cloud";
}

export function getDocumentStorageProvider(): DocumentStorageProvider {
  // External document versions remain available when Convex-native blobs are disabled.
  if (import.meta.env.VITE_DOCUMENT_STORAGE_PROVIDER === "sharepoint") return "sharepoint";
  // A deployment can hard-disable all native file storage. When it does, no
  // provider is "native": uploads are blocked and only external document
  // connectors (e.g. Paperless) remain as read-only sources.
  if (isNativeFileStorageDisabledByFlag()) return "none";

  const configured = import.meta.env.VITE_DOCUMENT_STORAGE_PROVIDER as DocumentStorageProvider | undefined;
  if (configured && isDocumentStorageProvider(configured)) return configured;

  const runtimeMode = getRuntimeMode();
  if (runtimeMode === "electron-local") return "local-filesystem";
  if (runtimeMode === "local-indexeddb") return "demo";
  return "rustfs";
}

function isNativeFileStorageDisabledByFlag(): boolean {
  const flag = String(import.meta.env.VITE_DISABLE_NATIVE_FILE_STORAGE ?? "").trim().toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes" || flag === "on";
}

/**
 * Whether this deployment stores files in its own (native) document storage.
 * When false, the UI must hide every upload affordance and rely on external
 * document connectors. The server enforces the same rule independently, so a
 * stale client cannot smuggle a file in even if this returns the wrong value.
 */
export function isNativeFileStorageEnabled(): boolean {
  return !isNativeFileStorageDisabledByFlag() && getDocumentStorageProvider() !== "none" && getDocumentStorageProvider() !== "sharepoint";
}

export function isDocumentVersionStorageEnabled(): boolean {
  return getDocumentStorageProvider() === "sharepoint" || isNativeFileStorageEnabled();
}

/** The server's effective storage policy for one workspace (workspaceStoragePolicies:forWorkspace). */
export type WorkspaceStoragePolicy = { nativeUploads: boolean; documentVersionProvider: "native" | "sharepoint"; documentOriginalProvider?: "paperless" };
export type WorkspaceStorageAffordances = { nativeUploads: boolean; documentVersions: boolean };

/**
 * Upload affordances for the selected workspace. The build flags stay a
 * ceiling; the workspace policy can only narrow them. `null` means no
 * workspace policy applies (local, demo and auth-less runtimes keep the build
 * flags); `undefined` means it is still loading, so uploads stay hidden.
 */
export function workspaceStorageAffordances(policy: WorkspaceStoragePolicy | null | undefined): WorkspaceStorageAffordances {
  const nativeUploads = isNativeFileStorageEnabled();
  if (policy === null) return { nativeUploads, documentVersions: isDocumentVersionStorageEnabled() };
  if (!policy) return { nativeUploads: false, documentVersions: false };
  const workspaceNative = nativeUploads && policy.nativeUploads;
  return {
    nativeUploads: workspaceNative,
    documentVersions: policy.documentVersionProvider === "sharepoint" ? isDocumentVersionStorageEnabled() : workspaceNative,
  };
}

export function getRuntimeDescriptor(): RuntimeDescriptor {
  const mode = getRuntimeMode();
  return {
    mode,
    documentStorage: getDocumentStorageProvider(),
    capabilities: runtimeCapabilities(mode),
  };
}

export function runtimeCapabilities(mode: RuntimeMode): RuntimeCapabilities {
  switch (mode) {
    case "electron-local":
      return {
        localData: true,
        nativeFiles: true,
        liveCollaboration: false,
        serverActions: false,
      };
    case "local-indexeddb":
      return {
        localData: true,
        nativeFiles: false,
        liveCollaboration: false,
        serverActions: false,
      };
    case "convex-cloud":
      return {
        localData: false,
        nativeFiles: false,
        liveCollaboration: true,
        serverActions: true,
      };
    case "convex-self-hosted":
      return {
        localData: false,
        nativeFiles: false,
        liveCollaboration: true,
        serverActions: true,
      };
  }
}

export function isLocalRuntimeMode(mode = getRuntimeMode()) {
  return mode === "local-indexeddb" || mode === "electron-local";
}

function isRuntimeMode(value: string): value is RuntimeMode {
  return (
    value === "convex-cloud" ||
    value === "convex-self-hosted" ||
    value === "local-indexeddb" ||
    value === "electron-local"
  );
}

function isDocumentStorageProvider(value: string): value is DocumentStorageProvider {
  return (
    value === "convex" ||
    value === "rustfs" || value === "r2" || value === "sharepoint" ||
    value === "local-filesystem" ||
    value === "demo" ||
    value === "none"
  );
}

function isLocalConvexUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "::1" ||
      url.hostname.endsWith(".local") ||
      url.hostname.endsWith(".home")
    );
  } catch {
    return false;
  }
}
