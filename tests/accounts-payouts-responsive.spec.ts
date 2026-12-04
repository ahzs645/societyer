import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

/**
 * Financials → Accounts and Payouts on a desktop, a touch phone and a narrow
 * touch phone (playwright.accounts-payouts-responsive.config.ts). Each run
 * makes its own synthetic workspace in the local IndexedDB runtime, adds an
 * account, imports bank lines and a payouts file through the interface, and
 * checks containment, touch scrolling, drawers at 360px, tap targets,
 * wrapping of long names and amounts, and console errors along the way.
 */

const LONG_ACCOUNT = "Riverbank Community Credit Union Operating Chequing Account for Programs and Community Events";
const WAVE_ACCOUNT = "Main chequing (Wave)";
const VANCITY_COPY = "Operating chequing (bank download)";
const VANCITY_SAVINGS = "Community savings";
const CARD = "Staff Visa";
const STRIPE = "Stripe donations balance";
const PETTY = "Petty cash";
const CARD_HOLDER = "Morgan Lee-Fitzgerald";

type LocalClient = {
  mutation(name: string, args: Record<string, unknown>): Promise<unknown>;
  query(name: string, args: Record<string, unknown>): Promise<unknown>;
};
type RowStoreOp = { kind: "upsert"; table: string; row: Record<string, unknown> };
type LocalStore = { store: { rowStore: { commitBatch(ops: RowStoreOp[]): Promise<void> } } };

const isTouch = (testInfo: TestInfo) => Boolean(testInfo.project.use.hasTouch);

/** Tap on touch projects (real touch events), click with the mouse on desktop. */
async function press(target: Locator, testInfo: TestInfo) {
  await target.scrollIntoViewIfNeeded();
  if (isTouch(testInfo)) await target.tap();
  else await target.click();
}

function watchConsole(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  return errors;
}

async function freshWorkspace(page: Page, name: string): Promise<string> {
  return page.evaluate(async (name) => {
    const { localDataClient } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    const client = localDataClient as unknown as LocalClient;
    const result = (await client.mutation("society:createWorkspace", {
      name,
      jurisdictionCode: "CA-BC",
      seedDocumentPackets: false,
      isCharity: false,
      isMemberFunded: false,
    })) as { societyId: string };
    const users = (await client.query("users:list", { societyId: result.societyId })) as Array<{ _id: string; role: string }>;
    const owner = users.find((user) => user.role === "Owner");
    if (!owner) throw new Error("The new workspace has no owner");
    setStoredSocietyId(result.societyId);
    setStoredUserId(owner._id);
    return result.societyId;
  }, name);
}

/**
 * Accounts that can't be made from the interface in a local workspace: a live
 * Wave connection (Connected) and a Vancity download (Imported), written as
 * the provider refresh would write them; plus a card, a Stripe balance and
 * petty cash added the way "Add account" adds them.
 */
async function seedAccounts(page: Page, societyId: string) {
  await page.evaluate(
    async ({ societyId, names }) => {
      const { localDataClient } = await import("/src/lib/localDataClient.ts");
      const client = localDataClient as unknown as LocalClient;
      const store = (localDataClient as unknown as LocalStore).store;
      const now = new Date().toISOString();
      const id = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 12)}`;
      const waveConnection = id("financialConnections");
      const vancityConnection = id("financialConnections");
      const account = (connectionId: string, externalId: string, name: string, code: string, balanceCents: number, sourceSystem: string) => ({
        _id: id("financialAccounts"),
        _creationTime: Date.now(),
        societyId,
        connectionId,
        externalId,
        code,
        name,
        currency: "CAD",
        accountType: "bank",
        subtype: "chequing",
        balanceCents,
        isRestricted: false,
        sourceSystem,
        normalBalance: "debit",
      });
      await store.rowStore.commitBatch([
        { kind: "upsert", table: "financialConnections", row: { _id: waveConnection, _creationTime: Date.now(), societyId, provider: "wave", status: "connected", accountLabel: "Wave business", syncMode: "public_api", connectedAtISO: now, lastSyncAtISO: now, demo: false } },
        { kind: "upsert", table: "financialConnections", row: { _id: vancityConnection, _creationTime: Date.now(), societyId, provider: "vancity", status: "connected", accountLabel: "Vancity download", syncMode: "download", connectedAtISO: "2026-11-02T17:00:00.000Z", lastSyncAtISO: "2026-11-02T17:00:00.000Z", demo: false } },
        { kind: "upsert", table: "financialAccounts", row: account(waveConnection, "wave:chequing", names.wave, "1015", 842_315_55, "wave") },
        { kind: "upsert", table: "financialAccounts", row: account(vancityConnection, "vancity:operating", names.copy, "1016", 0, "vancity") },
        { kind: "upsert", table: "financialAccounts", row: account(vancityConnection, "vancity:savings", names.savings, "1017", 25_000_00, "vancity") },
      ]);
      await client.mutation("bankAccounts:createManualAccount", { societyId, name: names.card, kind: "credit", openingBalanceCents: -1_234_56, openingDate: "2026-08-01", institution: "Riverbank Credit Union", lastFour: "7730" });
      await client.mutation("bankAccounts:createManualAccount", { societyId, name: names.stripe, kind: "payments", openingBalanceCents: 4_210_00, openingDate: "2026-08-01" });
      await client.mutation("bankAccounts:createManualAccount", { societyId, name: names.petty, kind: "cash", openingBalanceCents: 150_00, openingDate: "2026-08-01" });
    },
    { societyId, names: { wave: WAVE_ACCOUNT, copy: VANCITY_COPY, savings: VANCITY_SAVINGS, card: CARD, stripe: STRIPE, petty: PETTY } },
  );
}

/** 62 bank lines (more than one 50-line page), with contributor e-transfers the payouts file matches. */
function bankCsv(): string {
  const lines = ["Date,Description,Amount"];
  const payouts: Array<[string, string, string]> = [
    ["2026-10-15", "INTERAC E-TRANSFER TO JORDAN AVERY", "-150.00"],
    ["2026-10-16", "INTERAC E-TRANSFER TO PRIYA RAMAN", "-220.00"],
    ["2026-10-17", "INTERAC E-TRANSFER TO TAYLOR NGUYEN-BRISEBOIS", "-1,180.00"],
    ["2026-10-20", "INTERAC E-TRANSFER TO SAM OKAFOR", "-125.00"],
    ["2026-10-22", "ONLINE BANKING PAYMENT 88812", "-300.00"],
  ];
  for (const [date, description, amount] of payouts) lines.push(`${date},"${description}","${amount}"`);
  for (let index = 0; index < 57; index++) {
    const day = String((index % 27) + 1).padStart(2, "0");
    const month = ["08", "09", "10", "11"][index % 4];
    const description =
      index === 3
        ? "PREAUTHORIZED DEBIT RIVERBANK COMMUNITY HALL RENTAL DEPOSIT FOR THE WINTER FESTIVAL AND VOLUNTEER APPRECIATION EVENING"
        : index % 2
          ? `Donation deposit ${index}`
          : `Supplies purchase ${index}`;
    const amount = index % 2 ? (1_000 + index * 37.15).toFixed(2) : (-(45 + index * 3.5)).toFixed(2);
    lines.push(`2026-${month}-${day},"${description}",${amount}`);
  }
  return `${lines.join("\n")}\n`;
}

/** What a contributor-payments app exports: four sure matches, a combination, an amount-only guess and two problems. */
function payoutsCsv(): string {
  return [
    "ID,Payee,Email,Amount,Description,Issue,Date,Status,Paid on,Reference",
    "A-101,Jordan Avery,jordan@example.org,150.00,Feature article: Riverbank's century of community banking,Fall 2026,2026-10-01,approved,,",
    "A-102,Priya Raman,priya@example.org,220.00,Photo essay: The winter festival,Fall 2026,2026-10-02,approved,,",
    "A-103,Taylor Nguyen-Brisebois,taylor@example.org,1180.00,Investigative series (three parts) on regional housing co-operatives and their boards,Fall 2026,2026-10-03,approved,,",
    "A-104,Sam Okafor,sam@example.org,80.00,Column: Volunteer notes,Fall 2026,2026-10-04,approved,,",
    "A-105,Sam Okafor,sam@example.org,45.00,Illustration: Cover sketch,Fall 2026,2026-10-04,approved,,",
    "A-106,Lee Chen,lee@example.org,300.00,Translation of the annual report,Fall 2026,2026-10-05,approved,,",
    "A-107,Alex Morgan,alex@example.org,90.00,Copy editing,Fall 2026,2026-10-06,paid,2026-10-10,",
    "A-108,Robin Delacroix-Whitfield,robin@example.org,75.00,Poem: Harbour lights,Summer 2026,2026-07-01,approved,,",
    ",Unnamed row,,,,,,,,",
  ].join("\n");
}

/* ------------------------------------------------------------- assertions */

type Overflow = { viewport: number; documentWidth: number; bodyWidth: number; offenders: unknown[]; surfaces: Array<{ label: string; client: number; scroll: number }> };

/**
 * No horizontal page overflow: the document, the body and every page, card,
 * drawer and drawer body stay within their own width, and nothing in them
 * pokes past the viewport unless a scroll container holds it.
 */
async function assertContained(page: Page, testInfo: TestInfo, stage: string) {
  const result: Overflow = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const clipsOrScrolls = (element: HTMLElement) => /auto|scroll|hidden|clip/.test(getComputedStyle(element).overflowX);
    const offenders = [...document.querySelectorAll<HTMLElement>("#main-content *, [role=dialog] *")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height || (box.right <= viewport + 1 && box.left >= -1)) return false;
        for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) if (clipsOrScrolls(parent) && parent.getBoundingClientRect().right <= viewport + 1) return false;
        return true;
      })
      .slice(0, 12)
      .map((element) => ({ tag: element.tagName, class: String(element.className).slice(0, 120), text: element.textContent?.trim().slice(0, 80), left: Math.round(element.getBoundingClientRect().left), right: Math.round(element.getBoundingClientRect().right) }));
    const surfaces = [...document.querySelectorAll<HTMLElement>(".page, .page > .card, .card__body, .drawer, .inspector-panel, .drawer__body, .drawer__footer, .modal")]
      .filter((element) => element.clientWidth > 0)
      .map((element) => ({ label: String(element.className).slice(0, 80), client: element.clientWidth, scroll: element.scrollWidth }));
    return { viewport, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth, offenders, surfaces };
  });
  await testInfo.attach(`${stage}-containment`, { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  expect(result.documentWidth, `${stage}: document width ${JSON.stringify(result.offenders)}`).toBeLessThanOrEqual(result.viewport + 1);
  expect(result.bodyWidth, `${stage}: body width`).toBeLessThanOrEqual(result.viewport + 1);
  expect(result.offenders, `${stage}: elements past the viewport`).toEqual([]);
  for (const surface of result.surfaces) expect(surface.scroll, `${stage}: ${surface.label} overflows itself`).toBeLessThanOrEqual(surface.client + 1);
}

/**
 * Long text is wrapped or ellipsized, never cut off: no text element is wider
 * than a box that hides its overflow without an ellipsis, and none sticks out
 * of a clipping ancestor.
 */
async function assertNoClippedText(scope: Locator, stage: string) {
  const clipped = await scope.evaluate((root) => {
    const found: Array<{ text: string; class: string; why: string }> = [];
    const hasText = (element: Element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
    for (const element of [root, ...root.querySelectorAll<HTMLElement>("*")] as HTMLElement[]) {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || !hasText(element)) continue;
      const style = getComputedStyle(element);
      const describe = (why: string) => found.push({ text: element.textContent?.trim().slice(0, 80) ?? "", class: String(element.className).slice(0, 80), why });
      if (/hidden|clip/.test(style.overflowX) && element.scrollWidth > element.clientWidth + 1 && style.textOverflow !== "ellipsis") {
        describe(`cut off: ${element.scrollWidth} in ${element.clientWidth}`);
        continue;
      }
      for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const parentStyle = getComputedStyle(parent);
        // A scroll surface (a tab strip, a table) shows the rest when you swipe it.
        if (/auto|scroll/.test(parentStyle.overflowX)) break;
        if (!/hidden|clip/.test(parentStyle.overflowX)) continue;
        if (parentStyle.textOverflow === "ellipsis") break;
        const outer = parent.getBoundingClientRect();
        if (box.right > outer.right + 1 || box.left < outer.left - 1) describe(`sticks out of ${String(parent.className).slice(0, 60)}`);
        break;
      }
    }
    return found.slice(0, 12);
  });
  expect(clipped, `${stage}: clipped text`).toEqual([]);
}

/**
 * Every control in scope that is on screen can be tapped across at least
 * 40 × 40px on a coarse pointer. The app keeps 32–36px boxes and grows their
 * hit areas with ::after, so this measures what a tap actually lands on:
 * from the control's centre, how far up, down, left and right the browser's
 * hit test still returns the control.
 */
async function assertTapTargets(scope: Locator, testInfo: TestInfo, stage: string) {
  if (!isTouch(testInfo)) return;
  const small = await scope.evaluate((root) => {
    const selector = "button, a.btn, a.btn-action, a.link-button, [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=switch], .select-trigger, input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]), textarea, summary";
    const width = document.documentElement.clientWidth, height = window.innerHeight;
    const owns = (element: Element, x: number, y: number) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const at = document.elementFromPoint(x, y);
      if (!at) return false;
      if (at === element || element.contains(at)) return true;
      // A field's label is part of what you tap: it focuses or toggles the field.
      const labels = [element.closest("label"), ...("labels" in element && element.labels instanceof NodeList ? [...element.labels] : [])];
      return labels.some((label) => Boolean(label && label.contains(at)));
    };
    const blockers: string[] = [];
    const reach = (element: Element, x: number, y: number, dx: number, dy: number) => {
      let distance = 0;
      while (distance < 40 && owns(element, x + dx * (distance + 1), y + dy * (distance + 1))) distance += 1;
      const next = document.elementFromPoint(x + dx * (distance + 1), y + dy * (distance + 1));
      blockers.push(`${dx},${dy}: ${distance}px then ${next ? `${next.tagName}.${String(next.className).slice(0, 40)}` : "edge"}`);
      return distance;
    };
    const found: Array<{ name: string; class: string; hitWidth: number; hitHeight: number; edges: string[] }> = [];
    for (const element of root.querySelectorAll<HTMLElement>(selector)) {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(element).visibility === "hidden") continue;
      if (element.matches(":disabled")) continue;
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      // Off screen or under something else: reachability is checked separately.
      if (!owns(element, x, y)) continue;
      blockers.length = 0;
      let hitHeight = reach(element, x, y, 0, -1) + reach(element, x, y, 0, 1) + 1;
      // Text fields are 36px on touch with their label right above (a few px
      // apart); tapping the label focuses the field, so the two count together.
      if ("labels" in element && element.labels instanceof NodeList) {
        for (const label of element.labels) {
          const outer = label.getBoundingClientRect();
          if (outer.height && box.top - outer.bottom <= 8 && box.top >= outer.bottom - 1) hitHeight = Math.max(hitHeight, Math.round(box.bottom - outer.top));
        }
      }
      const hitWidth = reach(element, x, y, -1, 0) + reach(element, x, y, 1, 0) + 1;
      if (hitHeight < 40 || hitWidth < 40) found.push({ name: (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 50), class: String(element.className).slice(0, 80), hitWidth, hitHeight, edges: [...blockers] });
    }
    return found.slice(0, 15);
  });
  expect(small, `${stage}: tap targets under 40px`).toEqual([]);
}

/** The element is on screen and is what a tap at its centre lands on (once any slide-in has settled). */
async function assertReachable(page: Page, target: Locator, stage: string, { scroll = false } = {}) {
  await expect(target, stage).toBeVisible();
  // Content inside a scrolling body may be scrolled to; a header or footer must already be on screen.
  if (scroll) await target.scrollIntoViewIfNeeded();
  const viewport = page.viewportSize();
  await expect(async () => {
    const box = await target.boundingBox();
    expect(box, `${stage}: has a box`).not.toBeNull();
    if (!box || !viewport) return;
    expect(box.x, `${stage}: left edge on screen`).toBeGreaterThanOrEqual(-1);
    expect(box.y, `${stage}: top edge on screen`).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width, `${stage}: right edge on screen`).toBeLessThanOrEqual(viewport.width + 1);
    expect(box.y + box.height, `${stage}: bottom edge on screen`).toBeLessThanOrEqual(viewport.height + 1);
    const hit = await target.evaluate((element, point) => {
      const at = document.elementFromPoint(point.x, point.y);
      if (!at) return "nothing";
      return at === element || element.contains(at) ? "itself" : `${at.tagName}.${String(at.className).slice(0, 60)}`;
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    expect(hit, `${stage}: a tap at its centre lands on it`).toBe("itself");
  }).toPass({ timeout: 5_000 });
}
/**
 * A drawer at phone width: its title, close button and every footer action
 * are on screen and tappable, and nothing in it overflows sideways.
 */
async function assertDrawerUsable(page: Page, dialog: Locator, testInfo: TestInfo, stage: string) {
  await expect(dialog).toBeVisible();
  await assertReachable(page, dialog.locator(".drawer__title, .drawer__head [id]").first(), `${stage} title`);
  await assertReachable(page, dialog.getByRole("button", { name: "Close drawer", exact: true }), `${stage} close`);
  const footerButtons = dialog.locator(".drawer__footer").locator("button:visible, a:visible");
  const count = await footerButtons.count();
  for (let index = 0; index < count; index++) await assertReachable(page, footerButtons.nth(index), `${stage} footer action ${index + 1}`);
  await assertContained(page, testInfo, stage);
  await assertTapTargets(dialog, testInfo, stage);
  await expect(async () => assertNoClippedText(dialog, stage)).toPass({ timeout: 3000 });
  if (!isTouch(testInfo)) {
    // A desktop side panel stays a side panel: not stretched across the page.
    const box = await dialog.boundingBox();
    expect(box && box.width, `${stage}: desktop panel width`).toBeLessThanOrEqual(760);
  }
}

/**
 * One horizontal scroll surface: the table's scroll container is the only
 * element between the table and the page that scrolls sideways, and a real
 * touch swipe (not scrollLeft) brings the last column fully into view.
 */
async function assertOneScrollSurface(page: Page, table: Locator, testInfo: TestInfo, stage: string) {
  const surfaces = await table.evaluate((element) => {
    const list: Array<{ class: string; scrolls: boolean }> = [];
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const overflowX = getComputedStyle(parent).overflowX;
      if (/auto|scroll/.test(overflowX)) list.push({ class: String(parent.className).slice(0, 80), scrolls: parent.scrollWidth > parent.clientWidth + 1 });
    }
    return list;
  });
  const scrolling = surfaces.filter((surface) => surface.scrolls);
  expect(scrolling.length, `${stage}: sideways scroll surfaces ${JSON.stringify(surfaces)}`).toBeLessThanOrEqual(1);
  if (!scrolling.length) return;
  const wrapper = table.locator("xpath=..");
  if (!isTouch(testInfo)) return;
  await expect(async () => wrapper.scrollIntoViewIfNeeded({ timeout: 1000 })).toPass({ timeout: 5000 });
  await wrapper.evaluate((element) => { element.scrollLeft = 0; });
  const session = await page.context().newCDPSession(page);
  try {
    for (let attempt = 0; attempt < 10; attempt++) {
      const remaining = await wrapper.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft);
      if (remaining <= 2) break;
      const rect = await wrapper.boundingBox();
      if (!rect) throw new Error(`${stage}: missing table viewport`);
      const start = rect.x + rect.width - 24, end = rect.x + 24, y = rect.y + Math.min(60, rect.height / 2);
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start, y, id: 1 }] });
      for (let step = 1; step <= 8; step++) await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start + ((end - start) * step) / 8, y, id: 1 }] });
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
  } finally {
    await session.detach();
  }
  await expect.poll(() => wrapper.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft), { message: `${stage}: a touch swipe reaches the last column` }).toBeLessThanOrEqual(2);
  const bounds = await wrapper.boundingBox();
  const last = await table.locator("thead th").last().boundingBox();
  expect(bounds && last && last.x + last.width <= bounds.x + bounds.width + 2, `${stage}: last column in view`).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${stage}: the page itself did not pan`).toBeLessThanOrEqual(1);
  await wrapper.screenshot({ path: testInfo.outputPath(`${stage}-last-column.png`) });
  await wrapper.evaluate((element) => { element.scrollLeft = 0; });
}

/**
 * A screenshot of everything on the page. The app scrolls inside `.page` (and
 * drawer bodies), not the window, so the viewport is made as tall as that
 * content for the picture and then put back.
 */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const viewport = page.viewportSize();
  const extra = await page.evaluate(() => {
    const scrollers = [...document.querySelectorAll<HTMLElement>(".page, .drawer__body, .inspector-panel__body")];
    return Math.max(0, ...scrollers.map((element) => element.scrollHeight - element.clientHeight));
  });
  if (viewport && extra > 0) await page.setViewportSize({ width: viewport.width, height: Math.min(viewport.height + extra, 6000) });
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  if (viewport && extra > 0) await page.setViewportSize(viewport);
}

async function checkPage(page: Page, testInfo: TestInfo, stage: string) {
  await assertContained(page, testInfo, stage);
  await assertTapTargets(page.locator("#main-content"), testInfo, stage);
  await assertNoClippedText(page.locator("#main-content"), stage);
  await shot(page, testInfo, stage);
}

/* ----------------------------------------------------------- accounts */

/** An account's row on wide screens, its card on phones. */
function accountRecord(page: Page, name: string) {
  return page.locator(".record-table__row, .record-cards__item").filter({ hasText: name }).first();
}

/** Open an account's "…" menu (inline kebab, pinned row actions, or the phone card's button) and choose an item. */
async function accountMenu(page: Page, testInfo: TestInfo, name: string, item: string | RegExp) {
  const record = accountRecord(page, name);
  await expect(record).toBeVisible();
  const trigger = record.getByRole("button", { name: /^(Row actions for |Actions for |More actions)/ }).first();
  await press(trigger, testInfo);
  const menuItem = page.getByRole("menuitem", { name: item });
  await assertTapTargets(page.getByRole("menu"), testInfo, `menu for ${name}`);
  await press(menuItem, testInfo);
}

test("group bank accounts and cards, then archive and restore an account", async ({ page }, testInfo) => {
  const errors = watchConsole(page);
  const names = ["TD Bank BIA", "TD Bank CPP", "TD Visa"];
  await page.goto("/app/financials/accounts");
  await expect(page.getByRole("heading", { name: "Accounts", exact: true })).toBeVisible();
  const societyId = await freshWorkspace(page, `Account groups ${testInfo.project.name}`);
  await seedAccounts(page, societyId);
  await page.evaluate(async ({ societyId, names }) => {
    const { localDataClient } = await import("/src/lib/localDataClient.ts");
    const client = localDataClient as unknown as LocalClient;
    for (const [index, name] of names.entries()) {
      await client.mutation("bankAccounts:createManualAccount", {
        societyId, name, kind: index === 2 ? "credit" : "bank", openingBalanceCents: 50_00, openingDate: "2026-08-01",
      });
    }
  }, { societyId, names });
  await page.reload();
  const first = accountRecord(page, names[0]);
  const last = accountRecord(page, names[2]);
  const bulk = page.getByRole("region", { name: "Bulk actions" });
  const search = page.getByRole("textbox", { name: "Search accounts" });

  if (isTouch(testInfo)) {
    await press(page.getByRole("button", { name: /^View options/ }), testInfo);
    await press(page.getByRole("button", { name: "Select records", exact: true }), testInfo);
    for (const name of names) await press(accountRecord(page, name).getByRole("checkbox", { name: `Select ${name}` }), testInfo);
  } else {
    // The anchor moves when unrelated rows are filtered out after the initial click.
    await first.getByRole("checkbox").click();
    await search.fill("TD");
    await expect(accountRecord(page, WAVE_ACCOUNT)).toBeHidden();
    await last.getByRole("checkbox").click({ modifiers: ["Shift"] });
    await expect(bulk).toContainText("3 selected");
    await bulk.getByRole("button", { name: "Clear selection" }).click();

    // Shift-clicking the identifier extends the range even after a sort.
    await first.getByRole("checkbox").click();
    const sort = page.getByRole("button", { name: /^Account(?: Sorted (?:ascending|descending))?$/ });
    await sort.click();
    await sort.click();
    await last.getByText(names[2], { exact: true }).click({ modifiers: ["Shift"] });
    await expect(page.getByRole("dialog", { name: new RegExp(`^Account ${names[2]}\\b`) })).toBeHidden();
  }
  await expect(bulk).toContainText("3 selected");
  await press(bulk.getByRole("button", { name: "Group accounts", exact: true }), testInfo);
  const groupDialog = page.getByRole("dialog", { name: "Group accounts", exact: true });
  for (const name of names) await expect(groupDialog).toContainText(name);
  await groupDialog.getByLabel("Group name").fill("TD accounts");
  await press(groupDialog.getByRole("button", { name: "Save group", exact: true }), testInfo);
  await expect(groupDialog).toBeHidden();
  const group = page.getByRole("button", { name: /^(Collapse )?TD accounts(?:\s*3)?$/ });
  await expect(group).toBeVisible();
  await press(group, testInfo);
  await expect(last).toBeHidden();
  await press(page.getByRole("button", { name: /^(Expand )?TD accounts(?:\s*3)?$/ }), testInfo);

  await page.reload();
  await expect(group).toBeVisible();
  await press(last.getByText(names[2], { exact: true }), testInfo);
  // The account opens on the shared record panel ("Account TD Visa Manual"); Archive sits in its "…" menu.
  const accountDetails = page.getByRole("dialog", { name: new RegExp(`^Account ${names[2]}\\b`) });
  await expect(accountDetails).toContainText("TD accounts");
  await press(accountDetails.getByRole("button", { name: `More actions for ${names[2]}`, exact: true }), testInfo);
  await press(page.getByRole("menuitem", { name: "Archive account…", exact: true }), testInfo);
  const archive = page.getByRole("dialog", { name: `Archive ${names[2]}?`, exact: true });
  await press(archive.getByRole("button", { name: "Archive", exact: true }), testInfo);
  await expect(accountDetails.getByText("Archived on")).toBeVisible();
  await press(accountDetails.getByRole("button", { name: "Close drawer" }), testInfo);
  await expect(last).toBeHidden();

  const tabs = page.getByRole("tablist", { name: "Account types" });
  await press(tabs.getByRole("tab", { name: /^Archived/ }), testInfo);
  await press(last.getByText(names[2], { exact: true }), testInfo);
  await press(accountDetails.getByRole("button", { name: "Restore account", exact: true }), testInfo);
  await expect(accountDetails.getByText("Archived on")).toBeHidden();
  await press(accountDetails.getByRole("button", { name: "Close drawer" }), testInfo);
  await press(tabs.getByRole("tab", { name: /^All/ }), testInfo);
  await expect(last).toBeVisible();
  await expect(last).toContainText("$50.00");
  expect(errors).toEqual([]);
});

test("accounts and payouts: import a bank statement and review payout matches", async ({ page }, testInfo) => {
  page.setDefaultTimeout(30_000);
  const errors = watchConsole(page);
  const stage = (name: string) => `accounts-${name}`;

  await page.goto("/app/financials/accounts");
  await expect(page.getByRole("heading", { name: "Accounts", exact: true })).toBeVisible();
  const societyId = await freshWorkspace(page, `Accounts responsive ${testInfo.project.name}`);
  await seedAccounts(page, societyId);
  await page.reload();
  await expect(accountRecord(page, WAVE_ACCOUNT)).toBeVisible();
  await checkPage(page, testInfo, stage("seeded"));

  // Status badges say what keeps each account up to date.
  await expect(accountRecord(page, WAVE_ACCOUNT)).toContainText("Connected");
  await expect(accountRecord(page, VANCITY_COPY)).toContainText("Imported");
  await expect(accountRecord(page, PETTY)).toContainText("Manual");

  // Add an account with a long name and a large balance, by touch on phones.
  await press(page.getByRole("button", { name: "Add account", exact: true }).first(), testInfo);
  let dialog = page.getByRole("dialog", { name: "Add account", exact: true });
  await dialog.getByLabel("Account name", { exact: true }).fill(LONG_ACCOUNT);
  await dialog.getByLabel("Institution", { exact: true }).fill("Riverbank Community Credit Union");
  await dialog.getByLabel("Last four digits", { exact: true }).fill("4821");
  await dialog.getByLabel("Opening balance", { exact: true }).fill("1234567.89");
  await assertDrawerUsable(page, dialog, testInfo, stage("add-drawer"));
  await shot(page, testInfo, stage("add-drawer"));
  await press(dialog.locator(".drawer__footer").getByRole("button", { name: "Add account", exact: true }), testInfo);
  await expect(dialog).toBeHidden();

  // The new account opens in the side panel.
  dialog = page.getByRole("dialog", { name: LONG_ACCOUNT, exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("$1,234,567.89");
  await expect(dialog).toContainText("No transactions in this account yet.");
  await assertDrawerUsable(page, dialog, testInfo, stage("detail-empty"));
  await press(dialog.getByRole("button", { name: "Close drawer", exact: true }), testInfo);
  await expect(dialog).toBeHidden();

  // Import 62 bank lines into it from a CSV file.
  await accountMenu(page, testInfo, LONG_ACCOUNT, "Import statement");
  dialog = page.getByRole("dialog", { name: `Import statement into ${LONG_ACCOUNT}`, exact: true });
  await dialog.locator("input[type=file]").setInputFiles({ name: "riverbank-statement.csv", mimeType: "text/csv", buffer: Buffer.from(bankCsv()) });
  await press(dialog.getByRole("button", { name: "Review statement", exact: true }), testInfo);
  const importTransactions = dialog.getByRole("button", { name: "Import 62 transactions", exact: true });
  await expect(importTransactions).toBeEnabled();
  await assertDrawerUsable(page, dialog, testInfo, stage("csv-drawer"));
  await shot(page, testInfo, stage("csv-drawer"));
  await press(importTransactions, testInfo);
  await expect(dialog.getByText("Imported 62 transactions", { exact: true })).toBeVisible();
  await press(dialog.getByRole("button", { name: "Done", exact: true }), testInfo);
  await expect(dialog).toBeHidden();
  await expect(accountRecord(page, LONG_ACCOUNT)).toContainText("62 transactions");

  // The side panel pages through the lines, 50 at a time.
  await press(accountRecord(page, LONG_ACCOUNT).getByText(LONG_ACCOUNT).first(), testInfo);
  dialog = page.getByRole("dialog", { name: LONG_ACCOUNT, exact: true });
  await expect(dialog).toContainText("62 transactions");
  await expect(dialog).toContainText("1–50 of 62");
  await expect(dialog.locator(".bank-account-detail__lines li")).toHaveCount(50);
  await assertDrawerUsable(page, dialog, testInfo, stage("detail-page-1"));
  await shot(page, testInfo, stage("detail-page-1"));
  await press(dialog.getByRole("button", { name: "Older transactions", exact: true }), testInfo);
  await expect(dialog).toContainText("51–62 of 62");
  await expect(dialog.locator(".bank-account-detail__lines li")).toHaveCount(12);
  await assertReachable(page, dialog.getByRole("button", { name: "Newer transactions", exact: true }), stage("pager newer"), { scroll: true });
  await press(dialog.getByRole("button", { name: "Newer transactions", exact: true }), testInfo);
  await expect(dialog).toContainText("1–50 of 62");
  await press(dialog.getByRole("button", { name: "Close drawer", exact: true }), testInfo);
  await expect(dialog).toBeHidden();

  // Tabs split accounts by what they are.
  const tabs = page.getByRole("tablist", { name: "Account types" });
  await press(tabs.getByRole("tab", { name: /^Credit cards/ }), testInfo);
  await expect(accountRecord(page, CARD)).toBeVisible();
  await expect(accountRecord(page, WAVE_ACCOUNT)).toBeHidden();
  await checkPage(page, testInfo, stage("tab-credit"));
  await press(tabs.getByRole("tab", { name: /^Payments/ }), testInfo);
  await expect(accountRecord(page, STRIPE)).toBeVisible();
  await expect(accountRecord(page, CARD)).toBeHidden();
  await press(tabs.getByRole("tab", { name: /^Bank and cash/ }), testInfo);
  await expect(accountRecord(page, PETTY)).toBeVisible();
  await expect(accountRecord(page, WAVE_ACCOUNT)).toBeVisible();
  await expect(accountRecord(page, STRIPE)).toBeHidden();
  await press(tabs.getByRole("tab", { name: /^All/ }), testInfo);
  await expect(accountRecord(page, STRIPE)).toBeVisible();

  await accountMenu(page, testInfo, VANCITY_SAVINGS, /Group under another account/);
  dialog = page.getByRole("dialog", { name: `Group ${VANCITY_SAVINGS}` });
  await expect(page.locator(".toast--success").first()).toBeHidden();
  await assertDrawerUsable(page, dialog, testInfo, stage("group-drawer"));
  await press(dialog.getByRole("button", { name: "Show under" }), testInfo);
  await press(page.getByRole("option").filter({ hasText: WAVE_ACCOUNT }), testInfo);
  await press(dialog.getByRole("button", { name: "Save", exact: true }), testInfo);
  await expect(dialog).toBeHidden();
  await expect(accountRecord(page, VANCITY_SAVINGS)).toContainText(WAVE_ACCOUNT);

  await accountMenu(page, testInfo, CARD, /Mark as a personal card/);
  dialog = page.getByRole("dialog", { name: "Mark as a personal card" });
  await dialog.getByPlaceholder("Whose card is it?").fill(CARD_HOLDER);
  await press(dialog.getByRole("button", { name: "Save", exact: true }), testInfo);
  await expect(accountRecord(page, CARD)).toContainText(`Personal, owed to ${CARD_HOLDER}`);

  await accountMenu(page, testInfo, VANCITY_COPY, /Merge into another account/);
  dialog = page.getByRole("dialog", { name: `Merge ${VANCITY_COPY}` });
  await expect(page.locator(".toast--success").first()).toBeHidden();
  await assertDrawerUsable(page, dialog, testInfo, stage("merge-drawer"));
  await press(dialog.getByRole("button", { name: "Keep this account" }), testInfo);
  await press(page.getByRole("option").filter({ hasText: WAVE_ACCOUNT }), testInfo);
  await press(dialog.getByText(/are the same real account/), testInfo);
  await expect(dialog.getByRole("checkbox", { name: /same real account/ })).toBeChecked();
  await press(dialog.getByRole("button", { name: "Merge", exact: true }), testInfo);
  await expect(dialog).toBeHidden();
  dialog = page.getByRole("dialog", { name: WAVE_ACCOUNT, exact: true });
  await press(dialog.getByRole("region", { name: "Merged into this account" }).getByRole("button", { name: "Undo", exact: true }), testInfo);
  await press(page.getByRole("dialog", { name: /^Undo merging/ }).getByRole("button", { name: "Undo merge", exact: true }), testInfo);
  await press(dialog.getByRole("button", { name: "Close drawer", exact: true }), testInfo);
  await expect(accountRecord(page, VANCITY_COPY)).toBeVisible();

  await page.goto("/app/payouts");
  await expect(page.getByRole("heading", { name: "Payouts", exact: true })).toBeVisible();
  await press(page.getByRole("button", { name: "Add a source" }), testInfo);
  const sources = page.locator(".payout-sources");
  await press(sources.locator(".select-trigger"), testInfo);
  await press(page.getByRole("option", { name: /spreadsheet|generic/i }), testInfo);
  const sourceName = "Riverbank contributor payments and reimbursements register";
  await sources.getByLabel("Name", { exact: true }).fill(sourceName);
  await press(sources.getByRole("button", { name: "Add source", exact: true }), testInfo);
  const createdSource = sources.getByText(sourceName, { exact: true });
  const sourceError = page.locator(".toast--error");
  await expect(createdSource.or(sourceError)).toBeVisible();
  expect(await sourceError.allTextContents()).toEqual([]);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    press(sources.getByRole("button", { name: "Import file", exact: true }), testInfo),
  ]);
  await chooser.setFiles({ name: "riverbank-contributor-payouts.csv", mimeType: "text/csv", buffer: Buffer.from(payoutsCsv()) });
  await expect(sources).toContainText("8 items found");
  await checkPage(page, testInfo, "payouts-preview");
  await press(sources.getByRole("button", { name: "Import 8 items", exact: true }), testInfo);

  const match = page.locator(".payout-match").filter({ hasText: "Jordan Avery" });
  await expect(match).toContainText("$150.00");
  await checkPage(page, testInfo, "payouts-matches");
  await press(match.getByRole("button", { name: "Confirm", exact: true }), testInfo);
  await expect(match).toHaveCount(0);

  const payoutTabs = page.getByRole("tablist", { name: "Payout views" });
  await press(payoutTabs.getByRole("tab", { name: /^Problems/ }), testInfo);
  await expect(page.getByRole("cell", { name: "Alex Morgan" })).toBeVisible();
  await checkPage(page, testInfo, "payouts-problems");
  await press(payoutTabs.getByRole("tab", { name: /^By person/ }), testInfo);
  const people = page.getByRole("table");
  await expect(people.getByRole("cell", { name: "Taylor Nguyen-Brisebois" })).toBeVisible();
  await checkPage(page, testInfo, "payouts-by-person");
  await assertOneScrollSurface(page, people, testInfo, "payouts-by-person");
  await press(payoutTabs.getByRole("tab", { name: /^Linked/ }), testInfo);
  const linked = page.getByRole("row").filter({ hasText: "Jordan Avery" });
  await expect(linked).toContainText("$150.00");
  await assertOneScrollSurface(page, page.getByRole("table"), testInfo, "payouts-linked");
  await press(linked.getByRole("button", { name: "Undo this link" }), testInfo);
  await expect(linked).toHaveCount(0);
  expect(errors).toEqual([]);
});
