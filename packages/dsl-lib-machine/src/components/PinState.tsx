import React from 'react';
import { CodeBlock, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { joinCommand, type IntroductionOpened } from '../lib/introductionFlow.js';
import { CommandNotice } from './CommandNotice.js';

export function PinState({ opened, minutes }: { opened: IntroductionOpened; minutes: number }) {
  return (
    <VerticalStack gap="gap-2">
      <Text size="sm" text="Type this PIN on the new machine. It is shown only once." />
      <Text mono size="lg" weight="bold" text={opened.pin} />
      <Text tone="muted" size="sm" text={`Closes in ${minutes} min. One use: the window closes after 3 wrong PINs or at the first decision.`} />
      {opened.addresses.length > 0 ? (
        <VerticalStack gap="gap-1">
          <Text size="sm" text={opened.addresses.length === 1 ? 'On the new machine run:' : 'On the new machine run one of these (the first address that works):'} />
          {opened.addresses.map((address) => (
            // The Copy sits after the command on the same line; a failed copy says why inside CodeBlock.
            <CodeBlock key={address} text={joinCommand(address)} wrap copyPlacement="end" copyLabel={opened.addresses.length === 1 ? 'Copy' : `Copy command for ${address}`} />
          ))}
        </VerticalStack>
      ) : (
        <CommandNotice variant="warning" label={opened.addressProblem ?? 'This machine listed no address: connect it to the network, then open a new window.'} />
      )}
      {opened.addresses.length > 0 && opened.addressProblem !== undefined && <CommandNotice variant="warning" label={opened.addressProblem} />}
      <Text tone="muted" size="sm" text="Opening the window needs no passphrase: you approve the machine after it joins, with the admin key." />
    </VerticalStack>
  );
}
