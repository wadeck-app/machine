import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CommandBox } from './CommandBox.js';

describe('CommandBox', () => {
  it('shows its content as text in a box that scrolls, with the test id on the box', () => {
    render(<CommandBox testId="box">{'line 1\nline 2 <i>x</i>'}</CommandBox>);
    const el = screen.getByTestId('box');
    expect(el.textContent).toBe('line 1\nline 2 <i>x</i>');
    expect(el.querySelector('i')).toBeNull();
    expect(el.className).toBe('max-h-32 overflow-auto whitespace-pre-wrap break-all rounded border border-border px-2 py-1 text-sm');
  });
});
