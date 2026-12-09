import React from 'react';
import { Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AuditNote } from '../lib/adminFailure.js';
import { LabelledStack } from './forks/LabelledStack.js';

/**
 * Under the error of a failed admin action (decision 125): whether the failure was recorded in the audit log of this machine. A recorded failure is ONE short muted line (not a
 * second problem, no colour); a failure that could not be recorded is a warning sentence with the cause (never silent). Nothing when there is no note.
 */
export function AuditNoteLine({ note }: { note: AuditNote | null | undefined }) {
  if (note === null || note === undefined) {
    return null;
  }
  if (note.recorded) {
    return (
      <LabelledStack as="p" direction="block" testId="audit-note">
        <Text tone="muted" size="sm" text={note.text} />
      </LabelledStack>
    );
  }
  return (
    <VerticalStack gap="gap-0" data-testid="audit-note">
      <Notice variant="warning" label={note.text} />
    </VerticalStack>
  );
}
