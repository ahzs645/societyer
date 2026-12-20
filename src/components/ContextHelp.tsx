import type { ReactNode } from "react";
import { useInterfaceMode } from "../hooks/useInterfaceMode";
import { InfoPopover } from "./InfoPopover";

/** Optional explanations only. Keep required formats, warnings and facts inline. */
export function ContextHelp({ label, children }: { label: string; children: ReactNode }) {
  const simple = useInterfaceMode() === "simple";
  if (!children) return null;
  return simple
    ? <InfoPopover label={label}>{children}</InfoPopover>
    : <span>{children}</span>;
}
