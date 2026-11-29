import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { InfoTip } from './InfoTip.js';

describe('InfoTip', () => {
	it('is a button named by its label', () => {
		render(<InfoTip label="About: Storage" text="Where the files are kept." />);
		expect(screen.getByRole('button', { name: 'About: Storage' })).toBeInTheDocument();
	});

	it('gives the text as the accessible description of the button', () => {
		render(<InfoTip label="About: Storage" text="Where the files are kept." />);
		expect(screen.getByRole('button', { name: 'About: Storage' })).toHaveAccessibleDescription('Where the files are kept.');
	});

	it('is reachable with the keyboard', async () => {
		const user = userEvent.setup();
		render(<InfoTip label="About: Storage" text="Where the files are kept." />);
		await user.tab();
		expect(screen.getByRole('button', { name: 'About: Storage' })).toHaveFocus();
	});

	it('draws the text card on keyboard focus and closes it with Escape', async () => {
		const user = userEvent.setup();
		render(<InfoTip label="About: Storage" text="Where the files are kept." />);
		await user.tab();
		expect(await screen.findByTestId('tooltip-card')).toHaveTextContent('Where the files are kept.');
		await user.keyboard('{Escape}');
		expect(screen.queryByTestId('tooltip-card')).toBeNull();
	});
});
