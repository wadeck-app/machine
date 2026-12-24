// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The signature has its own tests (InlineAllow*.test.tsx): only the line of the card is looked at here.
vi.mock('./InlineAllow.js', () => ({ InlineAllow: () => <div data-testid="inline-allow" /> }));

import { RowAllow } from './RowAllow.js';

const base = {
  machine: { uuid: 'u1', name: 'thinkcentre' },
  saferMode: false,
  api: {} as never,
  onEvent: () => undefined,
  onClose: () => undefined,
  onDone: () => undefined,
};
const row = (countText?: string) => ({ shell: 'sh', command: 'df -h', ...(countText !== undefined ? { countText } : {}) });

afterEach(cleanup);

describe('RowAllow: a command asked many times with a lifetime that will be refused again', () => {
  it('shows the hint once, next to the lifetime', () => {
    render(<RowAllow {...base} row={row('105 times')} lifetimeId="once" />);
    expect(screen.getAllByText('Asked 105 times: one use will be refused again. Pick a longer lifetime.')).toHaveLength(1);
  });
  it('shows nothing for a longer lifetime, a rare command or a row without count', () => {
    render(<RowAllow {...base} row={row('105 times')} lifetimeId="1d" />);
    expect(screen.queryByText(/Pick a longer lifetime/)).toBeNull();
    cleanup();
    render(<RowAllow {...base} row={row('2 times')} lifetimeId="once" />);
    expect(screen.queryByText(/Pick a longer lifetime/)).toBeNull();
    cleanup();
    render(<RowAllow {...base} row={row()} lifetimeId="once" />);
    expect(screen.queryByText(/Pick a longer lifetime/)).toBeNull();
  });
});

// MACH-216 (T9): the signing form opens below a long table: the page brings it into view, whatever the way to sign (no field to focus with the key held or the extension).
describe('RowAllow: placement', () => {
  it('scrolls the card into view when it opens', () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true });
    try {
      render(<RowAllow {...base} row={row()} lifetimeId="once" />);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('does not fail where the browser cannot scroll an element', () => {
    expect(() => render(<RowAllow {...base} row={row()} lifetimeId="once" />)).not.toThrow();
  });
});
