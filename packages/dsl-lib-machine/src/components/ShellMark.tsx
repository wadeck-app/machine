import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';

// The ONE place that draws the shell of a command (entry rows of a set, notices): a dim monospace prompt, `sh $`, before the command (the user's pick, 2026-12-20).
export function ShellMark({ shell }: { shell: string }) {
  // Nothing to draw for an empty shell (a row that has none): no lone `$`.
  if (shell === '') {
    return null;
  }
  return <Text mono size="xs" tone="muted" data={{ testid: 'shell-mark' }} text={`${shell} $`} />;
}
