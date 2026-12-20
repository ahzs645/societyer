import { recoveryTables } from "../../shared/recordRecovery";

/** Native Convex readers also serve queries outside the portable adapter.
 * Choose the index before adding the predicate, including for search. */
export function activeRecordDb(db: any) {
  const visible = (q: any) => q.eq(q.field("recycleEntryId"), undefined);
  return new Proxy(db, {
    get(target, key) {
      if (key === "get")
        return async (...args: any[]) => {
          const row = await target.get(...args);
          return row?.recycleEntryId ? null : row;
        };
      if (key === "query")
        return (table: string) => {
          const source = target.query(table);
          if (!recoveryTables.has(table)) return source;
          return new Proxy(source, {
            get(query, method) {
              if (method === "withIndex" || method === "withSearchIndex" || method === "fullTableScan") {
                return (...args: any[]) => query[method](...args).filter(visible);
              }
              const active = query.filter(visible);
              const value = active[method];
              return typeof value === "function" ? value.bind(active) : value;
            },
          });
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
