import React from 'react';
import { TextRun } from './forks/TextRun.js';
import { ButtonAction, Collapsible, HorizontalStack, Notice, Text, VerticalStack, type BadgeVariant } from '@wadeck-app/dsl-ui';

export interface DetailedNoticeProps {
  variant: BadgeVariant;
  /** ONE short plain sentence: what is wrong and what it means. Never an address, a port, a flag or a command. */
  label: string;
  /** Everything technical, folded in "Details" (addresses, ports, timeouts, commands, the whole message). One line per `\n`. Without it there is no fold. */
  details?: string;
  /** The action as a button when the page can act (Retry); the fix that needs a terminal is in the details. */
  action?: { label: string; onClick: () => void; disabled?: boolean };
}

/** A warning of the Requests page: one line, an optional button, the technical detail folded in Details and nowhere else. */
export function DetailedNotice({ variant, label, details, action }: DetailedNoticeProps) {
  return (
    <VerticalStack gap="gap-1">
      <Notice variant={variant} label={label} />
      {action !== undefined && (
        <HorizontalStack gap="gap-2" align="items-center">
          <ButtonAction label={action.label} variant="secondary" size="xs" disabled={action.disabled === true} onClick={action.onClick} />
        </HorizontalStack>
      )}
      {details !== undefined && (
        <Collapsible title="Details">
          <VerticalStack gap="gap-1">
            {details.split('\n').map((line, i) => (
              <TextRun key={i} block wrap="words">
                <Text mono size="xs" text={line} />
              </TextRun>
            ))}
          </VerticalStack>
        </Collapsible>
      )}
    </VerticalStack>
  );
}
