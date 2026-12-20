import type { Meta, StoryObj } from '@storybook/react-vite';
import React from 'react';
import { Badge, Text } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './LabelledStack.js';

const meta: Meta<typeof LabelledStack> = { title: 'Forks/LabelledStack', component: LabelledStack };
export default meta;
type Story = StoryObj<typeof LabelledStack>;

// A column named for the page and the tests (aria-label), with a gap.
export const NamedColumn: Story = {
  render: () => (
    <LabelledStack label="Held request" gap="2">
      <Text text="git status" mono />
      <Text text="on laptop" tone="muted" size="xs" />
    </LabelledStack>
  ),
};

// A row that wraps, with the cross axis aligned at the end and two gaps.
export const WrappingRow: Story = {
  render: () => (
    <LabelledStack direction="row" wrap align="end" gapX="6" gapY="2" justify="between">
      <Badge label="Safer mode" variant="info" tone="subtle" />
      <Text text="Asks the extension for every Allow" size="sm" />
    </LabelledStack>
  ),
};

// A paragraph with no flex (a plain block element).
export const Paragraph: Story = {
  render: () => (
    <LabelledStack as="p" direction="block" textSm muted>
      <Text text="A sentence in a plain paragraph." />
    </LabelledStack>
  ),
};

// A live region: the text that changes is read without moving the focus. Not drawn when `srOnly`.
export const LiveStatus: Story = {
  render: () => (
    <LabelledStack as="span" direction="block" role="status" live srOnly>
      Unlocked for 5 minutes
    </LabelledStack>
  ),
};

// Not drawn and not read, its fields stay mounted.
export const Hidden: Story = {
  render: () => (
    <LabelledStack direction="block" hidden testId="hidden-story">
      <Text text="Mounted, not shown." />
    </LabelledStack>
  ),
};
