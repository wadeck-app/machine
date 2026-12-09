import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StickyPanel } from './StickyPanel.js';

describe('StickyPanel', () => {
  it('is a named group that stays at the left edge of a table that scrolls sideways, bounded to the screen', () => {
    render(
      <StickyPanel label="Details of ls">
        <p>fact</p>
      </StickyPanel>,
    );
    const group = screen.getByRole('group', { name: 'Details of ls' });
    expect(group.className).toContain('sticky left-0');
    expect(group.className).toContain('max-w-[calc(100vw-9rem)]');
    expect(group.textContent).toBe('fact');
  });
});
