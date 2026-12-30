import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';

export function NoPinState({ minutes }: { minutes: number }) {
  return <Text size="sm" text={`A window is open and closes in ${minutes} min. Its PIN is shown only once, when the window opens: close it and open a new window if you lost it.`} />;
}
