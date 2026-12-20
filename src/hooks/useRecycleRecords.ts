import { useConvex, useMutation } from "convex/react";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { useToast } from "../components/Toast";
import { useConfirm } from "../components/Modal";
import { useUndoableAction } from "./useUndoableAction";
import { useSociety } from "./useSociety";

export function useRecycleRecords() {
  const societyId = useSociety()?._id;
  const convex = useConvex();
  const navigate = useNavigate();
  const move = useMutation(api.recycleBin.move);
  const restore = useMutation(api.recycleBin.restore);
  const update = useMutation(api.meetings.update);
  const undoable = useUndoableAction();
  const toast = useToast();
  const confirm = useConfirm();

  async function moved(entry: string | string[]) {
    const ids = Array.isArray(entry) ? entry : [entry];
    return undoable({
      message: ids.length > 1 ? `${ids.length} items moved to Recycle Bin` : "Moved to Recycle Bin",
      undoneMessage: false,
      undo: async () => {
        const result = await restore({ societyId, ids });
        const notice = [
          result.skippedLinks ? "Review links that changed." : "",
          result.review ? "Review and save to resume calendar feeds and reminders." : "",
        ].filter(Boolean).join(" ");
        toast.info("Restored", notice || undefined);
      },
      secondaryAction: { label: "View bin", onClick: () => navigate("/app/recycle-bin") },
    });
  }

  async function moveRecords(kind: "meetings" | "tasks", ids: string[], title?: string) {
    if (!societyId || !ids.length) return false;
    try {
      const { eligible, protectedReasons, linked } = await convex.query(api.recycleBin.preview, {
        societyId,
        ids,
        kind,
      });
      if (!eligible.length) {
        toast.error("Cannot move these records", protectedReasons[0]);
        return false;
      }
      const count = eligible.length;
      const details = [
        kind === "meetings"
          ? "The agenda, draft minutes, notes and recordings move with each meeting."
          : "Subtasks and attachments move with their task.",
        linked ? `${linked} linked tasks or documents stay in the workspace and will be unlinked.` : "",
        protectedReasons.length
          ? `${protectedReasons.length} protected. ${[...new Set(protectedReasons)].join(" ")}`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
      if (
        !(await confirm({
          title: `Move ${title ? "“" + title + "”" : count + " " + (count === 1 ? kind.slice(0, -1) : kind)} to Recycle Bin?`,
          message: details,
          confirmLabel: protectedReasons.length ? `Move ${count} eligible` : "Move to Recycle Bin",
          tone: "danger",
        }))
      )
        return false;
      return await moved(await move({ societyId, kind, ids: eligible }));
    } catch (error) {
      toast.error("Could not move records", error instanceof Error ? error.message : "Try again.");
      return false;
    }
  }

  async function archiveMeeting(id: string, archived: boolean) {
    const set = (value: boolean) => update({ id, patch: { archived: value } });
    return undoable({
      message: archived ? "Meeting archived" : "Meeting unarchived",
      run: () => set(archived),
      undo: () => set(!archived),
    });
  }
  async function moveOne(operation: () => Promise<string>) {
    try {
      return await moved(await operation());
    } catch (error) {
      toast.error("Could not move record", error instanceof Error ? error.message : "Try again.");
      return false;
    }
  }

  return { moved, moveOne, moveRecords, archiveMeeting };
}
