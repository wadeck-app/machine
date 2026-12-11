import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmptyNote } from './EmptyNote.js';

describe('EmptyNote', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is a bordered, centred block with its content and test id', () => {
    render(<EmptyNote testId="empty">Nothing pending.</EmptyNote>);
    const el = screen.getByTestId('empty');
    expect(el.textContent).toBe('Nothing pending.');
    expect(el.className).toBe('rounded border border-border px-4 py-10 text-center text-sm text-content');
  });

  it('uses theme tokens only: no raw colour and no dark: variant', () => {
    render(<EmptyNote testId="empty">x</EmptyNote>);
    expect(screen.getByTestId('empty').className).not.toMatch(/dark:|#[0-9a-f]{3,}|\b(gray|slate|zinc|white|black)-/);
  });

  it('without content it still draws the block and warns once, naming the fix', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<EmptyNote testId="empty-odd">{null}</EmptyNote>);
    expect(screen.getByTestId('empty-odd').textContent).toBe('');
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toMatch(/\[EmptyNote\].*children/);
  });
});
