/**
 * Preloaded by scripts/check-journal-numbers.ts into each domain check it
 * runs (`node --import tsx --import ./scripts/journal-number-watch.ts …`):
 * watches every journal entry insert that reaches a database (the local
 * stores, and hosted Convex as convex-test runs it) and writes, at exit, which
 * application function inserted each one and whether it carried a number, to
 * the file named by JOURNAL_NUMBER_WATCH_OUT.
 *
 * Many domain checks call portable functions with a context they build around
 * a bare store, so their writes skip the ledger writer that both runtimes put
 * around every mutation. With JOURNAL_NUMBER_WATCH_WRITER=1 such writes go
 * through the writer (`ledgerAwareDb`), as they would in either runtime; the
 * check must still pass.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { LocalStoreDb, MemoryDb } from "../shared/portable/index";
import type { PortableDbWriter, TableName } from "../shared/portable/ctx";
import { ledgerAwareDb } from "../shared/functions/ledgerWriter";

const out = process.env.JOURNAL_NUMBER_WATCH_OUT;
/** Run checks that hand functions a bare store with the ledger writer around it, as the runtimes do. */
const wrapBare = process.env.JOURNAL_NUMBER_WATCH_WRITER === "1";
const reached: Record<string, number> = {};
const bare: Record<string, number> = {};
const unnumbered: string[] = [];
const sources = new Map<string, string>();

function enclosingFunction(file: string, line: number) {
  let text = sources.get(file);
  if (text === undefined) {
    text = readFileSync(file, "utf8");
    sources.set(file, text);
  }
  const before = text.split("\n").slice(0, line).join("\n");
  return [...before.matchAll(/(?:^|\n)(?:export )?(?:async )?function (\w+)/g)].at(-1)?.[1] ?? "(top level)";
}

function watch(doc: Record<string, unknown>) {
  const frames = (new Error().stack ?? "").split("\n")
    .map((frame) => /(?:\(|at (?:async )?)(?:file:\/\/)?(\/[^():]+\.ts):(\d+):\d+\)?/.exec(frame))
    .filter((match): match is RegExpExecArray => Boolean(match))
    .map((match) => ({ file: match[1], line: Number(match[2]) }));
  const caller = frames.find(({ file }) => file.includes("/shared/functions/") && !/\/(ledgerWriter|journalNumbering|activityStamp)\.ts$/.test(file));
  if (!caller) return; // a check's own fixture rows
  const site = `${caller.file.slice(caller.file.indexOf("shared/functions/"))}:${enclosingFunction(caller.file, caller.line)}`;
  // A check that hands a function a bare database (no runtime around it) tests that function, not a write path.
  if (!frames.some(({ file }) => file.endsWith("/shared/functions/journalNumbering.ts"))) {
    bare[site] = (bare[site] ?? 0) + 1;
    return;
  }
  reached[site] = (reached[site] ?? 0) + 1;
  if (typeof doc.entryNumber !== "string" || typeof doc.entrySequence !== "number") unnumbered.push(`${site}: ${String(doc.memo ?? "")}`);
}

Error.stackTraceLimit = 100;

/** Whether the ledger writer (wrapped around this store by a runtime) is the caller. */
function fromWriter() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 6;
  const stack = new Error().stack ?? "";
  Error.stackTraceLimit = limit;
  // The stored totals' build and check write their own rows and stamps past the writer on purpose (unwrappedLedgerDb).
  return /\/shared\/functions\/(ledgerWriter|journalNumbering|ledgerRollup)\.ts/.test(stack);
}

type Method = "insert" | "patch" | "replace" | "delete";
const METHODS: Method[] = ["insert", "patch", "replace", "delete"];

for (const Db of [MemoryDb, LocalStoreDb] as const) {
  const original = Object.fromEntries(METHODS.map((method) => [method, Db.prototype[method]])) as Pick<PortableDbWriter, Method>;
  // The store itself, without the writer, as a runtime's writer sees it.
  const write = (store: InstanceType<typeof Db>, table: TableName, doc: Record<string, unknown>) => {
    if (table === "journalEntries") watch(doc);
    return original.insert.call(store, table, doc);
  };
  const raw = (store: InstanceType<typeof Db>): PortableDbWriter => ({
    get: (id, table, options) => store.get(id, table, options),
    query: (table) => store.query(table),
    insert: (table, doc) => write(store, table, doc),
    patch: (id, patch) => original.patch.call(store, id, patch),
    replace: (id, doc) => original.replace.call(store, id, doc),
    delete: (id) => original.delete.call(store, id),
  });
  Db.prototype.insert = async function (this: InstanceType<typeof Db>, table, doc) {
    if (!wrapBare || fromWriter()) return write(this, table, doc);
    // A check that hands functions this store directly: write through the ledger writer, as both runtimes do.
    return ledgerAwareDb(raw(this)).insert(table, doc);
  };
  for (const method of ["patch", "replace", "delete"] as const) {
    const plain = original[method] as (this: InstanceType<typeof Db>, ...args: unknown[]) => Promise<void>;
    (Db.prototype as unknown as Record<Method, unknown>)[method] = async function (this: InstanceType<typeof Db>, ...args: unknown[]) {
      if (!wrapBare || fromWriter()) return plain.apply(this, args);
      const writer = ledgerAwareDb(raw(this)) as unknown as Record<Method, (...values: unknown[]) => Promise<void>>;
      return writer[method](...args);
    };
  }
}

// convex-test answers Convex's syscalls through a global it installs once.
type ConvexGlobal = { syscall: (op: string, args: string) => string; asyncSyscall: (op: string, args: string) => Promise<string>; jsSyscall: unknown };
const watchSyscall = (op: string, args: string) => {
  if (op !== "1.0/insert") return;
  const parsed = JSON.parse(args) as { table?: string; value?: Record<string, unknown> };
  if (parsed.table === "journalEntries" && parsed.value) watch(parsed.value);
};
let installed: ConvexGlobal | undefined;
Object.defineProperty(globalThis, "Convex", {
  configurable: true,
  get: () => installed,
  set(value: ConvexGlobal) {
    installed = {
      get syscall() {
        const inner = value.syscall;
        return (op: string, args: string) => { watchSyscall(op, args); return inner(op, args); };
      },
      get asyncSyscall() {
        const inner = value.asyncSyscall;
        return (op: string, args: string) => { watchSyscall(op, args); return inner(op, args); };
      },
      get jsSyscall() { return value.jsSyscall; },
    };
  },
});

process.on("exit", () => {
  if (out) writeFileSync(out, JSON.stringify({ reached, bare, unnumbered }));
});
