import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ExpiredNotices, type ExpiredRow } from './ExpiredNotices.js';

const ROW: ExpiredRow = { id: 'n1', machine: { uuid: '11111111-1111-4111-8111-111111111111', name: 'thinkcentre' }, peerText: 'laptop', shell: 'sh', command: 'df -h', note: 'Reported by thinkcentre', };

describe('ExpiredNotices', () => {
  // A button inside a column stack stretches over the whole card (regression of the move to dsl-ui stacks, 462e943): its parent must be a row, not the column.
  it('does not stretch the Dismiss button of a row across the card', () => {
    render(<ExpiredNotices rows={[ROW]} />);
    const row = screen.getByTestId('expired-row');
    const dismiss = within(row).getByRole('button', { name: 'Dismiss df -h' });
    expect(dismiss.parentElement?.className).not.toContain('flex-col');
  });
});

describe('ExpiredNotices icon-only Dismiss (#294)', () => {
  // The row already says which request (listitem "Expired request <command>"); the button name repeats it for a screen reader listing buttons.
  it('shows only an icon, named after the command, with the visible label as its tooltip', async () => {
    render(<ExpiredNotices rows={[ROW]} />);
    const dismiss = within(screen.getByTestId('expired-row')).getByRole('button', { name: 'Dismiss df -h' });
    expect(dismiss.textContent).toBe('');
    expect(dismiss.querySelector('svg')).not.toBeNull();
    await userEvent.hover(dismiss);
    expect((await screen.findAllByRole('tooltip')).map((n) => n.textContent)).toContain('Dismiss');
  });
});
