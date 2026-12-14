import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { useAuth } from "../auth/AuthProvider";
import { getAuthMode } from "../lib/authMode";
import { STATIC_DEMO_SOCIETY_ID } from "../lib/staticIds";
import { isLocalDataRuntime, isStaticDemoRuntime } from "../lib/staticRuntime";
import { resolvedConvexUrl } from "../lib/appRuntime";
import { getStoredUserId, setStoredUserId } from "./useCurrentUser";
import { useLocalWorkspaceReady } from "./useLocalWorkspaceReady";

const KEY = "societyer.currentSocietyId";
// The demo runtime keeps its own selection so a workspace created in the demo
// stays selected across a reload (G-22) without touching the real key.
const DEMO_KEY = "societyer.demo.currentSocietyId";

function readDemoSelection(): Id<"societies"> | null {
  try { return (localStorage.getItem(DEMO_KEY) as Id<"societies"> | null) ?? null; } catch { return null; }
}

function writeDemoSelection(id: Id<"societies"> | null) {
  try {
    if (id) localStorage.setItem(DEMO_KEY, id);
    else localStorage.removeItem(DEMO_KEY);
  } catch { /* Storage can be unavailable (private mode); the in-memory value still applies. */ }
}
const SOCIETY_CHANGED_EVENT = "societyer:society-changed";
let staticSocietyId = (readDemoSelection() ?? STATIC_DEMO_SOCIETY_ID) as Id<"societies"> | null;
// A tab keeps its own selection. localStorage remembers the last choice for a
// reload/new tab, but another tab (possibly with stale memberships) cannot undo it.
let tabSocietyId: Id<"societies"> | null | undefined;
let selectionAccount: string | null = null;
let membershipUserIds: Map<Id<"societies">, Id<"users">> | null = null;
// On a mapped origin the sign-in step picks the workspace; a missing selection
// must not quietly become the first organization in the list.
let selectionFallbackAllowed = true;

type SocietyView = Doc<"societies"> & {
  logoUrl?: string;
  logoDarkUrl?: string;
  letterheadUrl?: string;
};

function requiresMembershipSelection() {
  return getAuthMode() !== "none" && !isLocalDataRuntime();
}

// Scope hosted preferences by both deployment and sign-in account. An account
// can have a different membership user ID in each organization.
function selectionKey(account = selectionAccount) {
  if (!requiresMembershipSelection()) return KEY;
  const backend = resolvedConvexUrl().replace(/\/+$/, "");
  return account ? `${KEY}@${backend}#${account}` : `${KEY}@${backend}`;
}

function readSelection(): Id<"societies"> | null {
  const key = selectionKey();
  if (requiresMembershipSelection()) {
    try {
      const tab = sessionStorage.getItem(key);
      if (tab) return tab as Id<"societies">;
    } catch { /* Try the account preference below. */ }
  }
  try { return localStorage.getItem(key) as Id<"societies"> | null; }
  catch { return null; }
}

function writeSelection(store: "sessionStorage" | "localStorage", key: string, id: Id<"societies"> | null) {
  try {
    const storage = store === "sessionStorage" ? sessionStorage : localStorage;
    if (id) storage.setItem(key, id);
    else storage.removeItem(key);
  } catch { /* Keep the in-memory selection when storage is unavailable. */ }
}

function migrateAccountSelection() {
  const legacyKey = selectionKey(null);
  const accountKey = selectionKey();
  try {
    const previous = localStorage.getItem(legacyKey) as Id<"societies"> | null;
    // Migrate only the old preference that belongs to this signed-in member.
    if (!previous || membershipUserIds?.get(previous) !== getStoredUserId()) return;
    if (!localStorage.getItem(accountKey)) localStorage.setItem(accountKey, previous);
    localStorage.removeItem(legacyKey);
  } catch { /* Preference migration is optional. */ }
}

export function setSelectionFallbackAllowed(allowed: boolean) {
  if (selectionFallbackAllowed === allowed) return;
  selectionFallbackAllowed = allowed;
  window.dispatchEvent(new Event(SOCIETY_CHANGED_EVENT));
}

function getSelectionFallbackAllowed() {
  return selectionFallbackAllowed;
}

export function setMembershipSocietyIds(
  memberships: ReadonlyArray<{ societyId: Id<"societies">; userId: Id<"users"> }> | null,
  account: string | null = null,
) {
  membershipUserIds = memberships
    ? new Map(memberships.map(({ societyId, userId }) => [societyId, userId]))
    : null;
  if (memberships && selectionAccount !== account) {
    selectionAccount = account;
    tabSocietyId = undefined;
    if (account) migrateAccountSelection();
  }
}

export function getStoredSocietyId(): Id<"societies"> | null {
  if (isStaticDemoRuntime()) return staticSocietyId;
  if (requiresMembershipSelection() && membershipUserIds === null) return null;
  if (tabSocietyId === undefined) tabSocietyId = readSelection();
  const value = tabSocietyId;
  if (requiresMembershipSelection() && value && !membershipUserIds?.has(value)) return null;
  return value;
}

export function setStoredSocietyId(id: Id<"societies"> | null, { remember = true } = {}) {
  if (requiresMembershipSelection() && id && !membershipUserIds?.has(id)) {
    return false;
  }

  if (isStaticDemoRuntime()) {
    staticSocietyId = id;
    writeDemoSelection(id);
  } else {
    tabSocietyId = id;
    const key = selectionKey();
    if (requiresMembershipSelection()) writeSelection("sessionStorage", key, id);
    if (remember) writeSelection("localStorage", key, id);
  }
  if (requiresMembershipSelection()) {
    setStoredUserId(id ? membershipUserIds?.get(id) ?? null : null);
  }
  window.dispatchEvent(new Event(SOCIETY_CHANGED_EVENT));
  return true;
}

export function clearTabSelection() {
  setStoredSocietyId(null, { remember: false });
  selectionAccount = null;
}

function subscribeSocietySelection(onChange: () => void) {
  window.addEventListener(SOCIETY_CHANGED_EVENT, onChange);
  return () => window.removeEventListener(SOCIETY_CHANGED_EVENT, onChange);
}

/**
 * The workspace chosen at sign-in (or last selected), before the workspace
 * list has loaded. For starting lookups early; render from `useSociety()`.
 */
export function useStoredSocietyId() {
  return useSyncExternalStore(subscribeSocietySelection, getStoredSocietyId, () => null);
}

export function useSocieties() {
  const auth = useAuth();
  const queriedSocieties = useQuery(
    api.society.list,
    auth.mode === "none" || (auth.isConvexAuthenticated && auth.membershipStatus === "bound") ? {} : "skip",
  ) as SocietyView[] | undefined;
  // Membership lookup establishes identity and the allowed workspace set. The
  // live query supplies reactive organization records and resolved branding
  // URLs; a one-off membership snapshot cannot reflect edits or storage URLs.
  const allowedIds = auth.mode !== "none" && auth.societies
    ? new Set(auth.societies.map((society) => society._id))
    : null;
  const societies = auth.mode === "none"
    ? queriedSocieties
    : queriedSocieties?.filter((society) => allowedIds?.has(society._id));
  return useMemo(() => {
    if (!societies) return societies;
    return [...societies].sort((a, b) =>
      (a.name ?? "").localeCompare(b.name ?? ""),
    );
  }, [societies]);
}

export function useSocietySelection() {
  const societies = useSocieties();
  const societyId = useSyncExternalStore(subscribeSocietySelection, getStoredSocietyId, () => null);
  const fallbackAllowed = useSyncExternalStore(subscribeSocietySelection, getSelectionFallbackAllowed, () => true);

  // A local workspace answers queries from its seed until IndexedDB has been
  // read back. Treating that partial list as authoritative rewrites the stored
  // selection to whatever happens to be first — silently moving the operator to
  // a different workspace on every reload — so hold off until it is complete.
  const localWorkspaceReady = useLocalWorkspaceReady();

  useEffect(() => {
    if (!societies || !localWorkspaceReady) return;
    if (societies.length === 0) {
      if (societyId !== null) setStoredSocietyId(null);
      return;
    }
    // Read the latest selection: an effect from an older render must not
    // overwrite a choice made during that commit.
    const currentId = getStoredSocietyId();
    const valid = currentId
      ? societies.some((society) => society._id === currentId)
      : false;
    if (!valid && fallbackAllowed) setStoredSocietyId(societies[0]._id);
  }, [societies, societyId, localWorkspaceReady, fallbackAllowed]);

  const society = useMemo(() => {
    if (!societies) return undefined;
    if (societies.length === 0) return null;
    const selected = societyId
      ? societies.find((candidate) => candidate._id === societyId)
      : null;
    return selected ?? (fallbackAllowed ? societies[0] ?? null : null);
  }, [societies, societyId, fallbackAllowed]);

  return {
    societies,
    society,
    societyId: society?._id ?? null,
    setSocietyId: setStoredSocietyId,
  };
}

export function useSociety() {
  return useSocietySelection().society as SocietyView;
}
