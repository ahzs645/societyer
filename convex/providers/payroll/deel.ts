import { isCalendarDate } from "../../../shared/businessRegisters";
import { isRecord, type PayrollProviderDefinition } from "./definition";

const invalidPage = () => new Error("Deel returned an unreadable payroll cycle page.");
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function cycleDate(value: unknown) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?$/.test(value) || !isCalendarDate(value.slice(0, 10))) throw invalidPage();
  return value.slice(0, 10);
}

export const deel: PayrollProviderDefinition = {
  key: "deel", name: "Deel Global Payroll",
  documentation: "https://developer.deel.com/api/reference/endpoints/list-cycles/get-legal-entities-by-legal-entity-id-payroll-events-v-2026-01-01",
  origins: { sandbox: "https://api-staging.letsdeel.com", production: "https://api.letsdeel.com" },
  credentials: ["token"],
  validAccount: (account) => uuid.test(account.legalEntity ?? ""),
  authHeaders: ({ token }) => ({ Authorization: `Bearer ${token}` }),
  operations: [{
    key: "cycles", label: "List payroll cycles",
    inputs: [{ key: "start", label: "From date", type: "date" }, { key: "end", label: "Through date", type: "date" }],
    request(account, inputs, cursor) {
      if (inputs.start && inputs.end && inputs.start > inputs.end) throw new Error("The through date must be on or after the from date.");
      const query = new URLSearchParams({ limit: "10" });
      if (inputs.start) query.set("date_start", inputs.start);
      if (inputs.end) query.set("date_end", inputs.end);
      if (cursor) query.set("cursor", cursor);
      return { path: `/rest/legal-entities/${encodeURIComponent(account.legalEntity)}/payroll-events?${query}` };
    },
    mapResponse(payload, account) {
      if (!isRecord(payload) || !Array.isArray(payload.data) || payload.data.length > 10 || typeof payload.has_more !== "boolean") throw invalidPage();
      const rows = payload.data.map((item) => {
        if (!isRecord(item) || (item.legal_entity_id !== undefined && item.legal_entity_id !== account.legalEntity)) throw invalidPage();
        const dates = [cycleDate(item.date_start), cycleDate(item.date_end)].filter(Boolean);
        const type = item.type === "REGULAR" ? "Regular" : item.type === "OFFCYCLE" ? "Off-cycle" : "Payroll cycle";
        return { label: dates.join(" – ") || "Dates unavailable", detail: type };
      });
      if (!payload.has_more) return { rows };
      if (typeof payload.next_cursor !== "string" || !payload.next_cursor.trim() || payload.next_cursor.length > 512) throw invalidPage();
      return { rows, nextCursor: payload.next_cursor };
    },
  }],
};
