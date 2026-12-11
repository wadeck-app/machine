import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FocusRoot } from './FocusRoot.js';

describe('FocusRoot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is a div that can take the programmatic focus and draws no ring, with the test id on the element', () => {
    const ref = React.createRef<HTMLElement>();
    render(<FocusRoot ref={ref} testId="root">x</FocusRoot>);
    const el = screen.getByTestId('root');
    expect(el.tagName).toBe('DIV');
    expect(ref.current).toBe(el);
    expect(el.getAttribute('tabindex')).toBe('-1');
    expect(el.className).toBe('focus:outline-none');
    expect(el.hasAttribute('aria-label')).toBe(false);
    ref.current?.focus();
    expect(document.activeElement).toBe(el);
  });

  it('is a named section when asked', () => {
    render(<FocusRoot as="section" label="Approval of mac">x</FocusRoot>);
    expect(screen.getByRole('region', { name: 'Approval of mac' }).tagName).toBe('SECTION');
  });

  it('is not in the tab order: only a script gives it the focus', () => {
    render(<FocusRoot testId="root">x</FocusRoot>);
    expect(screen.getByTestId('root').tabIndex).toBe(-1);
  });

  it('an element name it does not know becomes a div and warns once, naming the accepted values', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<FocusRoot {...({ as: 'script' } as object)} testId="odd">x</FocusRoot>);
    expect(screen.getByTestId('odd').tagName).toBe('DIV');
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toMatch(/\[FocusRoot\].*"div".*"section"/);
  });
});
