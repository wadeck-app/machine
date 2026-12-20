import React from 'react';
import { AbDock, useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';

// A/B test `alias-tag` (2026-12-20): how an entry of a set shows that it USES a command alias. The pattern chip `<id:name>` is blue; this tag must not look like it. The choice is kept in the
// localStorage of the browser (`ab.alias-tag`, the dsl-ui store) and read by every entry row; the dock is drawn by the module itself when the host has none (the prod app). The losing variants are deleted
// once the user picked.

export type AliasTagVariant = 'badge' | 'inline' | 'lead' | 'solid' | 'both';

const OPTIONS = {
  badge: { label: '1 Badge', hint: 'Orange chip with a link icon and the alias name, after the text, with the other badges of the row.' },
  inline: { label: '2 Inline', hint: 'The token <@name> in the command is replaced by an orange chip with a link icon, like the blue pattern chips but another colour.' },
  lead: { label: '3 Lead', hint: 'Purple chip "alias name" with a plug icon before the command, right after the shell prompt.' },
  solid: { label: '4 Solid', hint: 'Solid filled chip "alias name" (the accent colour of the app) with a fork icon, after the text: the strongest one.' },
  both: { label: '5 Both', hint: 'Magenta chip "alias" before the command AND the token <@name> replaced by a magenta chip inside it.' },
} as const;

const SPEC = { id: 'alias-tag', label: 'Alias tag', initial: 'inline', options: OPTIONS } as const;

/** The variant to draw, read in every entry row (the choice is shared through the storage, also between the rows of one page). */
export function useAliasTagVariant(): AliasTagVariant {
  return useAbTest<AliasTagVariant>(SPEC).value;
}

/**
 * The switcher, mounted once by the table of the Requests page when it has a set. With the dock of the host on (dev server) the test goes to it; without one (the app as installed) the module draws
 * the standard dock itself, bottom centre.
 */
export function AliasTagDock() {
  const test = useAbTest<AliasTagVariant>(SPEC);
  const host = useAbExperiments();
  useRegisterAbTests([test]);
  if (host?.enabled === true) return null;
  return <AbDock tests={[test]} enabled />;
}
