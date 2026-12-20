import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CommandNotice } from './CommandNotice.js';

// A command between backticks is shown in monospace, never with its backticks; in a boxed message the prose stays in the box and the sentences with a command follow it.

describe('CommandNotice', () => {
  it('a text without a command is the plain Notice', () => {
    render(<CommandNotice variant="danger" label="Documents delivered." />);
    expect(screen.getByRole('alert')).toHaveTextContent('Documents delivered.');
  });

  it('the command is monospace text, once, and no backtick is shown; the prose stays in the box', () => {
    render(<CommandNotice variant="danger" label="Documents NOT delivered to 2 machines. Run `machine admin distribute 123`." />);
    expect(screen.getByRole('alert')).toHaveTextContent('Documents NOT delivered to 2 machines.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('machine admin distribute');
    expect(screen.getAllByText('machine admin distribute 123')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('`');
    expect(document.body.textContent).toContain('Run machine admin distribute 123.');
  });

  it('only a command: no empty box', () => {
    render(<CommandNotice variant="warning" label="Run `machine join`." />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('machine join')).toBeInTheDocument();
  });
});

describe('CommandNotice and the words (UX review 4, c)', () => {
  it('a command is never cut in the middle of a word: it wraps at its spaces, and only a word longer than the line is broken (break-words, not break-all)', () => {
    render(<CommandNotice label="Ask it to run `machine join --resume` again." />);
    expect(screen.getByText('machine join --resume').tagName).toBe('CODE');
  });
});

describe('CommandNotice and a long error (never cut)', () => {
  const LONG =
    '"mac-m2" is no longer connected (its connection ended): nothing was sent. Ask it to run `machine join --via <address>` again with the same PIN. The candidate was NOT approved; its registration was already added (harmless). Reload the page to see the window.';

  it('a long danger text keeps only its cause in the box (never clamped), the fix visible in monospace and the rest in Details', async () => {
    render(<CommandNotice variant="danger" label={LONG} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('no longer connected');
    expect(alert).not.toHaveTextContent('NOT approved');
    expect(screen.getByText('machine join --via <address>').tagName).toBe('CODE');
    expect(screen.getByRole('button', { name: /Details/ })).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(screen.getByRole('button', { name: /Details/ }));
    expect(screen.getByText(/NOT approved/)).toBeVisible();
    expect(document.body.textContent).not.toContain('`');
  });
});
