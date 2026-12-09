import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StickyBar } from './StickyBar.js';

describe('StickyBar', () => {
  it('is a named region that holds its children and sticks to the bottom of the page', () => {
    render(
      <StickyBar label="Allow selected requests">
        <button type="button">Go</button>
      </StickyBar>,
    );
    const region = screen.getByRole('region', { name: 'Allow selected requests' });
    expect(region.className).toContain('sticky bottom-0');
    expect(region.querySelector('button')?.textContent).toBe('Go');
  });
});
