import { recoveryTables } from "../recordRecovery";
import type { PortableDbReader } from "../portable/ctx";

/** Apply before limits, search, pagination and projections. Recovery and
 * whole-workspace maintenance deliberately use the underlying store. */
export function activeRecords<D extends PortableDbReader>(db: D): D {
  return new Proxy(db, {
    get(target, key) {
      if (key === "get")
        return async (...args: Parameters<PortableDbReader["get"]>) => {
          const row = await target.get(...args);
          return row?.recycleEntryId ? null : row;
        };
      if (key === "query")
        return (table: string) => {
          const query = target.query(table);
          return recoveryTables.has(table) ? query.filter((row) => !row.recycleEntryId) : query;
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
