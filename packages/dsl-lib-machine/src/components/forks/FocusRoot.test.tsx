import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FocusRoot } from './FocusRoot.js';

describe('FocusRoot', () => {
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
});
