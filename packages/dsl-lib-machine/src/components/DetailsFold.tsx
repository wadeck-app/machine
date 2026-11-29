import React, { useState } from 'react';
import { Collapsible } from '@wadeck-app/dsl-ui';

// The one fold of the module for "more information": its label is a verb that says what a click does ("Show details", "Hide details" once open). The Collapsible of dsl-ui
// shows its title on the left and a muted chevron at the far end, which alone does not look clickable; the verb does. Used by the result dialogs, only when there is
// something to read that is shown nowhere else.

export interface DetailsFoldProps {
  children: React.ReactNode;
  /** Label while folded. Default "Show details". */
  showLabel?: string;
  /** Label while open. Default "Hide details". */
  hideLabel?: string;
}

export function DetailsFold({ children, showLabel = 'Show details', hideLabel = 'Hide details' }: DetailsFoldProps) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible title={open ? hideLabel : showLabel} open={open} onOpenChange={setOpen}>
      {children}
    </Collapsible>
  );
}
