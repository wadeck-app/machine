import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CardTitle } from './CardTitle.js';

describe('CardTitle', () => {
  it('is a level-3 heading with the title as its name', () => {
    render(<CardTitle title="Reject mac?" />);
    expect(screen.getByRole('heading', { level: 3, name: 'Reject mac?' }).className).toBe('m-0 text-sm font-medium text-content');
  });
});
