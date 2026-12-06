import React from 'react';
import { Badge, InfoTip } from '@wadeck-app/dsl-ui';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import { stdinNotice } from '../lib/stdinNotice.js';

export interface StdinBadgeProps {
  decl: InputDeclaration;
}

/**
 * "Accepts stdin: json, up to 64 KiB": the badge of every surface that can sign an Allow for a request whose caller declared a payload on stdin (stdin-input.md,
 * "Visible before the click"). A warning like the other asks of the caller (it was asked, not decided by the owner), the danger colour when the declaration is
 * broad. The tip says in one sentence what it means, then the declaration in full.
 */
export function StdinBadge({ decl }: StdinBadgeProps) {
  const notice = stdinNotice(decl);
  return (
    <span data-testid="stdin-badge" data-broad={String(notice.broad)} className="inline-flex shrink-0 items-center gap-0.5">
      <Badge label={notice.label} variant={notice.broad ? 'danger' : 'warning'} tone="subtle" />
      <InfoTip label="About: stdin" text={notice.tip} />
    </span>
  );
}
