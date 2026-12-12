import { useCallback, useEffect, useRef } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { useRecordTableStoreHandle } from "../state/recordTableStore";
import { isVirtualColumn } from "../utils/hiddenObjectFields";
import { useCurrentUserId } from "@/hooks/useCurrentUser";
import { usePermissions } from "@/hooks/usePermissions";

/**
 * Returns callbacks for saving view state back to Convex:
 *   - `saveCurrentView()` — overwrites the active view.
 *   - `saveAsNewView(name)` — inserts a fresh view with the current table state.
 *
 * Both compute diffs lazily from the store, so callers don't need to
 * pass current columns/sorts/etc. explicitly.
 */
export function usePersistView({
  societyId,
  objectMetadataId,
}: {
  societyId: Id<"societies">;
  objectMetadataId: Id<"objectMetadata">;
}) {
  const createView = useMutation(api.views.create);
  const updateView = useMutation(api.views.update);
  const updateField = useMutation(api.views.updateField);
  const addField = useMutation(api.views.addField);
  const reorderFields = useMutation(api.views.reorderFields);
  const handle = useRecordTableStoreHandle();
  const actorId = useCurrentUserId();
  const { can } = usePermissions();
  const authority = useRef({ actorId, handle, canSave: can("settings:write") });
  authority.current = { actorId, handle, canSave: can("settings:write") };
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  // A queued callback or multi-step save may outlive its actor/table. Check
  // current authority before every mutation and before promoting local state.
  const requireCurrentAuthority = useCallback(() => {
    const current = authority.current;
    if (!active.current || !actorId || current.actorId !== actorId || current.handle !== handle || !current.canSave) {
      throw new Error("Saved views require current settings write access.");
    }
  }, [actorId, handle]);

  const saveCurrentView = useCallback(async () => {
    requireCurrentAuthority();
    const state = handle.get();
    if (!state.viewId) throw new Error("No active view to save.");
    const viewId = state.viewId as Id<"views">;
    // A quick search typed over a view without a saved search is not part
    // of the view (it never marks it unsaved), so saving keeps it out.
    const searchTerm = state.savedView?.searchTerm ? state.searchTerm : "";
    await updateView({
      id: viewId,
      patch: {
        density: state.density,
        type: state.type,
        kanbanFieldMetadataId: state.kanbanFieldMetadataId as Id<"fieldMetadata"> | undefined,
        calendarFieldMetadataId: state.calendarFieldMetadataId as Id<"fieldMetadata"> | undefined,
        calendarLayout: state.calendarLayout,
        filtersJson: JSON.stringify(state.filters),
        viewFilterGroupsJson: JSON.stringify(state.filterGroups),
        sortsJson: JSON.stringify(state.sorts),
        viewGroupsJson: JSON.stringify(state.viewGroups),
        viewFieldGroupsJson: JSON.stringify(state.fieldGroups),
        searchTerm: searchTerm || undefined,
        anyFieldFilterValue: state.anyFieldFilterValue || undefined,
        visibility: state.visibility,
        openRecordIn: state.openRecordIn,
      },
    });
    // Persist column sizing + visibility. Columns for fields the view never
    // had (see withHiddenObjectFields) are only stored once they are shown.
    const savedColumns = [] as typeof state.columns;
    for (const col of state.columns) {
      requireCurrentAuthority();
      if (isVirtualColumn(col)) {
        if (!col.isVisible) {
          savedColumns.push(col);
          continue;
        }
        const newViewFieldId = await addField({
          societyId,
          viewId,
          fieldMetadataId: col.fieldMetadataId as Id<"fieldMetadata">,
          isVisible: true,
          position: col.position,
          size: col.size,
          aggregateOperation: col.aggregateOperation ?? undefined,
          viewFieldGroupId: col.viewFieldGroupId ?? undefined,
        });
        savedColumns.push({ ...col, viewFieldId: String(newViewFieldId) });
        continue;
      }
      await updateField({
        id: col.viewFieldId as Id<"viewFields">,
        patch: {
          isVisible: col.isVisible,
          size: col.size,
          position: col.position,
          aggregateOperation: col.aggregateOperation ?? undefined,
          viewFieldGroupId: col.viewFieldGroupId ?? undefined,
        },
      });
      savedColumns.push(col);
    }
    // Commit positional order.
    requireCurrentAuthority();
    await reorderFields({
      viewId,
      orderedIds: savedColumns
        .filter((c) => !isVirtualColumn(c))
        .sort((a, b) => a.position - b.position)
        .map((c) => c.viewFieldId as Id<"viewFields">),
    });
    // Promote live state into `savedView` so isDirty flips back to false.
    requireCurrentAuthority();
    handle.set({ columns: savedColumns });
    handle.get().markSaved({ ...state, columns: savedColumns, searchTerm });
  }, [updateField, updateView, addField, reorderFields, societyId, handle, requireCurrentAuthority]);

  const saveAsNewView = useCallback(
    async (name: string) => {
      requireCurrentAuthority();
      const state = handle.get();
      const initialFields = state.columns.flatMap((col, position) =>
        isVirtualColumn(col) && !col.isVisible ? [] : [{
          fieldMetadataId: col.fieldMetadataId as Id<"fieldMetadata">,
          isVisible: col.isVisible,
          position,
          size: col.size,
          aggregateOperation: col.aggregateOperation ?? undefined,
          viewFieldGroupId: col.viewFieldGroupId ?? undefined,
        }],
      );
      const { viewId, fieldIds } = await createView({
        societyId,
        objectMetadataId,
        name,
        type: state.type,
        kanbanFieldMetadataId: state.kanbanFieldMetadataId as Id<"fieldMetadata"> | undefined,
        calendarFieldMetadataId: state.calendarFieldMetadataId as Id<"fieldMetadata"> | undefined,
        calendarLayout: state.calendarLayout,
        density: state.density,
        filtersJson: JSON.stringify(state.filters),
        viewFilterGroupsJson: JSON.stringify(state.filterGroups),
        sortsJson: JSON.stringify(state.sorts),
        viewGroupsJson: JSON.stringify(state.viewGroups),
        viewFieldGroupsJson: JSON.stringify(state.fieldGroups),
        searchTerm: state.searchTerm || undefined,
        anyFieldFilterValue: state.anyFieldFilterValue || undefined,
        visibility: "personal",
        openRecordIn: state.openRecordIn,
        initialFields,
      });
      // A finished write belongs to the original actor. Never select it in
      // a different table or after navigating away while the write was pending.
      if (!active.current || authority.current.handle !== handle || authority.current.actorId !== actorId) return;
      requireCurrentAuthority();
      const columns = [...state.columns];
      initialFields.forEach(({ position }, index) => {
        columns[position] = { ...columns[position], position, viewFieldId: String(fieldIds[index]) };
      });
      const saved = { viewId: String(viewId), columns, visibility: "personal" as const };
      handle.set(saved);
      handle.get().markSaved({ ...state, ...saved });
      return viewId;
    },
    [createView, actorId, societyId, objectMetadataId, handle, requireCurrentAuthority],
  );

  return { saveCurrentView, saveAsNewView };
}
