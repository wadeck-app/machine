import { useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';

// A/B test `actor-declaration` (MACH-329): how the admin SEES an actor declaration when signing it. Display only, on sample data: the actor feature does not exist.
// Same pattern as allowedDetailVariant.ts. No variant is deleted before the user picks.

export type ActorDeclarationVariant = 'risk' | 'table' | 'cards' | 'signature' | 'walkthrough';

const OPTIONS = {
  risk: { label: '1 Risk first', hint: 'What to check comes first (code that runs, broad text, large limits); the rest is folded.' },
  table: { label: '2 Table', hint: 'One table per actor, one row per field: everything visible, nothing to open.' },
  cards: { label: '3 Cards', hint: 'One tab per actor, one card per message with its own risk count.' },
  signature: { label: '4 Signature', hint: 'Compact, code-like: each message written as a typed function.' },
  walkthrough: { label: '5 Walkthrough', hint: 'One question per step (code, free text, limits, all), then sign.' },
} as const;

const SPEC = { id: 'actor-declaration', label: 'Actor declaration (sample)', initial: 'risk', options: OPTIONS } as const;

/** The variant to draw, or null where the host has no dock (the app as installed): the sample is then not shown at all. */
export function useActorDeclarationVariant(): ActorDeclarationVariant | null {
  const test = useAbTest<ActorDeclarationVariant>(SPEC);
  const host = useAbExperiments();
  useRegisterAbTests([test]);
  return host?.enabled === true ? test.value : null;
}
