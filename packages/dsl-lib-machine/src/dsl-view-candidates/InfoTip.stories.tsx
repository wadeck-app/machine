import type { Meta, StoryObj } from '@storybook/react';
import React from 'react';
import { InfoTip } from './InfoTip.js';

/**
 * @dsl-view-candidate status: incubating
 */
const meta: Meta<typeof InfoTip> = {
	title: 'Display/InfoTip',
	component: InfoTip,
	parameters: { layout: 'centered' },
};
export default meta;
type Story = StoryObj<typeof InfoTip>;

export const Default: Story = {
	args: { label: 'About: Storage', text: 'Where the files are kept. Changing it moves nothing that already exists.' },
};

export const NextToText: Story = {
	render: () => (
		<span className="flex items-center gap-1 text-sm text-content">
			Storage location
			<InfoTip label="About: Storage location" text="Hover or focus the button to read this. Escape closes it." />
		</span>
	),
};
