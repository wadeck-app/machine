import type { Meta, StoryObj } from '@storybook/react-vite';
import React from 'react';
import { SecurityCodeCompare } from './SecurityCodeCompare.js';

const noop = () => undefined;
const meta: Meta<typeof SecurityCodeCompare> = {
  title: 'Forks/SecurityCodeCompare',
  component: SecurityCodeCompare,
  args: { code: '12345 67890 24680 13579 11223', name: 'laptop' },
};
export default meta;
type Story = StoryObj<typeof SecurityCodeCompare>;

// The code only, with no button: a code read again later.
export const CodeOnly: Story = {};

// Both buttons: the person compares the two screens.
export const Asking: Story = { args: { onMatch: noop, onDiffer: noop } };

// The person already answered: the buttons are gone.
export const Answered: Story = { args: { onMatch: noop, onDiffer: noop, answered: true } };

// The documents are not delivered yet: one line says why, no button, the code stays readable.
export const HeldBack: Story = { args: { onMatch: noop, onDiffer: noop, heldBack: 'The documents are not delivered to laptop yet: wait for the delivery before comparing.' } };

// A code that is not five groups of five digits is shown as it is.
export const UnexpectedShape: Story = { args: { code: 'not a code' } };
