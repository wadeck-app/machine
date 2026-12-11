import React from 'react';
import { ButtonAction, FieldText, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { NAME_RULE } from '../lib/renameFlow.js';
import type { AliasPreview } from '../lib/aliasesFlow.js';
import { LabelledStack } from './forks/LabelledStack.js';

export interface AliasesFormBodyProps {
  machineName: string;
  /** The aliases this machine has. */
  entries: Array<{ alias: string }>;
  field: React.Ref<HTMLInputElement>;
  alias: string;
  typed: string;
  /** What the plan says about the typed alias (undefined: nothing typed). */
  preview: AliasPreview | undefined;
  /** Something typed that cannot be saved: the reason is under the field. */
  problem: string | undefined;
  onAlias: (value: string) => void;
  onRemove: (alias: string) => void;
}

/** The content of the Aliases form: the help line, the aliases of the machine with Remove, and the field of the new alias. */
export function AliasesFormBody({ machineName, entries, field, alias, typed, preview, problem, onAlias, onRemove }: AliasesFormBodyProps) {
  return (
    <>
      {/* Plain text, not a Notice: it is a help line, and a Notice of this length offers a "Show more" that hides nothing. */}
      <Text size="sm" text={`A network alias means ${machineName} on every machine of the network. It is never a right: it only decides which machine a name means.`} />
      {entries.length === 0 ? (
        <Text size="sm" tone="muted" text="No network alias yet: add one below." />
      ) : (
        <LabelledStack as="ul" label={`Aliases of ${machineName}`} gap="2" textSm>
          {entries.map((e) => (
            <HorizontalStack as="li" key={e.alias} align="items-center" justify="justify-between" gap="gap-3">
              <LabelledStack as="span" direction="block" grow>
                <Text mono text={e.alias} />
              </LabelledStack>
              <LabelledStack as="span" direction="block" noShrink>
                <ButtonAction label="Remove" ariaLabel={`Remove alias ${e.alias}`} variant="danger-outline" size="xs" onClick={() => onRemove(e.alias)} />
              </LabelledStack>
            </HorizontalStack>
          ))}
        </LabelledStack>
      )}
      <VerticalStack gap="gap-2">
        <FieldText
          ref={field}
          label="Alias"
          description={NAME_RULE}
          name="machine-network-alias"
          autoComplete="off"
          maxLength={64}
          value={alias}
          onChange={onAlias}
          {...(problem === undefined ? {} : { error: problem })}
        />
        {preview?.ok === true && preview.changed && <Text size="sm" text={`Will be saved as: ${preview.alias}${typed === preview.alias ? '' : ` (you typed "${typed}")`}`} />}
      </VerticalStack>
    </>
  );
}
