import { useCallback, useEffect, useSyncExternalStore } from "react";

/**
 * Whether this device can reach a document source that lives on a private
 * network (a self-hosted Paperless-ngx is often only reachable on the office
 * network or a VPN). Societyer keeps the record either way; this only decides
 * whether "open at source" can work right now, so the app can say so instead
 * of opening a dead browser tab.
 *
 * The probe is a no-cors request for the source's favicon: any HTTP answer
 * (even an opaque one) means the host is reachable; a DNS, TLS or connection
 * failure, or no answer within the timeout, means it isn't. Results are cached
 * per origin and dropped when the browser goes online/offline or the tab
 * becomes visible again, so moving onto the network is picked up on its own.
 */
export type SourceReachability = "checking" | "reachable" | "unreachable";

const REACHABLE_TTL_MS = 2 * 60_000;
const UNREACHABLE_TTL_MS = 20_000;
const PROBE_TIMEOUT_MS = 4_000;

type Entry = { state: SourceReachability; checkedAt: number; pending?: Promise<boolean> };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let windowEventsBound = false;

function notify() {
  for (const listener of listeners) listener();
}

function invalidateAll() {
  let changed = false;
  for (const [origin, entry] of entries) {
    if (entry.pending) continue;
    entries.delete(origin);
    changed = true;
  }
  if (changed) notify();
}

function bindWindowEvents() {
  if (windowEventsBound || typeof window === "undefined") return;
  windowEventsBound = true;
  window.addEventListener("online", invalidateAll);
  window.addEventListener("offline", invalidateAll);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") invalidateAll();
  });
}

function fresh(entry: Entry | undefined, now = Date.now()) {
  if (!entry) return false;
  if (entry.pending) return true;
  const ttl = entry.state === "reachable" ? REACHABLE_TTL_MS : UNREACHABLE_TTL_MS;
  return now - entry.checkedAt < ttl;
}

const PAPERLESS_PATH = /^\/(?:api\/)?documents\/\d+(?:\/|$)/i;

/**
 * The origin of a Paperless-ngx link (a document's details, preview or
 * download URL), or null for any other link. `knownBaseUrl` is the configured
 * Paperless server, when the caller has it.
 */
export function paperlessOriginOf(url: unknown, knownBaseUrl?: string | null): string | null {
  const raw = typeof url === "string" ? url.trim() : "";
  if (!/^https?:\/\//i.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (knownBaseUrl) {
    try {
      if (new URL(knownBaseUrl).origin === parsed.origin) return parsed.origin;
    } catch {
      // An unparseable configured URL: fall back to the link's own shape.
    }
  }
  const paperlessHost = parsed.hostname.split(".").some((label) => label.startsWith("paperless"));
  return paperlessHost || PAPERLESS_PATH.test(parsed.pathname) ? parsed.origin : null;
}

async function probe(origin: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  try {
    await fetch(`${origin}/favicon.ico?reachability=${Date.now()}`, {
      mode: "no-cors",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return true;
  } catch {
    return false;
  }
}

/** Resolves whether `origin` answers from this device, reusing a recent result. */
export function checkSourceReachable(origin: string, options?: { force?: boolean }): Promise<boolean> {
  bindWindowEvents();
  const current = entries.get(origin);
  if (current?.pending) return current.pending;
  if (!options?.force && current && fresh(current)) return Promise.resolve(current.state === "reachable");
  const pending = probe(origin).then((ok) => {
    entries.set(origin, { state: ok ? "reachable" : "unreachable", checkedAt: Date.now() });
    notify();
    return ok;
  });
  // Keep showing the last known answer while re-checking; only a first check reads "checking".
  entries.set(origin, { state: current?.state ?? "checking", checkedAt: current?.checkedAt ?? 0, pending });
  notify();
  return pending;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The reachability of the Paperless server behind `url`, checked from this
 * device. `origin` is null (and nothing is probed) when `url` is not a
 * Paperless link.
 */
export function usePaperlessReachability(url: unknown, knownBaseUrl?: string | null) {
  const origin = paperlessOriginOf(url, knownBaseUrl);
  const state = useSyncExternalStore(
    subscribe,
    () => (origin ? entries.get(origin)?.state ?? "checking" : null),
    () => null,
  );
  const settled = useSyncExternalStore(
    subscribe,
    () => (origin ? fresh(entries.get(origin)) : true),
    () => true,
  );
  useEffect(() => {
    if (origin && !settled) void checkSourceReachable(origin);
  }, [origin, settled]);
  const recheck = useCallback(() => (origin ? checkSourceReachable(origin, { force: true }) : Promise.resolve(true)), [origin]);
  return { origin, state, recheck };
}

export class SourceUnavailableError extends Error {
  constructor(message = PAPERLESS_UNREACHABLE_MESSAGE) {
    super(message);
    this.name = "SourceUnavailableError";
  }
}

export const PAPERLESS_UNREACHABLE_TITLE = "Paperless isn't reachable from this device";
export const PAPERLESS_UNREACHABLE_MESSAGE =
  "Paperless isn't reachable from this device. It may be down, or only available on its local network. The record and the text read at import stay available here; open the file again once Paperless is reachable.";
