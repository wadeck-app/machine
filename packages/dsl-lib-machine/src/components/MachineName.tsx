import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';

/** A machine name, in monospace (the Text atom of dsl-ui). Text only: a name is never interpreted as markup. `muted` and `size` make it a secondary element of a line. */
export function MachineName({ name, muted = false, size }: { name: string; muted?: boolean; size?: 'xs' | 'sm' }) {
  return <Text mono text={name} {...(muted ? { tone: 'muted' as const } : {})} {...(size !== undefined ? { size } : {})} />;
}
