import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HiddenUsername } from './HiddenUsername.js';

describe('HiddenUsername', () => {
  it('is the fixed read-only username of the admin login, out of the tab order and hidden from assistive technology', () => {
    const { container } = render(<HiddenUsername />);
    const input = container.querySelector('input') as HTMLInputElement;
    expect(input.name).toBe('machine-admin-username');
    expect(input.value).toBe('machine-admin');
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute('autocomplete')).toBe('username');
    expect(input.getAttribute('tabindex')).toBe('-1');
    expect(input.getAttribute('aria-hidden')).toBe('true');
    expect(input.className).toBe('sr-only');
  });
});
