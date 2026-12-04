/**
 * PORTABLE `ctx.db` REPOSITORY CONTRACT.
 *
 * This is the bounded subset of Convex's `ctx` that Societyer functions are
 * allowed to depend on. The whole point: a handler written against this
 * contract runs UNCHANGED on three backends —
 *   1. hosted Convex   (the real `ctx.db`, adapted in convex/lib/portable.ts),
 *   2. browser-local   (Dexie row store, adapted in shared/portable/localRowStore.ts),
 *   3. Electron-local  (the same local adapter, different host).
 *
 * Nothing here imports Convex, Dexie, or any Societyer domain code — this file
 * is the seam of a reusable, multi-project SDK. Keep it that way.
 *
 * Fidelity boundary (read this before adding handlers):
 *   - Reads model `query(table).withIndex(name, q => q.eq(...)).order().collect()`,
 *     plus `first / unique / take / paginate` and a predicate `filter`.
 *   - `withIndex` index NAMES are advisory on the local adapters (they scan +
 *     apply the eq/range constraints in JS); on Convex they hit the real index.
 *   - `filter` takes a JS predicate (engine-agnostic), NOT Convex's FilterBuilder.
 *     The Convex adapter evaluates predicates while iterating bounded reads,
 *     or filters a native page. A filtered page can be empty before isDone.
 *   - Capabilities (email, storage, AI, ...) are NOT part of `db`. They are
 *     injected via `ctx.capabilities` so local runtimes can supply demo/native
 *     variants or fail loudly with a structured CAPABILITY_UNAVAILABLE error.
 */

import type { PortableCapabilities } from "./capabilities";

export type RuntimeKind =
  | "convex-hosted"
  | "browser-local"
  | "electron-local"
  | "test";

/**
 * Runtime-derived caller identity. This deliberately carries neither raw
 * credentials nor authorization roles; roles are always resolved from the
 * current application user row.
 */
export type PortablePrincipal =
  | {
      kind: "anonymous";
      runtime: RuntimeKind;
      assurance: "none";
    }
  | {
      kind: "user";
      runtime: RuntimeKind;
      assurance: "verified-jwt" | "trusted-workspace";
      subject: string;
      issuer?: string;
      authProvider?: string;
      tokenIdentifier?: string;
      email?: string;
      emailVerified?: boolean;
      secondFactorVerified?: boolean;
      authSessionId?: string;
      gatewayService?: boolean;
      name?: string;
      userId?: string;
      societyId?: string;
      /**
       * How THIS session authenticated, validated server-side from signed
       * claims. Never client-supplied. Workspace sign-in policies compare
       * against it; a linked login method is not session evidence.
       */
      sessionEvidence?: PrincipalSessionEvidence;
      /**
       * Set only by server code that precomputes a member's view without a
       * live session (offline meeting downloads). Sign-in policy and MFA are
       * skipped while building it and enforced on the real session when the
       * view is delivered. No request-derived principal ever carries it.
       */
      sessionChecksDeferred?: true;
      /**
       * Local runtimes only: the workspace's own user when "Act as" previews
       * the workspace as someone else (`userId`). It never grants anything;
       * the audit log records both people.
       */
      actingAsFromUserId?: string;
    }
  | {
      kind: "service";
      runtime: RuntimeKind;
      assurance: "verified-jwt" | "trusted-internal";
      subject: string;
      societyId?: string;
      actorUserId?: string;
      clientId?: string;
      scopes: readonly string[];
    };

/** Validated authentication evidence for one session (see PortablePrincipal). */
export type PrincipalSessionEvidence = {
  /** Session id from the deployment-signed JWT. */
  sessionId?: string;
  /** Epoch ms when the session was created by an actual sign-in. */
  authenticatedAt?: number;
  /** Present only when this session completed a Microsoft sign-in that passed the deployment's checks. */
  microsoft?: {
    tenantId: string;
    objectId: string;
    groupIds: readonly string[];
    authenticatedAt: number;
    expiresAt: number;
  };
};

/** A stored document. Every row has a string `_id`; most carry `societyId`. */
export type PortableDoc = Record<string, any> & {
  _id: string;
  _creationTime?: number;
  societyId?: string;
};

export type TableName = string;

/** Range constraint builder passed to `withIndex`. Mirrors Convex's shape. */
export interface IndexRangeBuilder {
  eq(field: string, value: unknown): IndexRangeBuilder;
  gt(field: string, value: unknown): IndexRangeBuilder;
  gte(field: string, value: unknown): IndexRangeBuilder;
  lt(field: string, value: unknown): IndexRangeBuilder;
  lte(field: string, value: unknown): IndexRangeBuilder;
}

/**
 * Full-text search builder passed to `withSearchIndex`. Mirrors Convex's
 * `SearchFilterBuilder`: one `search(field, query)` plus zero or more `eq` filter
 * fields declared on the search index. On the local adapters this is emulated by
 * a tokenized, prefix-on-last-term scan (relevance-ranked but not BM25-identical);
 * on Convex it hits the real search index. See the fidelity boundary in ctx doc.
 */
export interface SearchFilterBuilder {
  search(field: string, query: string): SearchFilterBuilder;
  eq(field: string, value: unknown): SearchFilterBuilder;
}

export interface PaginationOptions {
  numItems: number;
  cursor: string | null;
  /** Hosted soft read bound; a shorter page still advances its continuation cursor. Local stores may ignore it. */
  maximumBytesRead?: number;
}

export interface PaginationResult<T> {
  page: T[];
  isDone: boolean;
  continueCursor: string;
}

/** The read query builder. A subset of Convex's QueryInitializer/Query. */
export interface PortableQuery<T extends PortableDoc = PortableDoc> {
  withIndex(indexName: string, range?: (q: IndexRangeBuilder) => IndexRangeBuilder): PortableQuery<T>;
  withSearchIndex(indexName: string, search: (q: SearchFilterBuilder) => SearchFilterBuilder): PortableQuery<T>;
  filter(predicate: (doc: T) => boolean): PortableQuery<T>;
  order(direction: "asc" | "desc"): PortableQuery<T>;
  /**
   * Projection: drop these top-level fields from every returned row. Filters and
   * search still see the whole row. On Convex this only trims what the handler
   * returns; on the local engines an omitted heavy field (see
   * shared/portable/heavyFields.ts) is never loaded from storage, which is what
   * keeps list views over big workspaces cheap.
   */
  omitFields(...fields: string[]): PortableQuery<T>;
  collect(): Promise<T[]>;
  /**
   * Terminal: `collect()` mapped through `project`, a PURE function of one row
   * (no clock, no randomness, no other rows). Engines may memoize the result per
   * row version under `key`, so a projection over a heavy field (parsing a
   * document's JSON content, say) is computed once per row change instead of on
   * every reactive re-run, and the heavy field is not even loaded on a hit.
   * Change `key` whenever the projection's logic changes. Treat results as
   * read-only. On Convex this is exactly `(await collect()).map(project)`.
   */
  collectProjected<R>(key: string, project: (doc: T) => R): Promise<R[]>;
  /** `collectProjected` for at most `n` rows (same memo key semantics); a bounded read of heavy rows. */
  takeProjected<R>(n: number, key: string, project: (doc: T) => R): Promise<R[]>;
  take(n: number): Promise<T[]>;
  first(): Promise<T | null>;
  unique(): Promise<T | null>;
  paginate(opts: PaginationOptions): Promise<PaginationResult<T>>;
}

/** Options for `PortableDbReader.get`. */
export interface PortableGetOptions {
  /** Projection, as `PortableQuery.omitFields`: these top-level fields are dropped (and, locally, never loaded). */
  omitFields?: readonly string[];
}

/** Read surface of the database. */
export interface PortableDbReader {
  get<T extends PortableDoc = PortableDoc>(id: string, expectedTable?: TableName, options?: PortableGetOptions): Promise<T | null>;
  query<T extends PortableDoc = PortableDoc>(table: TableName): PortableQuery<T>;
}

/** Read + write surface. Writes are buffered inside `transaction` (atomic). */
export interface PortableDbWriter extends PortableDbReader {
  insert(table: TableName, doc: Record<string, any>): Promise<string>;
  patch(id: string, patch: Record<string, any>): Promise<void>;
  replace(id: string, doc: Record<string, any>): Promise<void>;
  delete(id: string): Promise<void>;
}

/**
 * A writer that can run a body atomically. Mutations always execute inside one
 * of these so a thrown error rolls every write back. On Convex the whole handler
 * is already one transaction, so its `transaction` just runs the body.
 */
export interface TransactionalDb extends PortableDbWriter {
  transaction<T>(body: () => Promise<T>): Promise<T>;
}

/** Context handed to a portable QUERY handler. Read-only db. */
export interface PortableQueryCtx {
  db: PortableDbReader;
  capabilities: PortableCapabilities;
  principal: PortablePrincipal;
  runQuery: <Result = unknown>(name: string, args?: Record<string, any>) => Promise<Result>;
}

/** Context handed to a portable MUTATION handler. Read + write db. */
export interface PortableMutationCtx {
  db: PortableDbWriter;
  capabilities: PortableCapabilities;
  principal: PortablePrincipal;
  runQuery: <Result = unknown>(name: string, args?: Record<string, any>) => Promise<Result>;
  runMutation: <Result = unknown>(name: string, args?: Record<string, any>) => Promise<Result>;
}
