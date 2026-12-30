import React from 'react';
import { Badge, type BadgeVariant, HorizontalStack } from '@wadeck-app/dsl-ui';
import type { ProgressSummary } from '../lib/allowProgress.js';
import { LabelledStack } from './forks/LabelledStack.js';

const OUTCOME_VARIANT: Record<ProgressSummary['tone'], BadgeVariant> = { active: 'primary', success: 'success', warning: 'warning', danger: 'danger' };

/** The ONE status of the request (badge, announced to a screen reader). Never shrinks: its parent row gives it `auto`. */
export function AllowCardStatusBadge({ summary }: { summary: ProgressSummary }) {
  return (
    <LabelledStack direction="block" live testId="allow-status">
      <HorizontalStack gap="gap-2" align="items-center">
        <Badge label={summary.text} variant={OUTCOME_VARIANT[summary.tone]} tone="subtle" />
      </HorizontalStack>
    </LabelledStack>
  );
}
