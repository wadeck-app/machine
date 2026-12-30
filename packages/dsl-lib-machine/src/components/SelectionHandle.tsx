import React, { useEffect } from 'react';
import { useDataTableSelection } from '@wadeck-app/dsl-ui';

// Gives the page the way to clear the selection of the table (the batch Allow clears it once signed): only the table's own context knows it.
export function SelectionHandle({ onReady }: { onReady: (clear: () => void) => void }) {
  const selection = useDataTableSelection();
  const clear = selection?.clearSelection;
  useEffect(() => {
    if (clear !== undefined) {
      onReady(clear);
    }
  }, [clear, onReady]);
  return null;
}
