import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { InvisibleIcon } from './InvisibleIcon.js';

describe('InvisibleIcon', () => {
  it('keeps the room of the icon of the same name and size, and is not seen', () => {
    const { container } = render(<InvisibleIcon name="check" size="md" />);
    const svg = container.querySelector('svg') as SVGElement;
    expect(svg.getAttribute('class')).toContain('h-4 w-4');
    expect(svg.closest('.invisible')).not.toBeNull();
  });

  it('is hidden from assistive technology and never focusable', () => {
    const { container } = render(<InvisibleIcon name="check" size="sm" />);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('[tabindex]')).toBeNull();
  });

  it('the size defaults to the one of Icon (sm)', () => {
    const { container } = render(<InvisibleIcon name="check" />);
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('h-3.5 w-3.5');
  });

  it('an unknown name does not crash: it draws no icon, the wrapper stays hidden', () => {
    const { container } = render(<InvisibleIcon name="no-such-icon" size="sm" />);
    expect(container.querySelector('svg')).toBeNull();
    expect(container.querySelector('.invisible')).not.toBeNull();
  });
});
