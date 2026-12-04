/**
 * The sidebar offers only pages the person can open.
 *
 * Every page's read permission is in shared/interfaceRouteAccess.ts, which
 * RouteAccessGate reads to show "Access restricted". The sidebar (its tree and
 * the pinned favourites, src/components/Layout.tsx) reads the same table
 * through `interfaceRouteReadable`, so for every role and every row:
 * - a row is shown only when the role may open its page;
 * - no row the role may open is hidden by this rule.
 * The roles' expected outcomes for a few pages are spelled out, since an
 * Accountant once saw Meetings and Documents and then a restricted page.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ROLES } from "../shared/functions/access";
import { hasPermission, type Permission } from "../shared/functions/permissions";
import { interfaceRouteReadable, interfaceRouteReadPermission } from "../shared/interfaceRouteAccess";
import { NAV_TREE_ROUTES } from "../src/lib/navTree";

const layout = readFileSync(new URL("../src/components/Layout.tsx", import.meta.url), "utf8");
assert.equal((layout.match(/interfaceRouteReadable\(item\.to, can\)/g) ?? []).length, 2, "the sidebar tree and the pinned favourites both read the route access table");

const expected: Record<string, Record<string, boolean>> = {
  Accountant: { "/app/meetings": false, "/app/documents": false, "/app/members": false, "/app/employees": false, "/app/financials": true, "/app/payroll": true, "/app/bills": true },
  Bookkeeper: { "/app/meetings": false, "/app/documents": false, "/app/directors": false, "/app/financials": true, "/app/payroll": true },
  Member: { "/app/meetings": true, "/app/documents": true, "/app/financials": false, "/app/payroll": false, "/app/employees": false },
  Viewer: { "/app/meetings": true, "/app/documents": true, "/app/financials": true, "/app/employees": true },
  Owner: { "/app/meetings": true, "/app/documents": true, "/app/financials": true, "/app/settings": true },
};

let hidden = 0;
for (const role of ROLES) {
  const can = (permission: Permission) => hasPermission(role, permission);
  for (const route of NAV_TREE_ROUTES) {
    const permission = interfaceRouteReadPermission(route);
    const shown = interfaceRouteReadable(route, can);
    // RouteAccessGate shows "Access restricted" exactly when the role lacks the permission.
    assert.equal(shown, !permission || can(permission), `${role}: ${route} is shown only if the page opens`);
    if (!shown) hidden += 1;
  }
  for (const [route, visible] of Object.entries(expected[role] ?? {})) {
    assert.ok(NAV_TREE_ROUTES.includes(route) || route === "/app/settings", `${route} is a sidebar row`);
    assert.equal(interfaceRouteReadable(route, can), visible, `${role}: ${route} ${visible ? "is offered" : "is not offered"}`);
  }
}
assert.ok(hidden > 0, "some rows are hidden from restricted roles");
console.log(`sidebar route access: ${NAV_TREE_ROUTES.length} rows checked for ${ROLES.length} roles; ${hidden} role-and-row pairs hidden because the page would be restricted`);
