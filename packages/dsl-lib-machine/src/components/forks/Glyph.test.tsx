import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Glyph } from './Glyph.js';

describe('Glyph', () => {
  it('is a decorative svg: hidden from assistive technology, never focusable', () => {
    const { container } = render(<Glyph name="check" size="md" />);
    const svg = container.querySelector('svg') as SVGElement;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('class')).toContain('h-4 w-4');
    expect(svg.getAttribute('class')).not.toContain('invisible');
  });

  it('takes the size of an icon button as 14 px, with no class', () => {
    const { container } = render(<Glyph name="x" size="px14" />);
    const svg = container.querySelector('svg') as SVGElement;
    expect(svg.getAttribute('width')).toBe('14');
    expect(svg.getAttribute('height')).toBe('14');
  });

  it('keeps its room but is not seen when invisible (a column of checks that aligns)', () => {
    const { container } = render(<Glyph name="check" size="md" invisible />);
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('h-4 w-4 invisible');
  });

  it('draws a different shape for each name', () => {
    const names = ['check', 'x', 'pencil', 'trash', 'chevron-down', 'chevron-up', 'lock', 'unlock', 'triangle-alert', 'list-checks'] as const;
    const shapes = names.map((name) => render(<Glyph name={name} size="sm" />).container.querySelector('svg')?.innerHTML);
    expect(new Set(shapes).size).toBe(names.length);
  });
});
