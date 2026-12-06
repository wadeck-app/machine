import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AllowStyleSwitch } from './AllowStyleSwitch.js';

describe('AllowStyleSwitch', () => {
  it('is a radiogroup with Dialog and Inline (the dsl-ui RadioGroup), the current one checked', () => {
    render(<AllowStyleSwitch value="inline" onChange={() => undefined} />);
    expect(screen.getByRole('radiogroup', { name: 'Allow style' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Inline' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Dialog' })).not.toBeChecked();
  });

  // dsl-ui 2026.12.6-457 draws each radio as a lucide icon (Circle / CircleDot, aria-hidden, h-5 w-5 since 458): an SVG has a size and a viewBox, so it is centred at any
  // browser zoom (the former ring + dot span was not). jsdom has no layout: the structure is asserted here, the look is measured in the real browser.
  it('each radio renders an icon: the checked one the CircleDot, the other one the Circle, both hidden from assistive technology', () => {
    render(<AllowStyleSwitch value="inline" onChange={() => undefined} />);
    const checkedIcon = screen.getByRole('radio', { name: 'Inline' }).querySelector('svg');
    const otherIcon = screen.getByRole('radio', { name: 'Dialog' }).querySelector('svg');
    expect(checkedIcon).not.toBeNull();
    expect(otherIcon).not.toBeNull();
    expect(checkedIcon!.getAttribute('class')).toMatch(/lucide-circle-dot/);
    expect(otherIcon!.getAttribute('class')).toMatch(/lucide-circle(?!-)/);
    expect(otherIcon!.getAttribute('class')).not.toMatch(/lucide-circle-dot/);
    expect(checkedIcon).toHaveAttribute('aria-hidden', 'true');
    expect(otherIcon).toHaveAttribute('aria-hidden', 'true');
    expect(checkedIcon!.getAttribute('class')).toMatch(/h-5 w-5/);
    // No wrapper workaround any more: the standard group is used as is.
    expect(screen.getByRole('radiogroup', { name: 'Allow style' }).closest('[class*="[&_[role=radio]"]')).toBeNull();
  });

  it('moving the choice moves the CircleDot', () => {
    const iconOf = (name: string) => screen.getByRole('radio', { name }).querySelector('svg')!.getAttribute('class');
    const { rerender } = render(<AllowStyleSwitch value="dialog" onChange={() => undefined} />);
    expect(iconOf('Dialog')).toMatch(/lucide-circle-dot/);
    expect(iconOf('Inline')).not.toMatch(/lucide-circle-dot/);
    rerender(<AllowStyleSwitch value="inline" onChange={() => undefined} />);
    expect(iconOf('Dialog')).not.toMatch(/lucide-circle-dot/);
    expect(iconOf('Inline')).toMatch(/lucide-circle-dot/);
  });

  it('a click on the other option reports it', async () => {
    const onChange = vi.fn();
    render(<AllowStyleSwitch value="inline" onChange={onChange} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Dialog' }));
    expect(onChange).toHaveBeenCalledWith('dialog');
  });

  it('is usable from the keyboard: Tab reaches the checked option, an arrow moves the focus (Radix checks the focused radio in the next frame, not asserted in jsdom)', async () => {
    render(<AllowStyleSwitch value="inline" onChange={() => undefined} />);
    await userEvent.tab();
    expect(screen.getByRole('radio', { name: 'Inline' })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: 'Dialog' })).toHaveFocus();
  });

  it('says in one short line why the choice is not remembered, when a problem is given', () => {
    render(<AllowStyleSwitch value="inline" onChange={() => undefined} problem="the browser storage refused the choice (full): the Allow style is kept for this page only" />);
    expect(screen.getByRole('alert')).toHaveTextContent('the browser storage refused the choice');
  });

  it('no problem: no alert', () => {
    render(<AllowStyleSwitch value="inline" onChange={() => undefined} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
