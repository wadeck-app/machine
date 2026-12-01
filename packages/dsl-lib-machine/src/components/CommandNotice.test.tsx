import { render, screen } from '@testing-library/react';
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
    const sentence = screen.getByText('machine join --resume').closest('p');
    expect(sentence?.className).toMatch(/break-words/);
    expect(screen.getByText('machine join --resume').tagName).toBe('CODE');
    expect(document.querySelector('.break-all')).toBeNull();
  });
});
