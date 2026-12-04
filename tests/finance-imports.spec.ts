import { test, expect, type Locator, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";

const fixture = (fileName: string) => resolve("fixtures/finance-import", fileName);
const accountsRoute = "/app/financials/accounts";
const chartRoute = "/app/financials/chart-of-accounts";

async function createWorkspace(page: Page, name: string, bankAccounts = false) {
  await page.goto(bankAccounts ? accountsRoute : chartRoute);
  await expect(page.getByRole("heading", { name: bankAccounts ? "Accounts" : "Chart of accounts", exact: true }).first()).toBeVisible();
  const id = await page.evaluate(async ({ name, bankAccounts }) => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    const { societyId } = await client.mutation("society:createWorkspace", { name, jurisdictionCode: "CA-BC", seedDocumentPackets: false, isCharity: false, isMemberFunded: false });
    const members = await client.query("users:list", { societyId });
    setStoredSocietyId(societyId);
    setStoredUserId(members.find((member: any) => member.role === "Owner")._id);
    if (bankAccounts) {
      await client.mutation("bankAccounts:createManualAccount", { societyId, name: "Synthetic chequing", kind: "bank", openingBalanceCents: 0, openingDate: "2026-01-01" });
      await client.mutation("bankAccounts:createManualAccount", { societyId, name: "Synthetic card", kind: "credit", openingBalanceCents: 0, openingDate: "2026-01-01" });
    }
    return societyId;
  }, { name, bankAccounts });
  await page.reload();
  return id;
}

async function fitViewport(page: Page, scope: Locator) {
  const viewport = page.viewportSize()!;
  const bounds = await scope.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(-1);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width + 1);
  const region = await scope.evaluate((el) => {
    const limit = el.getBoundingClientRect().right;
    const overflowing = [...el.querySelectorAll<HTMLElement>("*")]
      .filter((child) => !child.closest(".finance-import__table") && child.getBoundingClientRect().right > limit + 2)
      .map((child) => child.tagName + "." + child.className.toString().slice(0, 60))
      .slice(0, 10);
    return { extra: el.scrollWidth - el.clientWidth, overflowing };
  });
  expect(region.extra, JSON.stringify(region.overflowing)).toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(2);
}

async function activate(button: Locator) {
  if (test.info().project.use.hasTouch) await button.tap();
  else await button.click();
}

async function upload(dialog: Locator, file: string) {
  await dialog.locator("input[type=file]").setInputFiles(fixture(file));
}

test("imports bank formats and reuses a custom CSV layout", async ({ page }) => {
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await createWorkspace(page, "Synthetic statement import", true);
  // Accounts keeps one header button (Add account); importing sits under More.
  await activate(page.getByRole("button", { name: "More actions", exact: true }));
  await activate(page.getByRole("menuitem", { name: /Import statement/ }));
  const dialog = page.getByRole("dialog", { name: "Import bank statement" });
  await dialog.getByLabel("Bank or card account").selectOption({ label: "Synthetic chequing (CAD)" });
  await upload(dialog, "other-bank.csv");
  await dialog.getByRole("button", { name: "Edit columns" }).click();
  await dialog.getByLabel("Date column", { exact: true }).selectOption("0");
  await dialog.getByLabel("Description column", { exact: true }).selectOption("1");
  await dialog.getByLabel("Amount layout", { exact: true }).selectOption("split");
  await dialog.getByLabel("Money out column").selectOption("3");
  await dialog.getByLabel("Money in column").selectOption("4");
  await expect(dialog.getByLabel("First remaining row contains headers")).toBeChecked();
  await dialog.getByLabel("Name to save this layout").fill("Example Credit Union");
  await dialog.getByRole("button", { name: "Save layout", exact: true }).click();
  await expect(dialog.getByText("Saved “Example Credit Union” for CSV files with these columns.")).toBeVisible();
  await dialog.getByRole("button", { name: "Review statement" }).click();
  await expect(dialog.getByRole("table").getByText("Web Hosting Co")).toBeVisible();
  await fitViewport(page, dialog.locator(".drawer__body"));
  await dialog.getByRole("button", { name: "Import 2 transactions", exact: true }).click();
  await expect(dialog.getByText("Imported 2 transactions", { exact: true })).toBeVisible();

  await upload(dialog, "other-bank.csv");
  await expect(dialog.getByLabel("Use layout")).toHaveValue("auto");
  await expect(dialog.getByLabel("Use layout").locator("option:checked")).toHaveText("Example Credit Union");
  await dialog.getByRole("button", { name: "Review statement" }).click();
  await expect(dialog.getByText("This file was previously imported", { exact: false })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Import transactions", exact: true })).toBeDisabled();

  for (const [file, account, count] of [
    ["chequing-v1.ofx", "Synthetic chequing (CAD)", 6],
    ["card-v2.qfx", "Synthetic card (CAD)", 3],
    ["chequing.qbo", "Synthetic chequing (CAD)", 2],
  ] as const) {
    await dialog.getByLabel("Bank or card account").selectOption({ label: account });
    await upload(dialog, file);
    await dialog.getByRole("button", { name: "Review statement" }).click();
    const submit = dialog.getByRole("button", { name: `Import ${count} transactions`, exact: true });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog.getByText(`Imported ${count} transactions`, { exact: true })).toBeVisible();
  }
  await dialog.getByText("Saved CSV layouts", { exact: false }).click();
  await dialog.getByRole("button", { name: "Remove layout Example Credit Union" }).click();
  await page.getByRole("button", { name: "Remove layout", exact: true }).click();
  await expect(dialog.getByText("Removed “Example Credit Union”.")).toBeVisible();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();

  await page.goto("/app/financials?tab=transactions&intent=import-csv");
  await expect(page.getByRole("dialog", { name: "Import bank statement" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("imports charts, opening balances, Wave history and a Xero currency journal", async ({ page }) => {
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const societyId = await createWorkspace(page, "Synthetic books import");
  const valet = await readFile(fixture("boc-valet-sample.json"), "utf8");
  await page.route("https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json?*", (route) =>
    route.fulfill({ contentType: "application/json", status: 200, body: valet }),
  );

  await activate(page.getByRole("button", { name: "Import books", exact: true }));
  const dialog = page.getByRole("dialog", { name: "Import books" });
  await upload(dialog, "qbo-account-list.csv");
  await dialog.getByLabel("Source software").selectOption("quickbooks");
  await expect(dialog.getByText("Map accounts (8)")).toBeVisible();
  await fitViewport(page, dialog.locator(".drawer__body"));
  await dialog.getByRole("button", { name: "Import chart of accounts" }).click();
  await expect(dialog.getByText("Chart imported", { exact: true })).toBeVisible();

  await upload(dialog, "qbo-general-ledger.csv");
  await expect(dialog.getByLabel("Post opening balances", { exact: false })).toBeChecked();
  await dialog.getByText("Preview journal entries", { exact: false }).click();
  await expect(dialog.getByRole("region", { name: "Journal import preview" })).toBeVisible();
  await dialog.getByRole("button", { name: "Post journal entries" }).click();
  await expect(dialog.getByText("Opening balances posted", { exact: false })).toBeVisible();
  await upload(dialog, "qbo-general-ledger.csv");
  await expect(dialog.getByText("4 entries already imported", { exact: false })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Post journal entries" })).toBeDisabled();

  await upload(dialog, "wave-account-transactions.csv");
  await expect(dialog.getByLabel("Source software")).toHaveValue("wave");
  await dialog.getByRole("button", { name: "Post journal entries" }).click();
  await expect(dialog.getByText(/^Posted \d+ journal entr/)).toBeVisible();

  await upload(dialog, "xero-journal-usd.csv");
  await expect(dialog.getByLabel("Source software")).toHaveValue("");
  await dialog.getByLabel("Source software").selectOption("xero");
  await dialog.getByRole("button", { name: "Post journal entries" }).click();
  await expect(dialog.getByText("No Bank of Canada rate for USD to CAD", { exact: false })).toBeVisible();
  await dialog.getByText("Fetch exchange rates for this import", { exact: true }).click();
  await dialog.getByRole("button", { name: "Fetch Bank of Canada rates" }).click();
  await expect(dialog.getByText("Received 9 daily rates", { exact: true })).toBeVisible();
  await activate(dialog.getByRole("button", { name: "Continue import" }));
  await expect(dialog.getByText("2 lines converted", { exact: false })).toBeVisible();
  const journalCount = await page.evaluate(async (id) => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const history = await client.query("booksImport:context", { societyId: id, system: "xero" });
    return history.imports.find((entry: any) => entry.fileName === "xero-journal-usd.csv")?.entriesPosted;
  }, societyId);
  expect(journalCount).toBe(2);
  await dialog.getByRole("button", { name: "Undo xero-journal-usd.csv" }).click();
  await page.getByRole("button", { name: "Void imported entries" }).click();
  await expect(dialog.getByText("Voided 2 journal entries from xero-journal-usd.csv.")).toBeVisible();

  await page.goto("/app/financials/books-settings");
  const rates = page.getByRole("region", { name: "Exchange rates", exact: true });
  await rates.getByLabel("Rates from").fill("2026-01-08");
  await rates.getByLabel("Rates through").fill("2026-01-13");
  await activate(rates.getByRole("button", { name: "Fetch Bank of Canada rates" }));
  await expect(rates.getByText("0 added · 0 updated · 9 already saved")).toBeVisible();
  await rates.getByLabel("Rate date").fill("2026-01-10");
  await expect(rates.getByText("1 USD = 1.3950 CAD (Bank of Canada, 2026-01-09)")).toBeVisible();
  await rates.getByText("Latest saved rates", { exact: false }).click();
  await expect(rates.getByRole("table").getByText("1.4000", { exact: true })).toBeVisible();
  await fitViewport(page, rates);
  expect(errors).toEqual([]);
});
