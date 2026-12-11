import React from 'react';
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShrinkableTooltip } from './ShrinkableTooltip.js';
import { TextRun } from './TextRun.js';

describe('ShrinkableTooltip', () => {
  it('wraps its child in an anchor that can shrink, and the child keeps its text', () => {
    const { container } = render(
      <ShrinkableTooltip content="the whole command" describe={false}>
        <TextRun wrap="truncate" text="the who..." />
      </ShrinkableTooltip>,
    );
    const anchor = container.firstElementChild as HTMLElement;
    expect(anchor.className).toBe('inline-flex min-w-0');
    expect(anchor.textContent).toBe('the who...');
  });

  it('caps the anchor when asked', () => {
    const { container } = render(
      <ShrinkableTooltip content="x" capped>
        <TextRun wrap="truncate" text="x" />
      </ShrinkableTooltip>,
    );
    expect((container.firstElementChild as HTMLElement).className).toBe('inline-flex min-w-0 max-w-[22rem]');
  });

  it('describes the child by default (aria-describedby) and not when describe is false', () => {
    const described = render(
      <ShrinkableTooltip content="the whole command">
        <TextRun wrap="truncate" text="cut" />
      </ShrinkableTooltip>,
    );
    expect(described.container.querySelector('[aria-describedby]')).not.toBeNull();
    const bare = render(
      <ShrinkableTooltip content="the whole command" describe={false}>
        <TextRun wrap="truncate" text="cut" />
      </ShrinkableTooltip>,
    );
    expect(bare.container.querySelector('[aria-describedby]')).toBeNull();
  });
});

describe('ShrinkableTooltip with odd input', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('an empty content draws the child alone, without a tooltip, and warns once', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = render(
      <ShrinkableTooltip content="">
        <TextRun wrap="truncate" text="cut" />
      </ShrinkableTooltip>,
    );
    expect(container.textContent).toBe('cut');
    expect(container.querySelector('[aria-describedby]')).toBeNull();
    expect(container.firstElementChild?.className ?? '').not.toContain('inline-flex');
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toMatch(/\[ShrinkableTooltip\].*content/);
  });
});
