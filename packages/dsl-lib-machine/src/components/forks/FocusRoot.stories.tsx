import type { Meta, StoryObj } from '@storybook/react-vite';
import React from 'react';
import { ButtonAction, Text } from '@wadeck-app/dsl-ui';
import { FocusRoot } from './FocusRoot.js';

const meta: Meta<typeof FocusRoot> = { title: 'Forks/FocusRoot', component: FocusRoot };
export default meta;
type Story = StoryObj<typeof FocusRoot>;

// A plain block: no ring when a script focuses it (click the button, then press Tab: the next stop is the button, not the block).
export const Block: Story = {
  render: () => (
    <FocusRoot testId="story-block">
      <Text text="A block that a script can focus, outlined by nothing." />
    </FocusRoot>
  ),
};

// A named region: its name is what a screen reader reads when it takes the focus.
export const NamedRegion: Story = {
  render: () => (
    <FocusRoot as="section" label="Approval of laptop">
      <Text text="Approval of laptop" weight="medium" />
      <ButtonAction label="Approve" variant="primary" onClick={() => undefined} />
    </FocusRoot>
  ),
};
