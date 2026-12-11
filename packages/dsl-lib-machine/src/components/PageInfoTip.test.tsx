import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PageInfoTip } from './PageInfoTip.js';
import { HeaderActionsHost } from '../testHeaderActions.js';
import { describedTip, wordCount } from '../testTooltip.js';

describe('PageInfoTip', () => {
  it('is an info button named by its label, in the header row, whose tooltip says what the page is for', () => {
    render(<PageInfoTip label="About: Requests" text="Commands peers asked to run. Allow signs a policy in your browser." />, { wrapper: HeaderActionsHost });
    const button = screen.getByRole('button', { name: 'About: Requests' });
    expect(describedTip(button)).toBe('Commands peers asked to run. Allow signs a policy in your browser.');
    expect(wordCount(describedTip(button))).toBeLessThanOrEqual(12);
  });
});
