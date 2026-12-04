import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import type { AccountingBasis, ReportFrequency } from "../../../../shared/booksReports";
import { todayDateOnly } from "../../../../shared/dateOnly";
import type { FiscalYearBasis } from "../../../../shared/fiscalYearWindow";
import { DIMENSION_PARAMS, dimensionParamValue, isBasis, isFrequency, readFilterState, type DimensionKind, type ReportFilterState } from "./reportFilters";
import { compareParam, isRangePreset, presetRange, readCompareMode, type CompareMode, type DateRange, type RangePreset } from "./reportPeriods";

export type ReportFamily = "statement" | "ledger";

const DEFAULT_PRESET: Record<ReportFamily, Exclude<RangePreset, "custom">> = { statement: "this-fy", ledger: "this-month" };

export type ReportState = {
  today: string;
  preset: RangePreset;
  range: DateRange;
  frequency: ReportFrequency;
  /** The basis the report is prepared on: the URL override, else the books' default. */
  basis: AccountingBasis;
  defaultBasis: AccountingBasis;
  filter: ReportFilterState;
  currency: string | null;
  accountId: string | null;
  /** Every account picked on the general ledger (`account` holds them comma-separated). */
  accountIds: string[];
  /** The comparison column on the statements: none, the previous period or the same period last year. */
  compare: CompareMode;
};

export type ReportStateActions = {
  setPreset: (preset: RangePreset) => void;
  setRange: (range: DateRange) => void;
  setFrequency: (frequency: ReportFrequency) => void;
  setBasis: (basis: AccountingBasis) => void;
  setFund: (fund: string) => void;
  /** One value (program) or several (tags); null or [] clears the dimension. */
  setDimension: (kind: DimensionKind, value: string | readonly string[] | null) => void;
  /** Back to all funds and no dimension filters, in one URL update. */
  clearFilters: () => void;
  setCurrency: (currency: string | null) => void;
  setAccount: (accountId: string | null) => void;
  setAccounts: (accountIds: readonly string[]) => void;
  setCompare: (mode: CompareMode) => void;
};

/**
 * Toolbar state for the financial reports, read from and written to the URL.
 * A preset resolves against today and the fiscal year; any explicit `from` /
 * `to` with `preset=custom` (or no preset) wins.
 */
export function useReportState(family: ReportFamily, fiscal: FiscalYearBasis, defaultBasis: AccountingBasis, organizationToday?: string): [ReportState, ReportStateActions] {
  const [params, setParams] = useSearchParams();
  const today = organizationToday ?? todayDateOnly();

  const state = useMemo<ReportState>(() => {
    const rawPreset = params.get("preset");
    const from = params.get("from") ?? "";
    const to = params.get("to") ?? "";
    const explicit = (rawPreset === "custom" || !rawPreset) && Boolean(from || to);
    const preset: RangePreset = explicit ? "custom" : isRangePreset(rawPreset) && rawPreset !== "custom" ? rawPreset : DEFAULT_PRESET[family];
    const range = preset === "custom" ? { from, to } : presetRange(preset, today, fiscal);
    const rawFrequency = params.get("freq");
    const rawBasis = params.get("basis");
    const accountIds = [...new Set((params.get("account") ?? "").split(",").map((part) => part.trim()).filter(Boolean))];
    return {
      today,
      preset,
      range,
      frequency: isFrequency(rawFrequency) ? rawFrequency : "month",
      basis: isBasis(rawBasis) ? rawBasis : defaultBasis,
      defaultBasis,
      filter: readFilterState(params),
      currency: params.get("currency") || null,
      accountId: accountIds[0] ?? null,
      accountIds,
      compare: readCompareMode(params.get("compare")),
    };
  }, [defaultBasis, family, fiscal, params, today]);

  const update = useCallback(
    (patch: Record<string, string | null>) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          for (const [key, value] of Object.entries(patch)) {
            if (value == null || value === "") next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const actions = useMemo<ReportStateActions>(
    () => ({
      setPreset: (preset) =>
        preset === "custom"
          ? update({ preset: "custom", from: state.range.from, to: state.range.to })
          : update({ preset, from: null, to: null }),
      setRange: (range) => update({ preset: "custom", from: range.from, to: range.to }),
      setFrequency: (frequency) => update({ freq: frequency === "month" ? null : frequency }),
      setBasis: (basis) => update({ basis: basis === defaultBasis ? null : basis }),
      setFund: (fund) => update({ fund: fund === "all" ? null : fund }),
      setDimension: (kind, value) => update({ [DIMENSION_PARAMS[kind]]: dimensionParamValue(kind, typeof value === "string" ? [value] : value) }),
      clearFilters: () => {
        const patch: Record<string, null> = { fund: null };
        for (const param of Object.values(DIMENSION_PARAMS)) patch[param] = null;
        update(patch);
      },
      setCurrency: (currency) => update({ currency }),
      setAccount: (accountId) => update({ account: accountId }),
      setAccounts: (accountIds) => update({ account: [...new Set(accountIds)].join(",") || null }),
      setCompare: (mode) => update({ compare: compareParam(mode) }),
    }),
    [defaultBasis, state.range.from, state.range.to, update],
  );

  return [state, actions];
}
