import type { Meta, StoryObj } from '@storybook/react';
import type React from 'react';
import { ThemeScope } from '@wadeck-app/dsl-ui';
import { VerticalTimeline, type TimelineStep } from './VerticalTimeline.js';

/**
 * @dsl-view-candidate status: incubating
 */
const meta: Meta<typeof VerticalTimeline> = {
	title: 'Display/VerticalTimeline',
	component: VerticalTimeline,
	parameters: { layout: 'centered' },
};
export default meta;
type Story = StoryObj<typeof VerticalTimeline>;

// One scope per story, none above it: a story that is dark must not sit inside a light scope as well.
const inLight = (Story: () => React.ReactElement) => (
	<ThemeScope theme="light" surface="page" className="p-6">
		<Story />
	</ThemeScope>
);
const inDark = (Story: () => React.ReactElement) => (
	<ThemeScope theme="dark" surface="page" className="p-6">
		<Story />
	</ThemeScope>
);

const STEPS: TimelineStep[] = [
	{ id: 'upload', title: 'Upload received', status: 'done', info: 'The file arrived complete.' },
	{ id: 'scan', title: 'Scan', status: 'current', description: '3 of 8 pages checked', info: 'Runs once per file.' },
	{ id: 'publish', title: 'Publish', status: 'todo' },
];

export const Default: Story = {
	decorators: [inLight],
	args: { steps: STEPS },
};

export const Dark: Story = {
	decorators: [inDark],
	args: { steps: STEPS },
};

export const AllDone: Story = {
	decorators: [inLight],
	args: { steps: STEPS.map(step => ({ ...step, status: 'done' as const })) },
};

export const TranslatedLabels: Story = {
	decorators: [inLight],
	args: {
		steps: STEPS,
		ariaLabel: 'Etapes',
		statusLabels: { done: 'Termine', current: 'En cours', todo: 'A faire' },
		infoLabel: title => `A propos : ${title}`,
	},
};
