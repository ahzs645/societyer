import { recordSaveShortcut } from "@/lib/dialogForm";
import { useId, useRef, useState, type ReactNode } from "react";
import { useDirtyCloseGuard } from "../hooks/useDirtyCloseGuard";
import { useInterfaceMode } from "../hooks/useInterfaceMode";
import { SaveAndAddButton, useSaveAndAddShortcut } from "./SaveAndAddAnother";
import { useToast } from "./Toast";
import { Drawer } from "./ui";

type Props = {
  open: boolean;
  title: string;
  /** Plain form values, including any defaults supplied by the caller. */
  draft: object | null;
  children: ReactNode;
  onClose: () => void;
  onSave?: () => Promise<void>;
  /** Create only. Persist without closing. The parent supplies the next draft. */
  onSaveAndAdd?: () => Promise<object>;
  disabled?: boolean;
  pending?: boolean;
  saveLabel?: string;
  alternateAction?: ReactNode;
  allowShortcut?: boolean;
};

/** A fresh baseline for each opening, including two edits of the same record. */
export function RecordFormDrawer(props: Props) {
  return props.open ? <DraftSession {...props} /> : null;
}

function DraftSession({
  title, draft, children, onClose, onSave, onSaveAndAdd, pending, disabled,
  saveLabel = "Save", alternateAction, allowShortcut = true,
}: Props) {
  const toast = useToast();
  const [initial, setInitial] = useState(() => JSON.stringify(draft));
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const fields = useRef<HTMLFieldSetElement>(null);
  const busy = submitting || pending;
  const close = useDirtyCloseGuard(Boolean(onSave && initial !== JSON.stringify(draft)), onClose);
  const canRepeat = useInterfaceMode() === "advanced" && !!onSaveAndAdd;
  const scope = "record-draft-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");

  const save = async (again = false) => {
    const persist = again ? onSaveAndAdd : onSave;
    if (!persist || busy || inFlight.current || disabled) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const next = await persist();
      if (again && next) {
        setInitial(JSON.stringify(next));
        requestAnimationFrame(() => {
          const fieldset = fields.current;
          if (!fieldset) return;
          const body = fieldset.closest(".drawer__body");
          if (body) body.scrollTop = 0;
          if (window.matchMedia("(pointer: fine)").matches) {
            fieldset.querySelector<HTMLElement>('input:not([type="hidden"], [disabled]), textarea:not([disabled])')?.focus();
          }
        });
      }
    } catch (error) {
      toast.error("Could not save record", error instanceof Error ? error.message : "Please try again.");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };
  useSaveAndAddShortcut({ enabled: canRepeat && !busy && !disabled, scope: "." + scope, onSaveAndAdd: () => void save(true) });
  return (
    <Drawer
      open
      className={scope}
      title={title}
      onClose={() => { if (!busy) void close(); }}
      footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={busy}>{onSave ? "Cancel" : "Close"}</button>
          {canRepeat && <SaveAndAddButton onClick={() => void save(true)} disabled={busy || disabled} />}
          {alternateAction}
          {onSave && (
            <button type="button" className="btn btn--accent" {...(allowShortcut ? recordSaveShortcut : {})}
              disabled={busy || disabled} onClick={() => void save()}>
              {busy ? "Saving…" : saveLabel}
            </button>
          )}
        </>
      }
    >
      <fieldset className="record-draft-fields" ref={fields} disabled={busy || !onSave}>
        {children}
      </fieldset>
    </Drawer>
  );
}
