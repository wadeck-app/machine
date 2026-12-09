import React from 'react';
import { describePlaceholder, splitTypedText } from '@wadeck-app/machine-webcrypto';
import { Badge, Text, Tooltip } from '@wadeck-app/dsl-ui';

/**
 * @fork
 * @upstream none
 * @lacks a command text where each typed placeholder is a chip whose tooltip says what it accepts, an example and why a value is refused; the parser of typed entries is domain code
 * @considered Text, Badge, Tooltip
 */

// A command text where each typed placeholder (`<name:type(args)>`) is a chip with a tooltip: what it accepts, an example, why a value is refused.
// The placeholders are found by the parser of typed entries (machine-webcrypto, a copy of machine-core), never by a grammar of the UI.
// A text without placeholder, or with a malformed one, renders as the plain text it is: nothing is hidden and nothing throws.
// The text is untrusted (a caller wrote it): text nodes only, never interpreted.

export interface PatternTextProps {
  text: string;
  /** Monospace for the plain parts, like a command (default true). */
  mono?: boolean;
  /** Size of the text, as the Text component. */
  size?: 'inherit' | 'xs' | 'sm';
}

export function PatternText({ text, mono = true, size = 'inherit' }: PatternTextProps) {
  const segments = splitTypedText(text);
  if (!segments.some((s) => s.kind === 'placeholder')) {
    return <Text mono={mono} size={size} text={text} />;
  }
  return (
    <span data-testid="pattern-text">
      {segments.map((segment, i) => {
        if (segment.kind === 'text') {
          return <Text key={i} mono={mono} size={size} text={segment.text} />;
        }
        // 'windows' is the strictest platform: the example is valid on every target.
        const d = describePlaceholder(segment.spec, 'windows');
        return (
          <span key={i} data-testid="pattern-chip">
            <Tooltip
              rows={[
                { label: 'Accepts', value: d.accepts },
                { label: 'Example', value: d.example },
                { label: 'Refused', value: d.refusal },
              ]}
              maxWidth="sm"
            >
              <Badge label={segment.text} variant="info" tone="subtle" />
            </Tooltip>
          </span>
        );
      })}
    </span>
  );
}
