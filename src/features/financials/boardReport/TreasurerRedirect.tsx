import { Navigate, useLocation } from "react-router-dom";
import { treasurerRedirectTarget } from "./treasurerRedirectTarget";

/** The old /app/treasurer address: sends the visitor to the Board report or to Claims and approvals. */
export function TreasurerRedirect() {
  const location = useLocation();
  const target = treasurerRedirectTarget(location.search);
  return <Navigate replace to={{ pathname: target.pathname, search: target.search, hash: location.hash }} />;
}
