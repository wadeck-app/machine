import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EmptyNote } from './EmptyNote.js';

describe('EmptyNote', () => {
  it('is a bordered, centred block with its content and test id', () => {
    render(<EmptyNote testId="empty">Nothing pending.</EmptyNote>);
    const el = screen.getByTestId('empty');
    expect(el.textContent).toBe('Nothing pending.');
    expect(el.className).toBe('rounded border border-border px-4 py-10 text-center text-sm text-content');
  });
});
