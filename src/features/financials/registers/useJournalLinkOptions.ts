import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useFinanceTags } from "../transactions/useFinanceTags";
import type { JournalTagGroup } from "../components/JournalLinesGrid";

export type LinkOption = { value: string; label: string };

type NamedRow = { _id: string; name?: string | null };
type GrantRow = { _id: string; title?: string | null };

function toOptions<T extends { _id: string }>(rows: readonly T[] | undefined, label: (row: T) => string | null | undefined): LinkOption[] {
  return (rows ?? []).map((row) => ({ value: String(row._id), label: label(row) || "Untitled" }));
}

/**
 * Fund restrictions, counterparties, grants and reporting tags a journal line
 * can be tagged with: options for the lines grid and labels for the entry
 * drawer. Tags come as one group per grid column (one tag per group a line).
 */
export function useJournalLinkOptions(societyId: Id<"societies"> | undefined) {
  const args = societyId ? { societyId } : "skip";
  const funds = useQuery(api.accounting.fundRestrictions, args) as NamedRow[] | undefined;
  const counterparties = useQuery(api.accounting.counterparties, args) as NamedRow[] | undefined;
  const grants = useQuery(api.grants.list, args) as GrantRow[] | undefined;
  const tags = useFinanceTags(societyId);
  return useMemo(() => {
    const fundRestrictions = toOptions(funds, (row) => row.name);
    const counterpartyOptions = toOptions(counterparties, (row) => row.name);
    const grantOptions = toOptions(grants, (row) => row.title);
    const labels = (options: LinkOption[]) => new Map(options.map((option) => [option.value, option.label]));
    const tagGroups: JournalTagGroup[] = tags.activeGroups.map((group) => ({ id: group._id, name: group.name, tags: group.tags.map((tag) => ({ value: tag._id, label: tag.name })) }));
    return {
      fundRestrictions,
      counterparties: counterpartyOptions,
      grants: grantOptions,
      tagGroups,
      fundLabel: labels(fundRestrictions),
      counterpartyLabel: labels(counterpartyOptions),
      grantLabel: labels(grantOptions),
      /** "Program: Youth mentoring", or undefined for a tag that no longer exists. */
      tagLabel: (tagId: string) => {
        const name = tags.tagName(tagId);
        if (!name) return undefined;
        const group = tags.group(tags.groupOf(tagId) ?? "")?.name;
        return group ? `${group}: ${name}` : name;
      },
      groupOfTag: tags.groupOf,
    };
  }, [funds, counterparties, grants, tags]);
}

export type JournalLinkOptions = ReturnType<typeof useJournalLinkOptions>;
