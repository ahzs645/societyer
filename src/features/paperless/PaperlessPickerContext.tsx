import { createContext, forwardRef, useContext, useRef, type InputHTMLAttributes, type RefObject } from "react";
import { Files } from "lucide-react";

export type PickerTarget = { input: HTMLInputElement; chooseDevice?: () => void; maxBytes?: number };
export const PaperlessPickerContext = createContext<((target: PickerTarget) => void) | null>(null);

/** Drop zones keep their direct device button and add a second, explicit source. */
export function PaperlessButton({ inputRef, disabled, maxBytes }: { inputRef: RefObject<HTMLInputElement | null>; disabled: boolean; maxBytes?: number }) {
  const open = useContext(PaperlessPickerContext);
  if (!open) return null;
  return <button type="button" className="btn btn--ghost btn--sm" disabled={disabled} onClick={() => {
    if (inputRef.current) open({ input: inputRef.current, maxBytes });
  }}><Files size={14} aria-hidden="true" />Choose from Paperless</button>;
}

/** Compact upload controls offer both sources when their ordinary file chooser is activated. */
export const DocumentFileInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function DocumentFileInput(props, ref) {
  const open = useContext(PaperlessPickerContext);
  const fromDevice = useRef(false);
  return <input {...props} ref={ref} type="file" onClick={event => {
    props.onClick?.(event);
    if (!open || fromDevice.current || event.defaultPrevented) return;
    const input = event.currentTarget;
    event.preventDefault();
    open({ input, chooseDevice: () => {
      fromDevice.current = true;
      try { input.click(); } finally { fromDevice.current = false; }
    } });
  }} />;
});
