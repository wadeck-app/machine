import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ExpiredNotices, type ExpiredRow } from './ExpiredNotices.js';

const ROW: ExpiredRow = { id: 'n1', machine: { uuid: '11111111-1111-4111-8111-111111111111', name: 'thinkcentre' }, peerText: 'laptop', shell: 'sh', command: 'df -h', note: 'Reported by thinkcentre', };

describe('ExpiredNotices', () => {
  // A button inside a column stack stretches over the whole card (regression of the move to dsl-ui stacks, 462e943): its parent must be a row, not the column.
  it('does not stretch the Dismiss button of a row across the card', () => {
    render(<ExpiredNotices rows={[ROW]} />);
    const row = screen.getByTestId('expired-row');
    const dismiss = within(row).getByRole('button', { name: 'Dismiss' });
    expect(dismiss.parentElement?.className).not.toContain('flex-col');
  });
});
