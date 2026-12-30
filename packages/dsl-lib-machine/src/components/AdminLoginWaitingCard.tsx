import React from 'react';
import { Card, HorizontalStack, Link, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AdminLoginState } from '../lib/adminLoginFlow.js';

/** Only an http(s) address becomes a link: the address comes from the daemon, a `javascript:` one would run in the page. Anything else stays text. */
function isWebAddress(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

export function AdminLoginWaitingCard({ state }: { state: Extract<AdminLoginState, { state: 'waiting' }> }) {
  const minutes = Math.max(1, Math.ceil((state.expiresAt - Date.now() / 1000) / 60));
  return (
    <Card padding="sm">
      <VerticalStack gap="gap-1">
        <Text size="sm" text="Code to compare in the relay console:" />
        <Text mono text={state.userCode} />
        <Text size="sm" text={state.consoleHint} />
        <HorizontalStack gap="gap-1" align="items-center" wrap>
          <Text size="sm" text="Relay page:" />
          {isWebAddress(state.verificationUrl) ? <Link href={state.verificationUrl} label={state.verificationUrl} external /> : <Text size="sm" text={state.verificationUrl} />}
        </HorizontalStack>
        <Text tone="muted" size="sm" text={`Waiting for your confirmation in the relay console. Code lives about ${minutes} min.`} />
      </VerticalStack>
    </Card>
  );
}
