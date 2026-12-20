import type { Meta, StoryObj } from '@storybook/react-vite';
import React from 'react';
import { KeyChipFace } from './KeyChipFace.js';

const noop = () => undefined;
const meta: Meta<typeof KeyChipFace> = {
  title: 'Forks/KeyChipFace',
  component: KeyChipFace,
  args: { label: 'Admin key menu, locks in 5 minutes', time: '~5 min', timeChars: 8, warning: false, onClick: noop, onRead: noop },
};
export default meta;
type Story = StoryObj<typeof KeyChipFace>;

// More than a minute left: the time keeps the colour of the chip.
export const Unlocked: Story = {};

// Under a minute: the time sits on a surface-coloured pill (orange on the orange chip would not read). The chip keeps the SAME size as in the other state.
export const LocksSoon: Story = { args: { warning: true, time: '~40 s', label: 'Admin key menu, locks in 40 seconds' } };

// The widest time the reserved room holds.
export const LongestTime: Story = { args: { time: '~59 min', timeChars: 8 } };
