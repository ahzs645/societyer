import { ChevronDown, ChevronUp } from "lucide-react";
import { Tooltip } from "../../../components/Tooltip";
import { ShortcutHint } from "../../../components/ShortcutHint";
import { canStep, useRecordPanelNavigation } from "./recordPanelNavigation";

/** Both preview and finance panels follow the list's filtered, sorted rows. */
export function RecordPanelSteps({ recordId, noun }: { recordId: string; noun: string }) {
  const navigation = useRecordPanelNavigation(recordId);
  if (!navigation || navigation.position < 0 || navigation.count < 2) return null;

  return (
    <span className="record-panel__nav" role="group" aria-label={`Step through the ${noun} list`}>
      <Tooltip content={<>Previous {noun} <ShortcutHint keys={["↑"]} tone="inverse" /></>}>
        <button type="button" className="btn btn--icon record-panel__step" aria-label={`Previous ${noun}`} aria-keyshortcuts="ArrowUp K" disabled={!canStep(navigation, -1)} onClick={() => navigation.step(-1)}>
          <ChevronUp size={14} aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip content={<>Next {noun} <ShortcutHint keys={["↓"]} tone="inverse" /></>}>
        <button type="button" className="btn btn--icon record-panel__step" aria-label={`Next ${noun}`} aria-keyshortcuts="ArrowDown J" disabled={!canStep(navigation, 1)} onClick={() => navigation.step(1)}>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </Tooltip>
      <span className="record-panel__position" aria-live="polite">
        {navigation.position + 1} of {navigation.count}
      </span>
    </span>
  );
}
