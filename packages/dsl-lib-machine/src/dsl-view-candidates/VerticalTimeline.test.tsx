import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDevWarnings } from './devWarn.js';
import { VerticalTimeline, type TimelineStep } from './VerticalTimeline.js';

const STEPS: TimelineStep[] = [
	{ id: 'upload', title: 'Upload received', status: 'done', info: 'The file arrived complete.' },
	{ id: 'scan', title: 'Scan', status: 'current', description: '3 of 8 pages checked', info: 'Runs once per file.' },
	{ id: 'publish', title: 'Publish', status: 'todo' },
];

beforeEach(() => {
	resetDevWarnings();
});

describe('VerticalTimeline', () => {
	it('lists every step in order with its title, in a named list', () => {
		render(<VerticalTimeline steps={STEPS} />);
		expect(screen.getByRole('list', { name: 'Steps' })).toBeInTheDocument();
		const items = screen.getAllByRole('listitem');
		expect(items).toHaveLength(3);
		expect(items[0]).toHaveTextContent(/^Upload received/);
		expect(items[1]).toHaveTextContent(/^Scan/);
		expect(items[2]).toHaveTextContent(/^Publish/);
	});

	it('names the list from ariaLabel', () => {
		render(<VerticalTimeline steps={STEPS} ariaLabel="Import progress" />);
		expect(screen.getByRole('list', { name: 'Import progress' })).toBeInTheDocument();
	});

	it('writes every status and marks only the current step with aria-current', () => {
		render(<VerticalTimeline steps={STEPS} />);
		const items = screen.getAllByRole('listitem');
		expect(items.map(li => li.getAttribute('data-status'))).toEqual(['done', 'current', 'todo']);
		expect(items.map(li => li.getAttribute('aria-current'))).toEqual([null, 'step', null]);
		expect(within(items[0]!).getByText('Done')).toBeInTheDocument();
		expect(within(items[1]!).getByText('Current')).toBeInTheDocument();
		expect(within(items[2]!).getByText('To do')).toBeInTheDocument();
	});

	it('takes the written statuses from statusLabels, keeping the default of a state it does not name', () => {
		render(<VerticalTimeline steps={STEPS} statusLabels={{ done: 'Finished' }} />);
		const items = screen.getAllByRole('listitem');
		expect(within(items[0]!).getByText('Finished')).toBeInTheDocument();
		expect(within(items[1]!).getByText('Current')).toBeInTheDocument();
	});

	it('shows the description of a step', () => {
		render(<VerticalTimeline steps={STEPS} />);
		expect(screen.getByText('3 of 8 pages checked')).toBeInTheDocument();
	});

	it('gives the info text as the description of a named "i" button, and no button for a step without info', () => {
		render(<VerticalTimeline steps={STEPS} />);
		expect(screen.getByRole('button', { name: 'About: Scan' })).toHaveAccessibleDescription('Runs once per file.');
		expect(screen.getAllByRole('button')).toHaveLength(2);
	});

	it('names the "i" button with infoLabel when given', () => {
		render(<VerticalTimeline steps={STEPS} infoLabel={title => `Help: ${title}`} />);
		expect(screen.getByRole('button', { name: 'Help: Scan' })).toBeInTheDocument();
	});

	it('reaches the "i" buttons with the keyboard, in step order', async () => {
		const user = userEvent.setup();
		render(<VerticalTimeline steps={STEPS} />);
		await user.tab();
		expect(screen.getByRole('button', { name: 'About: Upload received' })).toHaveFocus();
		await user.tab();
		expect(screen.getByRole('button', { name: 'About: Scan' })).toHaveFocus();
	});

	it('draws a distinct marker per state with semantic tokens, never a palette class or a hex value', () => {
		const { container } = render(<VerticalTimeline steps={STEPS} />);
		const markers = Array.from(container.querySelectorAll('[data-part="marker"]'));
		expect(markers).toHaveLength(3);
		expect(new Set(markers.map(marker => marker.className)).size).toBe(3);
		for (const marker of markers) {
			expect(marker.className).not.toMatch(/\b(?:bg|text|border)-(?:red|green|blue|gray|slate|zinc|neutral)-\d{2,3}\b/);
			expect(marker.className).not.toMatch(/#[0-9a-f]{3,8}\b/i);
			expect(marker.className).not.toMatch(/\bdark:/);
		}
	});

	it('draws a connector between steps, none after the last one', () => {
		const { container } = render(<VerticalTimeline steps={STEPS} />);
		expect(container.querySelectorAll('[data-part="connector"]')).toHaveLength(2);
	});

	it('renders nothing and warns once for an empty list', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { container, rerender } = render(<VerticalTimeline steps={[]} />);
		rerender(<VerticalTimeline steps={[]} />);
		expect(container).toBeEmptyDOMElement();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]![0]).toMatch(/no step given.*non-empty "steps"/);
	});

	it('renders nothing and warns for a value that is not a list', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { container } = render(<VerticalTimeline steps={undefined as unknown as TimelineStep[]} />);
		expect(container).toBeEmptyDOMElement();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('shows an unknown status as "To do" and warns once', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		render(<VerticalTimeline steps={[{ id: 'x', title: 'Odd', status: 'weird' as unknown as TimelineStep['status'] }]} />);
		const item = screen.getByRole('listitem');
		expect(item.getAttribute('data-status')).toBe('todo');
		expect(within(item).getByText('To do')).toBeInTheDocument();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]![0]).toMatch(/step "x" has status "weird"/);
	});

	it('keeps both steps of a repeated id and warns once', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		render(<VerticalTimeline steps={[{ id: 'a', title: 'First', status: 'done' }, { id: 'a', title: 'Second', status: 'todo' }]} />);
		expect(screen.getAllByRole('listitem')).toHaveLength(2);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]![0]).toMatch(/duplicate step id "a"/);
	});
});
