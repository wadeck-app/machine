import React from 'react';
import { Card } from '@wadeck-app/dsl-ui';
import type { ApproveRow } from '../lib/approveFlow.js';
import { CardTitle } from './forks/CardTitle.js';
import { FocusRoot } from './forks/FocusRoot.js';

/** The frame of every phase of the inline approval: a named region of the page, one card with the title and, in its footer, the buttons. */
export const ApproveFrame = React.forwardRef<HTMLElement, { row: ApproveRow; title: string; footer?: React.ReactNode; children: React.ReactNode }>(function ApproveFrame({ row, title, footer, children }, ref) {
  return (
    <FocusRoot ref={ref} as="section" label={`Approval of ${row.name}`}>
      <Card padding="md" header={<CardTitle title={title} />} {...(footer === undefined ? {} : { footer })}>
        {children}
      </Card>
    </FocusRoot>
  );
});
