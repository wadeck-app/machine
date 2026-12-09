import React from 'react';
import { HELD_COMMAND, MONO_STYLE } from '../../lib/styleTokens.js';

/**
 * @fork
 * @upstream none
 * @lacks the command of a held request as the largest text of its card: bold, large, monospace with the module stack and broken anywhere; Text has no size above sm and no weight, CodeBlock is a bordered box with a copy button
 * @considered Text, CodeBlock
 */

// The command of a held or expired request. Children are text nodes or a PatternText: the command is untrusted text, never interpreted.
export function CommandLine({ children }: { children: React.ReactNode }) {
  return (
    <div className={HELD_COMMAND} style={MONO_STYLE}>
      {children}
    </div>
  );
}
