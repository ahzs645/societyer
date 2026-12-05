import { createContext, forwardRef, useContext, useRef, type InputHTMLAttributes, type RefObject } from "react";
import { Files } from "lucide-react";

import type { PaperlessSelection, PickerClient } from "./pickerClient";

export type ChoosePaperlessLinks = (items: PaperlessSelection[]) => void | Promise<void>;
export type PickerTarget = { input: HTMLInputElement; chooseDevice?: () => void; maxBytes?: number; onPaperlessLinks?: ChoosePaperlessLinks };
export const PaperlessPickerContext = createContext<((target: PickerTarget) => void) | null>(null);
export const PaperlessOriginalUploadContext = createContext<{
  configured: boolean | undefined;
  societyId?: string;
  client: Pick<PickerClient, "uploadOriginal" | "maxUploadBytes"> | null;
}>({ configured: false, client: null });

/** Drop zones keep their direct device button and add a second, explicit source. */
export function PaperlessButton({ inputRef, disabled, maxBytes, onPaperlessLinks }: { inputRef: RefObject<HTMLInputElement | null>; disabled: boolean; maxBytes?: number; onPaperlessLinks?: ChoosePaperlessLinks }) {
  const open = useContext(PaperlessPickerContext);
  if (!open) return null;
  return <button type="button" className="btn btn--ghost btn--sm" disabled={disabled} onClick={() => {
    if (inputRef.current) open({ input: inputRef.current, maxBytes, onPaperlessLinks });
  }}><Files size={14} aria-hidden="true" />Choose from Paperless</button>;
}

/** A link stays available when the workspace has disabled device uploads. */
export function PaperlessLinkButton({ onPaperlessLinks, accept, disabled = false }: { onPaperlessLinks: ChoosePaperlessLinks; accept?: string; disabled?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return <><input ref={inputRef} type="file" accept={accept} hidden disabled={disabled} />
    <PaperlessButton inputRef={inputRef} disabled={disabled} onPaperlessLinks={onPaperlessLinks} /></>;
}

/** Compact upload controls offer both sources when their ordinary file chooser is activated. */
export const DocumentFileInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { onPaperlessLinks?: ChoosePaperlessLinks }>(function DocumentFileInput({ onPaperlessLinks, ...props }, ref) {
  const open = useContext(PaperlessPickerContext);
  const fromDevice = useRef(false);
  return <input {...props} ref={ref} type="file" onClick={event => {
    props.onClick?.(event);
    if (!open || fromDevice.current || event.defaultPrevented) return;
    const input = event.currentTarget;
    event.preventDefault();
    open({ input, onPaperlessLinks, chooseDevice: () => {
      fromDevice.current = true;
      try { input.click(); } finally { fromDevice.current = false; }
    } });
  }} />;
});
