import { useMemo } from "react";
import { useQueries } from "convex/react";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import type { Value } from "convex/values";

/**
 * `useQuery` for optional page furniture (banners, hints, counts beside a
 * title). Returns `undefined` while loading, when skipped, and when the query
 * fails: a failing hint disappears instead of taking the whole page down with
 * it. `useQueries` hands errors back as values, so nothing is thrown here.
 * Don't use this for a page's main data; that should still reach the page's
 * error boundary.
 */
export function useOptionalQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
): FunctionReturnType<Query> | undefined {
  const argsKey = args === "skip" ? "skip" : JSON.stringify(args);
  // `api.x.y` is a fresh proxy on every access; key the memo by function name.
  const name = getFunctionName(query);
  const queries = useMemo(
    (): Record<string, { query: Query; args: Record<string, Value> }> =>
      args === "skip" ? {} : { value: { query, args: args as Record<string, Value> } },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [name, argsKey],
  );
  const results = useQueries(queries);
  if (args === "skip") return undefined;
  const value: unknown = results.value;
  if (value instanceof Error) {
    console.warn(`[optional query] ${name} failed; hiding its content.`, value.message);
    return undefined;
  }
  return value as FunctionReturnType<Query> | undefined;
}
