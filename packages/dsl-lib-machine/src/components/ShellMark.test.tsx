import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ShellMark } from './ShellMark.js';

// The shell of a command is drawn in ONE place, as a prompt.

describe('ShellMark', () => {
  it('draws the shell as a prompt', () => {
    render(<ShellMark shell="bash" />);
    expect(screen.getByTestId('shell-mark')).toHaveTextContent('bash $');
  });

  it('draws nothing for an empty shell', () => {
    render(<ShellMark shell="" />);
    expect(screen.queryByTestId('shell-mark')).toBeNull();
  });
});
