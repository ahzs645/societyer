/**
 * Hide amounts (lib/hideAmounts.ts): the switch is remembered per browser,
 * recognises money written as text on stat tiles, answers its shortcut, and
 * masks the screen only (printing and exports keep every figure).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// A browser's storage, before the module reads it.
const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  },
});

const { HIDE_AMOUNTS_STORAGE_KEY, amountsHidden, isHideAmountsShortcut, looksLikeMoneyText, setAmountsHidden, toggleAmountsHidden, applyStoredHideAmounts } = await import("../src/lib/hideAmounts");

assert.equal(amountsHidden(), false, "amounts show until someone hides them");
setAmountsHidden(true);
assert.equal(amountsHidden(), true);
assert.equal(store.get(HIDE_AMOUNTS_STORAGE_KEY), "1", "the choice is remembered in this browser");
toggleAmountsHidden();
assert.equal(amountsHidden(), false);
assert.equal(store.has(HIDE_AMOUNTS_STORAGE_KEY), false);
store.set(HIDE_AMOUNTS_STORAGE_KEY, "1");
applyStoredHideAmounts();
assert.equal(amountsHidden(), true, "a reload starts from the remembered choice");
setAmountsHidden(false);

const key = (overrides: Partial<Pick<KeyboardEvent, "altKey" | "shiftKey" | "metaKey" | "ctrlKey" | "code">>) => ({ altKey: false, shiftKey: false, metaKey: false, ctrlKey: false, code: "KeyH", ...overrides });
assert.equal(isHideAmountsShortcut(key({ altKey: true, shiftKey: true })), true, "Alt+Shift+H");
assert.equal(isHideAmountsShortcut(key({ altKey: true })), false);
assert.equal(isHideAmountsShortcut(key({ altKey: true, shiftKey: true, metaKey: true })), false);
assert.equal(isHideAmountsShortcut(key({ altKey: true, shiftKey: true, code: "KeyJ" })), false);

for (const money of ["$1,234", "-$12.50", "CA$1,234", "$(1,234.00)", "1 234,56 $", "CAD 1,200", "US$4"]) assert.equal(looksLikeMoneyText(money), true, money);
for (const other of ["12", "12 claims", "Mar 4, 2026", "Restricted", "FY 2025-2026", "3 of 5", ""]) assert.equal(looksLikeMoneyText(other), false, other);
assert.equal(looksLikeMoneyText(42), false);

// The mask: screen only, and it covers <Money>, money stat tiles and chart values.
const scss = readFileSync(new URL("../src/styles/_hide-amounts.scss", import.meta.url), "utf8");
const maskBlock = scss.slice(scss.indexOf("@media screen"), scss.indexOf(".hide-amounts-toggle.is-on"));
assert.ok(maskBlock.startsWith("@media screen"), "masking lives inside @media screen, so printed pages keep their figures");
assert.ok(!/@media print[^}]*data-hide-amounts/.test(scss), "nothing masks print");
for (const selector of [".money:not(.money--empty)", ".stat-tile--money .stat__value", ".chart-axis-label--value", ".chart-tooltip__value", ".sankey__value"]) {
  assert.ok(maskBlock.includes(selector), `${selector} is masked`);
}
assert.ok(/color: transparent/.test(maskBlock) && !/display:\s*none|visibility:\s*hidden|width:/.test(maskBlock), "masked figures keep their width");
assert.ok(readFileSync(new URL("../src/styles/index.scss", import.meta.url), "utf8").includes('@use "hide-amounts"'));
assert.ok(readFileSync(new URL("../src/components/Money.tsx", import.meta.url), "utf8").includes('"money"'), "<Money> carries the money class");
for (const chart of ["FlowBarChart", "TimeSeriesChart"]) {
  assert.ok(readFileSync(new URL(`../src/components/charts/${chart}.tsx`, import.meta.url), "utf8").includes("chart-axis-label--value"), `${chart} marks its value axis`);
}
assert.ok(readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8").includes("applyStoredHideAmounts()"), "the choice is applied before the first paint");
// Exports read records, never the screen: no export module looks at the switch.
for (const file of ["../src/lib/tableExport.ts", "../src/lib/pdf.ts"]) {
  let text = "";
  try { text = readFileSync(new URL(file, import.meta.url), "utf8"); } catch { continue; }
  assert.ok(!text.includes("hideAmounts") && !text.includes("data-hide-amounts"), `${file} ignores the switch`);
}

console.log("Hide amounts: remembered per browser, Alt+Shift+H, money text recognised, screen-only mask over Money, stat tiles and chart values.");
