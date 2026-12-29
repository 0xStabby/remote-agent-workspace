import React, { useEffect, useState } from 'react';
import { PanelRightClose } from 'lucide-react';
export function CollapsibleTools({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const [opened, setOpened] = useState(open);
  useEffect(() => {
    if (open) setOpened(true);
  }, [open]);
  return (
    <aside id="project-tools" className="toolPanel" hidden={!open} aria-label="Project tools">
      <header className="toolPanelHeader">
        <span>Project tools</span>
        <button
          aria-label="Collapse project tools"
          title="Collapse project tools"
          onClick={onClose}
        >
          <PanelRightClose size={16} />
        </button>
      </header>
      {(open || opened) && children}
    </aside>
  );
}
