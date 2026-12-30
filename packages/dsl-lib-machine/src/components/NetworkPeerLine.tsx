import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';

export function NetworkPeerLine({ name, addresses }: { name: string; addresses: string[] }) {
  return <Text size="sm" text={`${name}: ${addresses.join(', ')}`} />;
}
