import { useCallback, useState } from "react";
import { useDirtyCloseGuard } from "@/hooks/useDirtyCloseGuard";

/** Compare serializable form values to the snapshot taken on open, even as the register refreshes. */
export function useRegisterDraft<T>(description: string) {
  const [original, setOriginal] = useState<T | null>(null);
  const [selected, setSelected] = useState<T | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = selected !== original && JSON.stringify(selected) !== JSON.stringify(original);
  const finish = useCallback(() => {
    setSelected(null);
    setOriginal(null);
  }, []);
  const discard = useDirtyCloseGuard(dirty, finish, description);
  const cancel = useCallback(() => {
    if (!saving) void discard();
  }, [discard, saving]);

  // An inspector can stay open beside a clickable register on desktop.
  const begin = useCallback(async (record: T, initial = record) => {
    if (saving || (dirty && !(await discard()))) return;
    setOriginal(initial);
    setSelected(record);
  }, [dirty, discard, saving]);

  return { selected, setSelected, original, dirty, begin, cancel, discard, finish, saving, setSaving };
}
