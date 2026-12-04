import { Navigate, useLocation } from "react-router-dom";

/**
 * A moved page's old address: sends the visitor to the new one, keeping the
 * query (a drawer's id, filters) and the hash, so bookmarks and links in
 * emails and notifications keep working. Parameters already in `to` win.
 */
export function RedirectKeepingQuery({ to }: { to: string }) {
  const location = useLocation();
  const [pathname, query = ""] = to.split("?");
  const params = new URLSearchParams(query);
  new URLSearchParams(location.search).forEach((value, key) => {
    if (!params.has(key)) params.append(key, value);
  });
  const search = params.toString();
  return <Navigate replace to={{ pathname, search: search ? `?${search}` : "", hash: location.hash }} />;
}
