import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CommandCell } from './CommandCell.js';

// What the Command cell says of a command alias (#379 part 2): the expansion after `=`, or a muted NOTE (not an expansion) that says why there is none.

describe('CommandCell and command aliases', () => {
  it('shows the expansion after = and no note', () => {
    render(<CommandCell text="<@say> world" expanded="echo hello world" />);
    expect(screen.getByTestId('command-expanded')).toHaveTextContent('= echo hello world');
    expect(screen.queryByTestId('command-expansion-note')).toBeNull();
  });
  it('shows the note as a note: no = in front, not the expansion element', () => {
    render(<CommandCell text="<@gone> x" expansionNote="<@gone> is not defined in the last policy signed for laptop (v3)" />);
    expect(screen.getByTestId('command-expansion-note')).toHaveTextContent(/^<@gone> is not defined in the last policy signed for laptop \(v3\)$/);
    expect(screen.queryByTestId('command-expanded')).toBeNull();
  });
  it('shows nothing for a command with neither', () => {
    render(<CommandCell text="ls" />);
    expect(screen.queryByTestId('command-expanded')).toBeNull();
    expect(screen.queryByTestId('command-expansion-note')).toBeNull();
  });
});
