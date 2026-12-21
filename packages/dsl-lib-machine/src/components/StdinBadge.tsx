import React from 'react';
import { Badge, InfoTip } from '@wadeck-app/dsl-ui';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import { stdinNotice } from '../lib/stdinNotice.js';
import { LabelledStack } from './forks/LabelledStack.js';

export interface StdinBadgeProps {
  decl: InputDeclaration;
  /** In a narrow table cell: "stdin: json 64 KiB (broad)" instead of the full sentence, and its tip is one short line (12 words at most). */
  compact?: boolean;
  /** The tip is the tooltip of the badge itself, no info icon next to it (a row that already has its own icon). */
  tipOnBadge?: boolean;
}

/**
 * "Accepts stdin: json, up to 64 KiB": the badge of every surface that can sign an Allow for a request whose caller declared a payload on stdin (stdin-input.md,
 * "Visible before the click"). A warning like the other asks of the caller (it was asked, not decided by the owner), the danger colour when the declaration is
 * broad. The tip says in one sentence what it means, then the declaration in full.
 */
export function StdinBadge({ decl, compact = false, tipOnBadge = false }: StdinBadgeProps) {
  const notice = stdinNotice(decl);
  return (
    <LabelledStack as="span" direction="row" inline noShrink align="center" gap="0.5" testId="stdin-badge" data={{ 'data-broad': String(notice.broad) }}>
      <Badge label={compact ? notice.compactLabel : notice.label} variant={notice.broad ? 'danger' : 'warning'} tone="subtle" {...(tipOnBadge ? { title: compact ? notice.compactTip : notice.tip, focusable: true } : {})} />
      {!tipOnBadge && <InfoTip label="About: stdin" text={compact ? notice.compactTip : notice.tip} />}
    </LabelledStack>
  );
}
