import React from 'react';

/**
 * @fork
 * @upstream CodeBox
 * @lacks a bordered box that shows a long command in full (it scrolls after 8 rem, keeps its line breaks) and holds a PatternText with chips for the typed placeholders; CodeBlock draws plain text with a copy button and cannot hold nodes
 * @considered CodeBlock, Text, Card
 */

// @formatter:off
const BOX = 'max-h-32 overflow-auto whitespace-pre-wrap break-all rounded border border-border px-2 py-1 text-sm';
// @formatter:on

// The whole command of a request whose title shows only the start of it. The command is untrusted text: the children are text nodes or a PatternText.
export function CommandBox({ testId, children }: { testId?: string; children: React.ReactNode }) {
  return (
    <div {...(testId !== undefined ? { 'data-testid': testId } : {})} className={BOX}>
      {children}
    </div>
  );
}
