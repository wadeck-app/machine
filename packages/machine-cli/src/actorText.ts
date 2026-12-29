import type { ActorDefinition } from '@wadeck-app/machine-core';

/** One line per actor: the name and the start command, JSON so that nothing hides in it. */
export function actorLines(actors: readonly ActorDefinition[] | undefined, indent: string): string[] {
  return (actors ?? []).length === 0 ? [`${indent}(no actor)`] : (actors ?? []).map((a) => `${indent}${a.name}  starts ${JSON.stringify(a.command)}`);
}
