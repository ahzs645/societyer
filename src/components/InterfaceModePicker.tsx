import { PanelsTopLeft, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useInterfaceMode, useSetInterfaceMode } from "../hooks/useInterfaceMode";
import { Segmented } from "./primitives";
import { InfoPopover } from "./InfoPopover";

export function InterfaceModePicker({ rail }: { rail: boolean }) {
  const mode = useInterfaceMode();
  const change = useSetInterfaceMode();
  const { t } = useTranslation();
  if (rail) {
    const next = mode === "simple" ? "advanced" : "simple";
    const Icon = mode === "simple" ? PanelsTopLeft : SlidersHorizontal;
    const label = next === "simple" ? t("interfaceMode.switchSimple") : t("interfaceMode.switchAdvanced");
    return <button type="button" className="sidebar-rail__tool" onClick={() => change(next)}
      title={label} aria-label={label}><Icon size={15} /></button>;
  }
  return (
    <div className="sidebar__interface">
      <Segmented value={mode} onChange={change} aria-label={t("interfaceMode.label")}
        items={[
          { id: "simple", label: t("interfaceMode.simple") },
          { id: "advanced", label: t("interfaceMode.advanced") },
        ]} />
      <InfoPopover label={t("interfaceMode.about")}>{t("interfaceMode.help")}</InfoPopover>
    </div>
  );
}
