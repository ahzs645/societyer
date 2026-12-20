import { Menu, type MenuSection } from "./Menu";

type Props = {
  position: { x: number; y: number } | null;
  sections: MenuSection[];
  onClose: () => void;
  minWidth?: number;
};

export function ContextMenu({ position, sections, onClose, minWidth = 200 }: Props) {
  if (!position) return null;
  return (
    <Menu
      key={`${position.x}:${position.y}`}
      contextPoint={position}
      label="Record actions"
      sheetTitle="Record actions"
      sections={sections}
      minWidth={minWidth}
      onOpenChange={open => { if (!open) onClose(); }}
    />
  );
}
