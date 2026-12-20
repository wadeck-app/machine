import React from 'react';
import { Badge, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { splitAliasUse } from '../lib/aliasUse.js';
import type { AliasTagVariant } from './aliasTagVariant.js';
import { PatternText } from './PatternText.js';

// The tag of a command alias an entry uses (A/B `alias-tag`, see aliasTagVariant). Never the blue of the pattern chips: orange, purple, dark or magenta, no icon, the name in the label as <@name> like the pattern chips <id:name>, and the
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
  // Short on purpose: the entry already shows what it expands to; the path, when given, is code.
  const tip = (
    <VerticalStack gap="gap-1">
      <Text size="sm" text={`Alias <@${name}>: this entry changes with it.`} />
      {expanded !== undefined && <Text mono size="xs" wrap="anywhere" text={expanded} />}
    </VerticalStack>
  );
  const common = { data: { testid: 'alias-tag', variant, place }, focusable: true } as const;
  // The name is written like the pattern chips (<id:name>): <@name>, no icon.
  const label = `<@${name}>`;
  const badge = (() => {
    switch (variant) {
      case 'badge':
      case 'inline':
        return <Badge {...common} label={label} hue="orange" />;
      case 'lead':
        return <Badge {...common} label={`alias ${label}`} hue="purple" />;
      case 'solid':
        return <Badge {...common} label={`alias ${label}`} variant="primary" tone="solid" />;
      case 'both':
        return place === 'lead' ? <Badge {...common} label="alias" hue={320} /> : <Badge {...common} label={label} hue={320} />;
    }
  })();
  return <Tooltip content={tip}>{badge}</Tooltip>;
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
