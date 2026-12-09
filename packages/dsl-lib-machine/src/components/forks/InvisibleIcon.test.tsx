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
});
