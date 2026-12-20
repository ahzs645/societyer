import { useId, useLayoutEffect, useRef, useState, type FormEventHandler, type ReactNode } from "react";
import { Drawer } from "@/components/ui";
import { useDirtyCloseGuard } from "@/hooks/useDirtyCloseGuard";
import { recordSaveShortcut } from "@/lib/dialogForm";

type Props = {
  title: string;
  draft: object;
  busy: boolean;
  disabled?: boolean;
  onClose: () => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  submitLabel: string;
  children: ReactNode;
  summary?: ReactNode;
  className?: string;
  formClassName: string;
  formLabel?: string;
  wide?: boolean;
  allowShortcut?: boolean;
};

/** Keep native constraints, Enter and FormData working with actions outside the scroll area. */
export function FinanceFormDrawer({
  title, draft, busy, disabled, onClose, onSubmit, submitLabel, children,
  summary, className, formClassName, formLabel, wide, allowShortcut,
}: Props) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [initial] = useState(() => JSON.stringify(draft));
  // Schedules also have uncontrolled inputs, including native date fields.
  const namedValues = () => form.current ? JSON.stringify(Array.from(new FormData(form.current))) : "";
  const originalValues = useRef("");
  useLayoutEffect(() => { originalValues.current = namedValues(); }, []);
  const close = useDirtyCloseGuard(
    () => initial !== JSON.stringify(draft) || originalValues.current !== namedValues(),
    onClose,
  );

  return (
    <Drawer open title={title} className={className} size={wide ? "wide" : "default"}
      onClose={() => { if (!busy) void close(); }}
      footer={<>
        {summary}
        <button type="button" className="btn" onClick={close} disabled={busy}>Cancel</button>
        <button type="submit" form={id} className="btn btn--accent" disabled={busy || disabled}
          {...(allowShortcut ? recordSaveShortcut : {})}>
          {busy ? "Saving…" : submitLabel}
        </button>
      </>}
    >
      <form id={id} ref={form} className={formClassName} aria-label={formLabel ?? title}
        onSubmit={event => {
          if (busy || disabled) event.preventDefault();
          else onSubmit(event);
        }}>
        {children}
      </form>
    </Drawer>
  );
}
