/**
 * Shared-UI polish gate (WP-A): French catalogue parity, translated navigation,
 * pluralisation, and the shared floating-layer outside-click selector.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import en from "../src/i18n/locales/en.json";
import fr from "../src/i18n/locales/fr.json";
import { ROUTE_IDENTITY, routeLabelForOrganization } from "../src/lib/routeIdentity";
import { pluralize } from "../src/lib/format";
import { FLOATING_LAYER_SELECTOR } from "../src/lib/floatingLayer";
import { NAV_ITEM_LABEL_KEYS, translateNavLabel } from "../src/i18n/navLabels";
import { formatDocumentTitle } from "../src/lib/documentTitle";
import { openableExternalUrl } from "../src/lib/externalUrl";
import { parseTypedDate } from "../src/lib/typedDate";
import { userDisplayName } from "../shared/functions/users";
import { MODULE_DEFINITIONS } from "../src/lib/modules";
import { newSocietyOwnerFields } from "../shared/functions/society";
import { formatIcsWhen, MAX_ICS_OCCURRENCES, parseIcs } from "../shared/icsCalendar";

type Catalog = { [key: string]: string | Catalog };
function flatten(catalog: Catalog, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value === "string") out.set(prefix + key, value);
    else for (const [k, v] of flatten(value, `${prefix}${key}.`)) out.set(k, v);
  }
  return out;
}
const enKeys = flatten(en as Catalog);
const frKeys = flatten(fr as Catalog);
assert.deepEqual([...enKeys.keys()].filter((key) => !frKeys.has(key)), [], "every English key needs a French translation");
assert.deepEqual([...frKeys.keys()].filter((key) => !enKeys.has(key)), [], "French keys must exist in English");
for (const [key, value] of frKeys) assert.ok(value.trim(), `fr ${key} is empty`);
for (const [key, value] of enKeys) {
  const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort().join(",");
  assert.equal(placeholders(frKeys.get(key)!), placeholders(value), `fr ${key} must keep the same {{placeholders}}`);
}

// Every sidebar/palette route label resolves to a catalogue key.
const mapped = new Map(Object.entries(NAV_ITEM_LABEL_KEYS));
const labels = new Set<string>();
for (const identity of Object.values(ROUTE_IDENTITY) as Array<{ label: string; labelByEntityKind?: Record<string, string>; labelOutsideBc?: string; labelForBcCompany?: string }>) {
  labels.add(identity.label);
  for (const label of Object.values(identity.labelByEntityKind ?? {})) labels.add(label);
  if (identity.labelOutsideBc) labels.add(identity.labelOutsideBc);
  if (identity.labelForBcCompany) labels.add(identity.labelForBcCompany);
}
// A BC company's articles replace by-laws; federal and Ontario corporations have by-laws.
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/bylaws-history"], { entityType: "society", jurisdictionCode: "CA-BC" }), "Bylaws history");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/bylaws-history"], { entityType: "corporation__business_", jurisdictionCode: "CA-BC" }), "Articles history");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/bylaws-history"], { entityType: "corporation__business_", jurisdictionCode: "CA-FED-CBCA" }), "By-laws history");
// BC PIPA applies to every organization (s. 3(1)), so BC-home workspaces keep the
// PIPA labels by default; recorded federal-work facts or non-BC homes are neutral.
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/privacy"], { entityType: "society", jurisdictionCode: "CA-BC" }), "Privacy (PIPA)");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/privacy"], { entityType: "corporation__business_", jurisdictionCode: "CA-BC", actFormedUnder: "business_corporations_act" }), "Privacy (PIPA)");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/pipa-training"], { entityType: "society", jurisdictionCode: "CA-BC" }), "PIPA training");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/privacy"], { entityType: "society", jurisdictionCode: "CA-BC", privacyFederalWork: "yes" } as any), "Privacy", "a recorded federal work displaces the BC PIPA presumption");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/pipa-training"], { entityType: "corporation__business_", jurisdictionCode: "CA-BC", actFormedUnder: "business_corporations_act", privacyFederalWork: "yes" } as any), "Privacy training");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/privacy"], { entityType: "corporation__business_", jurisdictionCode: "CA-FED-CBCA", actFormedUnder: "canada_business_corporations_act" }), "Privacy");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/privacy"], { entityType: "corporation__business_", jurisdictionCode: "CA-ON-OBCA" }), "Privacy");
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/rights-ledger"], { entityType: "corporation__business_", jurisdictionCode: "CA-FED-CBCA" }), "Share register");
// The sidebar builds its own nav items from ROUTE_IDENTITY; dropping privacyMode
// there silently reverts every privacy label to the neutral default.
assert.match(readFileSync("src/components/Layout.internal.tsx", "utf8"), /privacyMode: id\.privacyMode/, "sidebar nav items keep privacyMode");
// While the workspace loads no law is named.
assert.equal(routeLabelForOrganization(ROUTE_IDENTITY["/app/privacy"], null), "Privacy");
const untranslated = [...labels].filter((label) => !mapped.has(label));
assert.deepEqual(untranslated, [], "navigation labels without a translation key");
for (const [label, key] of mapped) {
  assert.ok(enKeys.has(key), `${label} maps to missing key ${key}`);
  assert.ok(frKeys.has(key), `${label} maps to ${key}, missing in French`);
}
for (const group of ["workspace", "people", "work", "meetings", "records", "compliance", "finance", "workflows", "advanced", "administration"]) {
  assert.ok(frKeys.has(`nav.${group}`), `sidebar group ${group} needs nav.${group}`);
}

assert.equal(pluralize(1, "record"), "1 record");
assert.equal(pluralize(0, "record"), "0 records");
assert.equal(pluralize(2, "comment"), "2 comments");
assert.equal(pluralize(1, "policy", "policies"), "1 policy");
assert.equal(pluralize(1200, "record"), "1,200 records");

for (const selector of ["[data-floating-layer]", ".menu", ".calendar", ".menu-backdrop"]) {
  assert.ok(FLOATING_LAYER_SELECTOR.includes(selector), `floating layers must include ${selector}`);
}

// Page headers translate their sidebar label (the page heading matches the
// sidebar entry in French) and leave free text such as record names alone.
const frLookup = (key: string, fallback: string) => frKeys.get(key) ?? fallback;
assert.equal(translateNavLabel(frLookup, "Dashboard"), frKeys.get("nav.dashboard"));
assert.notEqual(translateNavLabel(frLookup, "Dashboard"), "Dashboard");
assert.equal(translateNavLabel(frLookup, "Q2 board meeting"), "Q2 board meeting");
// Every page names the browser tab after itself.
assert.equal(formatDocumentTitle("Members"), "Members · Societyer");
assert.equal(formatDocumentTitle("  "), "Societyer");
const helpers = readFileSync(new URL("../src/pages/_helpers.tsx", import.meta.url), "utf8");
assert.match(helpers, /useDocumentTitle\(/, "the shared PageHeader sets the document title");
assert.match(helpers, /translateNavLabel\(t, title\)/, "the shared PageHeader translates sidebar labels");
const moduleGate = readFileSync(new URL("../src/components/ModuleGate.tsx", import.meta.url), "utf8");
assert.match(moduleGate, /\/app\/settings\?tab=modules/, "a disabled module links straight to the Modules tab");
// A module that gates a route also hides its sidebar/palette entry, and the
// other way round: otherwise a nav item opens a "module is disabled" card.
const mainSource = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
// An embedded plugin's splat route ("procurement-review/*") is its page's route.
const gatedRoutes = new Map([...mainSource.matchAll(/path="([^"]+)"\s*element=\{withModule\("(\w+)"/g)].map((m) => [`/app/${m[1].replace(/\/\*$/, "")}`, m[2]]));
// The AI route redirects legacy tool links before rendering its gated page.
const agentRoute = mainSource.match(/path="([^"]+)"\s*element=\{<AiAgentsRoute\s*\/>\}/);
if (agentRoute) {
  const body = mainSource.match(/function AiAgentsRoute\(\)\s*\{([\s\S]*?)\n\}/)?.[1];
  const gate = body?.match(/return withModule\("(\w+)",\s*<AiAgentsPage\s*\/>\);\s*$/);
  assert.ok(gate, "AiAgentsRoute must gate the AI agents page after its redirects");
  gatedRoutes.set(`/app/${agentRoute[1]}`, gate[1]);
}
assert.ok(gatedRoutes.size > 20, "found the module-gated routes in main.tsx");
for (const [path, module] of gatedRoutes) {
  const identity = (ROUTE_IDENTITY as Record<string, { module?: string }>)[path];
  if (identity) assert.equal(identity.module, module, `${path} is gated by ${module} in main.tsx; its nav identity must use the same module`);
}
for (const [path, identity] of Object.entries(ROUTE_IDENTITY as Record<string, { module?: string }>)) {
  if (identity.module && !path.includes(":")) assert.equal(gatedRoutes.get(path), identity.module, `${path} is hidden with ${identity.module}; its route must be gated by it too`);
}

// O-3: functions the local mirror serves on purpose are classified in the
// portable manifest, and the local client only warns for unclassified ones.
const manifest = JSON.parse(readFileSync(new URL("../shared/functions/portable-manifest.json", import.meta.url), "utf8"));
for (const name of ["workflows:get", "workflows:listCatalog"]) {
  const entry = manifest.functions.find((fn: { name: string }) => fn.name === name);
  assert.equal(entry?.classification, "static-fallback", `${name} is classified static-fallback`);
}
// A4: organization setup runs one portable handler on both runtimes; the
// hand-written local mirror is gone.
assert.equal(manifest.functions.find((fn: { name: string }) => fn.name === "society:createWorkspace")?.classification, "portable", "society:createWorkspace is portable");
assert.doesNotMatch(readFileSync(new URL("../src/lib/staticLegacyDispatch.ts", import.meta.url), "utf8"), /name === "society:createWorkspace"/, "no local createWorkspace mirror");
const staticClient = readFileSync(new URL("../src/lib/staticConvexClient.ts", import.meta.url), "utf8");
assert.match(staticClient, /known\.has\(name\)\)\s*\{\s*console\.debug/, "classified static fallbacks are logged at debug level");

// O-4: Vue feature flags for Milkdown's toolbar are defined at build time.
const viteConfig = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
for (const flag of ["__VUE_OPTIONS_API__", "__VUE_PROD_DEVTOOLS__", "__VUE_PROD_HYDRATION_MISMATCH_DETAILS__"]) {
  assert.match(viteConfig, new RegExp(`${flag}:`), `vite define sets ${flag}`);
}

// O-9: typed date entry in the shared date picker.
const typedOk = (text: string, bounds?: { min?: string; max?: string }) => {
  const result = parseTypedDate(text, bounds);
  return result.ok ? result.value : `ERR ${result.error}`;
};
assert.equal(typedOk("2012-03-04"), "2012-03-04");
assert.equal(typedOk("1998/3/4"), "1998-03-04");
assert.equal(typedOk("19980304"), "1998-03-04");
assert.equal(typedOk("4 March 2012"), "2012-03-04");
assert.equal(typedOk("March 4, 2012"), "2012-03-04");
assert.equal(typedOk("4 mars 2012"), "2012-03-04");
assert.equal(typedOk("1er janvier 2001"), "2001-01-01");
assert.match(typedOk("2023-02-29"), /^ERR .*not a calendar date/);
assert.match(typedOk("03/04/2012"), /^ERR Day\/month order is ambiguous/);
assert.match(typedOk("soon"), /^ERR /);
assert.match(typedOk("2001-01-01", { min: "2005-01-01" }), /^ERR The date must be on or after 2005-01-01/);
const datePicker = readFileSync(new URL("../src/components/DatePicker.tsx", import.meta.url), "utf8");
assert.match(datePicker, /parseTypedDate\(typed, \{ min, max \}\)/, "the date picker validates typed dates against its bounds");

// Settings → Modules lists every module in the interface language.
for (const module of MODULE_DEFINITIONS) {
  assert.ok(frKeys.has(`modules.${module.key}.label`) && frKeys.has(`modules.${module.key}.description`), `module ${module.key} needs a French label and description`);
  assert.equal(enKeys.get(`modules.${module.key}.label`), module.label, `en modules.${module.key}.label matches the module definition`);
  assert.ok(frKeys.has(`moduleCategories.${module.category}`), `module category ${module.category} needs a French name`);
}

// Sidebar counts say what they count and hide a misleading "Meetings 0".
const layoutInternal = readFileSync(new URL("../src/components/Layout.internal.tsx", import.meta.url), "utf8");
assert.match(layoutInternal, /case "\/app\/meetings": return counts\.meetingsThisYear \|\| null;/);
assert.match(layoutInternal, /className="sr-only">, \{description\}/, "count badges carry an announced description");
assert.match(layoutInternal, /"meeting this year", "meetings this year"/);

// Users always have a visible name (a blank privacy-officer name left the
// sidebar user button and Users table empty).
assert.equal(userDisplayName({ displayName: "  ", email: "office@example.org" }), "office@example.org");
assert.equal(userDisplayName({ displayName: "Ada" }), "Ada");
assert.equal(userDisplayName({}), "Unnamed user");
assert.equal(
  newSocietyOwnerFields({ kind: "system" } as any, { societyId: "s", placeholderEmail: "o@example.org", placeholderDisplayName: "", createdAtISO: "2026-01-01" }).displayName,
  "Owner",
  "a workspace created without an owner name still names its Owner",
);

// Settings → Restore validates the whole backup before the replace prompt.
const storageCard = readFileSync(new URL("../src/components/WorkspaceStorageCard.tsx", import.meta.url), "utf8");
assert.ok(storageCard.indexOf("readWorkspaceBackupFile(file)") > -1 && storageCard.indexOf("readWorkspaceBackupFile(file)") < storageCard.indexOf('title: "Restore this backup?"'), "the backup is read and validated before the restore confirmation");

// Integration links only become anchors when a browser can open them.
assert.equal(openableExternalUrl("demo://paperless/1001"), null, "placeholder schemes are not links");
assert.equal(openableExternalUrl("javascript:alert(1)"), null);
assert.equal(openableExternalUrl(" https://paperless.example.org/documents/12/ "), "https://paperless.example.org/documents/12/");

// P-O6: calendar sync keeps the time of timed events (UTC, TZID and floating) and all-day dates.
{
  const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "SUMMARY:Board meeting", "DTSTART:20261113T020000Z", "DTEND:20261113T033000Z", "END:VEVENT",
    "BEGIN:VEVENT", "SUMMARY:Committee", "DTSTART;TZID=America/Toronto:20261112T090000", "DTEND;TZID=America/Toronto:20261112T100000", "END:VEVENT",
    "BEGIN:VEVENT", "SUMMARY:Holiday", "DTSTART;VALUE=DATE:20261111", "DTEND;VALUE=DATE:20261112", "END:VEVENT",
    "BEGIN:VEVENT", "SUMMARY:Floating", "DTSTART:20261114T183000", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const [board, committee, holiday, floating] = parseIcs(ics, { displayTimeZone: "America/Vancouver" });
  // Expected wall times come from the runtime's own zone rules: Vancouver's
  // offset for late 2026 differs between time zone database releases (BC's
  // move to permanent daylight time), and the check is about the conversion.
  const vancouverWallTime = (iso: string) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Vancouver", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  };
  const boardStart = vancouverWallTime("2026-11-13T02:00:00Z"), boardEnd = vancouverWallTime("2026-11-13T03:30:00Z");
  assert.equal(boardStart.slice(0, 10), "2026-11-12", "the evening UTC time falls on the previous local day in Vancouver");
  assert.deepEqual([board.start, board.end, board.startTimeZone, board.allDay], [boardStart, boardEnd, "America/Vancouver", false], "a UTC time is shown in the viewer's zone, on its local day");
  assert.deepEqual([committee.start, committee.startTimeZone], ["2026-11-12T09:00", "America/Toronto"]);
  assert.deepEqual([holiday.start, holiday.allDay], ["2026-11-11", true]);
  assert.equal(floating.start, "2026-11-14T18:30");
  assert.equal(formatIcsWhen(board.start, board.startTimeZone, "America/Vancouver"), boardStart.replace("T", " "));
  assert.equal(formatIcsWhen(committee.start, committee.startTimeZone, "America/Vancouver"), "2026-11-12 09:00 (America/Toronto)");
  assert.equal(formatIcsWhen(holiday.start), "2026-11-11");
  assert.match(readFileSync(new URL("../src/pages/CalendarSync.tsx", import.meta.url), "utf8"), /formatIcsWhen\(record\.start/, "the parsed-events table formats the time");
}

// AUD-24: a recurring event stages every occurrence (bounded), not just the first.
{
  const one = (lines: string[]) => ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "SUMMARY:Board", "UID:series-1", ...lines, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const starts = (text: string, expandUntil = "2025-12-31") => parseIcs(text, { displayTimeZone: "America/Vancouver", expandUntil }).map((event) => event.start);
  const weekly = parseIcs(one(["DTSTART;TZID=America/Vancouver:20250107T180000", "DTEND;TZID=America/Vancouver:20250107T200000", "RRULE:FREQ=WEEKLY;COUNT=3"]), { expandUntil: "2025-12-31" });
  assert.deepEqual(weekly.map((event) => [event.start, event.end]), [["2025-01-07T18:00", "2025-01-07T20:00"], ["2025-01-14T18:00", "2025-01-14T20:00"], ["2025-01-21T18:00", "2025-01-21T20:00"]], "COUNT=3 gives three occurrences with their own end times");
  assert.ok(weekly.every((event) => event.iCalUID === "series-1" && event.recurrenceRule === "FREQ=WEEKLY;COUNT=3" && event.recurrenceId === event.start), "each occurrence keeps the series UID, rule and its own recurrence id");
  assert.deepEqual(starts(one(["DTSTART;TZID=America/Vancouver:20250114T180000", "RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20250601T000000Z"])),
    ["2025-01-14T18:00", "2025-02-11T18:00", "2025-03-11T18:00", "2025-04-08T18:00", "2025-05-13T18:00"], "second Tuesday monthly until a UTC bound");
  assert.deepEqual(starts(one(["DTSTART;VALUE=DATE:20250131", "RRULE:FREQ=MONTHLY;COUNT=4"])), ["2025-01-31", "2025-03-31", "2025-05-31", "2025-07-31"], "months without the 31st are skipped");
  assert.deepEqual(starts(one(["DTSTART;VALUE=DATE:20250101", "RRULE:FREQ=DAILY;INTERVAL=2;COUNT=4", "EXDATE;VALUE=DATE:20250103"])), ["2025-01-01", "2025-01-05", "2025-01-07"], "EXDATE removes an instance that still counts");
  assert.deepEqual(starts(one(["DTSTART;VALUE=DATE:20200229", "RRULE:FREQ=YEARLY;COUNT=2"]), "2030-01-01"), ["2020-02-29", "2024-02-29"], "yearly Feb 29 skips common years");
  assert.deepEqual(starts(one(["DTSTART;VALUE=DATE:20251229", "RRULE:FREQ=DAILY"])), ["2025-12-29", "2025-12-30", "2025-12-31"], "an open rule stops at the window");
  assert.equal(parseIcs(one(["DTSTART;VALUE=DATE:20000101", "RRULE:FREQ=DAILY"]), { expandUntil: "2025-12-31" }).length, MAX_ICS_OCCURRENCES, "an open rule keeps a bounded number of the latest occurrences");
  assert.deepEqual(starts(one(["DTSTART;VALUE=DATE:20250103", "RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU"])), ["2025-01-03"], "an unsupported rule keeps its first occurrence");
  const moved = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:series-2", "SUMMARY:Board", "DTSTART;TZID=America/Vancouver:20250107T180000", "RRULE:FREQ=WEEKLY;COUNT=3", "END:VEVENT",
    "BEGIN:VEVENT", "UID:series-2", "SUMMARY:Board (moved)", "RECURRENCE-ID;TZID=America/Vancouver:20250114T180000", "DTSTART;TZID=America/Vancouver:20250115T180000", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  assert.deepEqual(parseIcs(moved, { expandUntil: "2025-12-31" }).map((event) => `${event.summary}@${event.start}`), ["Board@2025-01-07T18:00", "Board@2025-01-21T18:00", "Board (moved)@2025-01-15T18:00"], "a RECURRENCE-ID event replaces its instance");
  assert.match(readFileSync(new URL("../src/pages/CalendarSync.tsx", import.meta.url), "utf8"), /isDeadline: true/, "staged calendar events are offered as candidate deadlines");
}

// Destructive platform actions name what is lost before they run.
const calendarSync = readFileSync(new URL("../src/pages/CalendarSync.tsx", import.meta.url), "utf8");
assert.match(calendarSync, /const disableFeed = async \(\) => \{[\s\S]{0,120}await confirm\(/, "disabling the calendar feed is confirmed");
assert.match(calendarSync, /const enableFeed = async \(\) => \{[\s\S]{0,160}feedToken && !\(await confirm\(/, "rotating the calendar feed link is confirmed");
const aiAgents = readFileSync(new URL("../src/pages/AiAgents.tsx", import.meta.url), "utf8");
assert.match(aiAgents, /await confirm\(\{\s*title: `Delete the skill[\s\S]{0,900}await removeSkill\(/, "deleting an AI skill is confirmed");

console.log(`PASS: ${frKeys.size} French keys in parity, ${labels.size} navigation labels translated, pluralisation and floating-layer selector`);
