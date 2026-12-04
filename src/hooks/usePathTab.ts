import { useCallback, useEffect } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { isUrlTab } from "./useUrlTab";

function normalizePath(pathname: string) {
  return pathname.toLowerCase().replace(/\/+$/, "") || "/";
}

/**
 * Where a view lives: the path it has (its own, or the page's base path) and
 * whether `?tab=` must name it there (it is not that path's first view).
 */
export function pathTabTarget<T extends string>(
  view: T,
  allowed: readonly T[],
  fallback: T,
  base: string,
  paths: Partial<Record<T, string>>,
): { pathname: string; tabParam: T | null } {
  const pathname = paths[view] ?? base;
  const first = pathname === base ? fallback : allowed.find((candidate) => paths[candidate] === pathname) ?? view;
  return { pathname, tabParam: view === first ? null : view };
}

/**
 * Like `useUrlTab`, for a page whose views have addresses of their own
 * (`/app/financials/transactions`) so the sidebar can highlight the view a
 * person is on. Views without a path stay `?tab=` views of `base`. Several
 * views may share a path (a section with sub-tabs); the first listed is that
 * path's default.
 *
 * Older links that name a view by `?tab=` keep working: they are moved to the
 * view's path (replacing the history entry), keeping every other parameter.
 */
export function usePathTab<T extends string>(
  allowed: readonly T[],
  fallback: T,
  base: string,
  paths: Partial<Record<T, string>>,
  param = "tab",
) {
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const current = normalizePath(location.pathname);
  const pathEntries = Object.entries(paths) as Array<[T, string]>;
  const here = pathEntries.find(([, path]) => normalizePath(path) === current)?.[1] ?? base;
  const raw = params.get(param);
  const requested = raw !== null && isUrlTab(allowed, raw) ? raw : null;
  const hereDefault = here === base ? fallback : pathEntries.find(([, path]) => path === here)?.[0] ?? fallback;
  const value: T = requested ?? hereDefault;

  const go = useCallback(
    (view: T, replace: boolean) => {
      const target = pathTabTarget(view, allowed, fallback, base, paths);
      const next = new URLSearchParams(location.search);
      if (target.tabParam) next.set(param, target.tabParam);
      else next.delete(param);
      const search = next.toString();
      navigate({ pathname: target.pathname, search: search ? `?${search}` : "", hash: location.hash }, { replace });
    },
    // `paths` and `allowed` are module constants at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [base, fallback, location.search, location.hash, navigate, param],
  );

  // A `?tab=` that names a view living at another address moves there.
  const misplaced = requested !== null && normalizePath(pathTabTarget(requested, allowed, fallback, base, paths).pathname) !== current;
  const redundant = requested !== null && !misplaced && requested === hereDefault;
  useEffect(() => {
    if (requested !== null && (misplaced || redundant)) go(requested, true);
  }, [requested, misplaced, redundant, go]);

  const setValue = useCallback(
    (next: T) => {
      const target = pathTabTarget(next, allowed, fallback, base, paths);
      // Moving to another address is a new history entry; switching ?tab= on the same one is not.
      go(next, normalizePath(target.pathname) === current);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [go, current, base, fallback],
  );
  return [value, setValue] as const;
}
