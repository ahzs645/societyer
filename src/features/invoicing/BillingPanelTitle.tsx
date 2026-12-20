import { InfoPopover } from "@/components/InfoPopover";
import { useInterfaceMode } from "@/hooks/useInterfaceMode";

export function BillingPanelTitle({ title, description }: { title: string; description: string }) {
  const simple = useInterfaceMode() === "simple";
  return <>
    <div className="row">
      <h2 className="card__title">{title}</h2>
      {simple && <InfoPopover label={`About ${title}`}>{description}</InfoPopover>}
    </div>
    {!simple && <span className="card__subtitle">{description}</span>}
  </>;
}
