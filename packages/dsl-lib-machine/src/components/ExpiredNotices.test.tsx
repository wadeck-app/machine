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

// #321 WP8: variant B draws the section closed, one title with the count, a row = command + from/to + Dismiss, one short tip instead of the explainer and the cards' sentences.
describe('ExpiredNotices collapsed (#321)', () => {
  const ROW2: ExpiredRow = { ...ROW, id: 'n2', command: 'uptime' };
  const words = (s: string): number => s.trim().split(/\s+/).length;

  it('is a closed Collapsible "Expired (N)": no row, no sentence until it is opened', () => {
    render(<ExpiredNotices collapsed rows={[ROW, ROW2]} />);
    expect(screen.getByRole('button', { name: /Expired \(2\)/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('expired-row')).toBeNull();
    expect(screen.queryByText(/The deadline of these held requests/)).toBeNull();
  });

  it('draws nothing without a row', () => {
    const { container } = render(<ExpiredNotices collapsed rows={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('opened: a row is the command, from/to and an icon-only Dismiss, without the per-card sentences', async () => {
    render(<ExpiredNotices collapsed rows={[ROW]} />);
    await userEvent.click(screen.getByRole('button', { name: /Expired \(1\)/ }));
    const row = screen.getByTestId('expired-row');
    expect(row).toHaveTextContent('df -h');
    expect(row).toHaveTextContent('laptop');
    expect(row).toHaveTextContent('thinkcentre');
    expect(row).not.toHaveTextContent('expired, no end notice received');
    expect(row).not.toHaveTextContent('Reported by thinkcentre');
    expect(within(row).getByRole('button', { name: 'Dismiss df -h' }).textContent).toBe('');
  });

  it('has ONE tip of at most 10 words, and no 33-word explainer', async () => {
    render(<ExpiredNotices collapsed rows={[ROW]} />);
    await userEvent.click(screen.getByRole('button', { name: /Expired \(1\)/ }));
    expect(screen.queryByText(/never said how they ended/)).toBeNull();
    const tip = screen.getByRole('button', { name: /About expired requests/ });
    await userEvent.hover(tip);
    const text = (await screen.findAllByRole('tooltip'))[0]?.textContent ?? '';
    expect(words(text)).toBeLessThanOrEqual(10);
    expect(text.length).toBeGreaterThan(0);
  });
});
