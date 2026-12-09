import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BlockTitle } from './BlockTitle.js';

describe('BlockTitle', () => {
  it('is a level-3 heading', () => {
    render(<BlockTitle title="Answered just now" />);
    expect(screen.getByRole('heading', { level: 3, name: 'Answered just now' })).not.toBeNull();
  });

  it('shows the hint under the heading when given, and nothing else', () => {
    const { container } = render(<BlockTitle title="A caller is waiting now" hint="Allow answers it at once." />);
    expect(container.textContent).toBe('A caller is waiting now' + 'Allow answers it at once.');
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('A caller is waiting now');
  });
});
