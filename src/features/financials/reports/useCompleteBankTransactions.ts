/**
 * Complete transaction history, shared by every screen in the session
 * (financeSnapshotStore.ts). Edits made on the page show at once and are then
 * re-read from the server (transactions/transactionSnapshotSync.ts), and
 * changes made elsewhere arrive through the workspace's change counters, so
 * the snapshot never goes stale; `refresh({ quiet: true })` reloads without
 * blanking the table.
 */
export { useCompleteBankTransactions } from "./financeSnapshotStore";
