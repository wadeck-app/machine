import React from 'react';
import { Badge, InfoTip, Text } from '@wadeck-app/dsl-ui';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import { describeFields } from '@wadeck-app/machine-core/src/inputFields.js';
import { stdinNotice } from '../lib/stdinNotice.js';
import { LabelledStack } from './forks/LabelledStack.js';

export interface StdinBadgeProps {
  decl: InputDeclaration;
  /** In a narrow table cell: "stdin: json 64 KiB (broad)" instead of the full sentence, and its tip is one short line (12 words at most). */
  compact?: boolean;
  /** The tip is the tooltip of the badge itself, no info icon next to it (a row that already has its own icon). */
  tipOnBadge?: boolean;
  /** The surface draws the field table under the badge itself: the one-line list is not written twice. */
  fieldsBelow?: boolean;
}

/**
 * "Accepts stdin: json, up to 64 KiB": the badge of every surface that can sign an Allow for a request whose caller declared a payload on stdin (stdin-input.md,
 * "Visible before the click"). A warning like the other asks of the caller (it was asked, not decided by the owner), the danger colour when the declaration is
 * broad. The tip says in one sentence what it means, then the declaration in full.
 */
export function StdinBadge({ decl, compact = false, tipOnBadge = false, fieldsBelow = false }: StdinBadgeProps) {
  const notice = stdinNotice(decl);
  return (
    <LabelledStack as="span" direction="row" inline noShrink align="center" gap="0.5" testId="stdin-badge" data={{ 'data-broad': String(notice.broad) }}>
      <Badge label={compact ? notice.compactLabel : notice.label} variant={notice.broad ? 'danger' : 'warning'} tone="subtle" {...(tipOnBadge ? { title: compact ? notice.compactTip : notice.tip, focusable: true } : {})} />
      {!tipOnBadge && <InfoTip label="About: stdin" text={compact ? notice.compactTip : notice.tip} />}
      {/* What is signed is what is shown: an approval screen writes the field list, not only a tooltip. A table cell has it in the Details of the row. */}
      {!compact && !fieldsBelow && decl.fields !== undefined &&<Text mono size="xs" tone="muted" text={`Only the fields: ${describeFields(decl.fields)}`} />}
    </LabelledStack>
  );
}
