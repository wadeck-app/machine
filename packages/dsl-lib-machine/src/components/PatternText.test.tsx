import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { PatternText } from './PatternText.js';

describe('PatternText', () => {
  it('renders a text without placeholder unchanged, with no chip', () => {
    const { container } = render(<PatternText text="orch logs job1 --tail 5" />);
    expect(container.textContent).toBe('orch logs job1 --tail 5');
    expect(screen.queryAllByTestId('pattern-chip')).toHaveLength(0);
  });

  it('shows each placeholder as a chip holding its text, and keeps the fixed words as text', () => {
    const { container } = render(<PatternText text="orch logs <job:name> --tail <n:int(1,500)>" />);
    // The tooltip keeps its description in the page for assistive technology: the text is checked around the chips, and each chip by its label.
    expect(container.textContent).toContain('orch logs <job:name>');
    expect(container.textContent).toContain(' --tail <n:int(1,500)>');
    const chips = screen.getAllByTestId('pattern-chip');
    expect(chips.map((c) => within(c).getByText(/^<.*>$/).textContent)).toEqual(['<job:name>', '<n:int(1,500)>']);
  });

  it('shows what the placeholder accepts, an example and why a value is refused, on hover', async () => {
    render(<PatternText text="orch logs <n:int(1,500)>" />);
    await userEvent.hover(screen.getByTestId('pattern-chip'));
    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toContain('a whole number from 1 to 500');
    expect(tip.textContent).toContain('Example');
    expect(tip.textContent).toContain('Anything else is refused');
  });

  it.each(['task show <id:hexid(>', 'task show <x', 'echo a > b', 'a <x:nope> b'])('shows a malformed placeholder plain as written, without throwing: %s', (text) => {
    const { container } = render(<PatternText text={text} />);
    expect(container.textContent).toBe(text);
    expect(screen.queryAllByTestId('pattern-chip')).toHaveLength(0);
  });

  it('keeps a flag prefix as plain text next to the chip', () => {
    const { container } = render(<PatternText text="journalctl --lines=<n:int(1,500)>" />);
    expect(container.textContent?.startsWith('journalctl --lines=<n:int(1,500)>')).toBe(true);
    expect(within(screen.getByTestId('pattern-chip')).getByText(/^<.*>$/).textContent).toBe('<n:int(1,500)>');
  });
});
