import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { DocumentPickerOption } from "../../../../shared/functions/documentPicker";

/**
 * Options for a document picker (`documents:pickerOptions`): ids and titles
 * of the newest documents, or of title matches for `search`, plus the ones
 * already chosen. Loads nothing until `enabled` (the drawer or card that
 * shows the picker is open), and never reads documents' text.
 */
export function useDocumentPickerOptions(
  societyId: string | undefined,
  enabled: boolean,
  options: { search?: string; category?: string; includeIds?: ReadonlyArray<string | undefined | null> } = {},
): DocumentPickerOption[] | undefined {
  const includeKey = [...new Set((options.includeIds ?? []).filter((id): id is string => Boolean(id)))].sort().join(",");
  const args = useMemo(
    () => (societyId && enabled
      ? {
          societyId,
          ...(options.search?.trim() ? { search: options.search.trim() } : {}),
          ...(options.category ? { category: options.category } : {}),
          ...(includeKey ? { includeIds: includeKey.split(",") } : {}),
        }
      : "skip" as const),
    [societyId, enabled, options.search, options.category, includeKey],
  );
  return useQuery(api.documents.pickerOptions, args) as DocumentPickerOption[] | undefined;
}
