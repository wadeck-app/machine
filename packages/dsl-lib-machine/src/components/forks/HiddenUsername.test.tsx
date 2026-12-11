import React from 'react';
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HiddenUsername } from './HiddenUsername.js';

describe('HiddenUsername', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is a fixed read-only username of the given value and name, out of the tab order and hidden from assistive technology', () => {
    const { container } = render(<HiddenUsername username="the-login" name="the-login-field" />);
    const input = container.querySelector('input') as HTMLInputElement;
    expect(input.name).toBe('the-login-field');
    expect(input.value).toBe('the-login');
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute('autocomplete')).toBe('username');
    expect(input.getAttribute('tabindex')).toBe('-1');
    expect(input.getAttribute('aria-hidden')).toBe('true');
    expect(input.className).toBe('sr-only');
  });

  it('the field name defaults to "username"', () => {
    const { container } = render(<HiddenUsername username="the-login" />);
    expect((container.querySelector('input') as HTMLInputElement).name).toBe('username');
  });

  it('without a username nothing is drawn (an empty login would pair the password with nothing) and it warns once', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = render(<HiddenUsername username={'' as string} />);
    expect(container.querySelector('input')).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toMatch(/\[HiddenUsername\].*username/);
  });
});
