import React from 'react';
import { Badge } from '@wadeck-app/dsl-ui';
import { splitAliasUse } from '../lib/aliasUse.js';
import type { AliasTagVariant } from './aliasTagVariant.js';
import { PatternText } from './PatternText.js';

// The tag of a command alias an entry uses (A/B `alias-tag`, see aliasTagVariant). Never the blue of the pattern chips: orange, purple, dark or magenta, always with a link-like icon and the
// name in the label (the colour is never the only signal). Where a variant puts its tags: `lead` before the command, `inline` in place of the token, `end` with the badges of the row.

export type AliasTagPlace = 'lead' | 'inline' | 'end';

/** Which places a variant draws a tag in. */
export function aliasTagPlaces(variant: AliasTagVariant): readonly AliasTagPlace[] {
  switch (variant) {
    case 'badge':
    case 'solid':
      return ['end'];
    case 'inline':
      return ['inline'];
    case 'lead':
      return ['lead'];
    case 'both':
      return ['lead', 'inline'];
  }
}

export interface AliasTagProps {
  name: string;
  variant: AliasTagVariant;
  place: AliasTagPlace;
  /** What the alias runs, when the page knows it (the tooltip says it). */
  expanded?: string | undefined;
}

export function AliasTag({ name, variant, place, expanded }: AliasTagProps) {
  const title = `Command alias <@${name}>: this entry follows it, if the alias changes this entry changes with it.${expanded !== undefined ? ` The whole entry runs: ${expanded}` : ''}`;
  const common = { data: { testid: 'alias-tag', variant, place }, title, focusable: true } as const;
  switch (variant) {
    case 'badge':
      return <Badge {...common} label={`@${name}`} hue="orange" icon="link" />;
    case 'inline':
      return <Badge {...common} label={`@${name}`} hue="orange" icon="link" />;
    case 'lead':
      return <Badge {...common} label={`alias ${name}`} hue="purple" icon="plug" />;
    case 'solid':
      return <Badge {...common} label={`alias ${name}`} variant="primary" tone="solid" icon="git-fork" />;
    case 'both':
      return place === 'lead' ? <Badge {...common} label="alias" hue={320} icon="link" /> : <Badge {...common} label={`@${name}`} hue={320} icon="link" />;
  }
}

/** The tags of an entry in ONE place, one per alias it uses (the `both` variant has a single mark before the command, the names are inline). */
export function AliasUseTags({ names, variant, place, expanded }: { names: readonly string[]; variant: AliasTagVariant; place: Exclude<AliasTagPlace, 'inline'>; expanded?: string | undefined }) {
  if (!aliasTagPlaces(variant).includes(place) || names.length === 0) return null;
  const shown = variant === 'both' ? names.slice(0, 1) : names;
  return (
    <>
      {shown.map((n) => (
        <AliasTag key={n} name={n} variant={variant} place={place} expanded={expanded} />
      ))}
    </>
  );
}

/** The text of an entry: the plain command, or (variants that draw the tag inline) the command with each `<@name>` token replaced by its tag. The other parts keep the typed-placeholder chips. */
export function AliasUseText({ text, variant, expanded }: { text: string; variant: AliasTagVariant; expanded?: string | undefined }) {
  const parts = splitAliasUse(text);
  if (!aliasTagPlaces(variant).includes('inline') || !parts.some((p) => p.kind === 'alias')) return <PatternText size="sm" text={text} />;
  return (
    <>
      {parts.map((p, i) => (p.kind === 'alias' ? <AliasTag key={i} name={p.name} variant={variant} place="inline" expanded={expanded} /> : <PatternText key={i} size="sm" text={p.text} />))}
    </>
  );
}
