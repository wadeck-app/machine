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

  // User feedback 2026-12-06: the active option showed only a coloured ring, which reads as unselected. The dot of the dsl-ui RadioGroup (2026.12.1-445) is an
  // inline span with h-2.5 w-2.5, so a browser draws it 0 x 0 (measured in the real page); the group is wrapped so that every dot is a block. jsdom does not
  // lay out: what is asserted here is the structure, the size is measured in the real browser (see the report of the change).
  it('the checked option has a filled dot inside its ring, the other one an empty ring', () => {
    render(<AllowStyleSwitch value="inline" onChange={() => undefined} />);
    const checked = screen.getByRole('radio', { name: 'Inline' });
    const other = screen.getByRole('radio', { name: 'Dialog' });
    const dot = checked.querySelector('span > span.rounded-full');
    expect(dot).not.toBeNull();
    expect(dot!.className).toMatch(/h-2\.5 w-2\.5/);
    expect(dot!.className).toMatch(/bg-\[var\(--color-primary-solid\)\]/);
    expect(other.querySelector('span')).toBeNull();
    expect(checked.className).toMatch(/border-\[var\(--color-primary-solid\)\]/);
    expect(other.className).toMatch(/border-border/);
  });

  // At a browser zoom such as 110 percent the dot was off-centre in its ring: the dsl-ui dot is an INLINE span (h-2.5 w-2.5 ignored) in an indicator span that is
  // a flex item of the ring, so its position depended on line-box rounding. The ring becomes the positioning context and the dot is centred by inset and
  // translate, whatever the pixel ratio. jsdom has no layout: the structure is asserted here, the centring is measured in the real browser (see the report).
  it('centres the dot in its ring by positioning (ring = positioning context, dot = absolute, top/left 50 percent, translated back), not as an inline span', () => {
    render(<AllowStyleSwitch value="dialog" onChange={() => undefined} />);
    const wrapper = screen.getByRole('radiogroup', { name: 'Allow style' }).closest('[class*="[&_[role=radio]"]') as HTMLElement | null;
    expect(wrapper).not.toBeNull();
    const rules = wrapper!.className.split(/\s+/);
    // The ring is the positioning context.
    expect(rules).toContain('[&_[role=radio]]:relative');
    // The indicator span of Radix takes no box of its own: the dot is positioned against the ring.
    expect(rules).toContain('[&_[role=radio]>span]:contents');
    // The dot: out of flow, centre on the centre of the ring, translated back by half of its own size, as a block.
    for (const c of ['absolute', 'block', 'left-1/2', 'top-1/2', '-translate-x-1/2', '-translate-y-1/2']) {
      expect(rules, `dot rule ${c}`).toContain(`[&_[role=radio]>span>span]:${c}`);
    }
    // The old workaround (the dot as a block alone) is superseded: no rule leaves the dot in the flow.
    expect(rules).not.toContain('[&_[role=radio]>span>span]:inline');
    expect(screen.getByRole('radio', { name: 'Dialog' }).querySelector('span > span')).not.toBeNull();
    expect(screen.getByRole('radio', { name: 'Inline' }).querySelector('span')).toBeNull();
  });

  it('uses only theme tokens for the dot rules (no raw colour, no pixel offset)', () => {
    render(<AllowStyleSwitch value="dialog" onChange={() => undefined} />);
    const wrapper = screen.getByRole('radiogroup', { name: 'Allow style' }).closest('[class*="[&_[role=radio]"]') as HTMLElement;
    expect(wrapper.className).not.toMatch(/#[0-9a-f]{3,8}|rgb\(|\d+px/i);
  });

  it('moving the choice moves the dot', () => {
    const { rerender } = render(<AllowStyleSwitch value="dialog" onChange={() => undefined} />);
    expect(screen.getByRole('radio', { name: 'Dialog' }).querySelector('span')).not.toBeNull();
    rerender(<AllowStyleSwitch value="inline" onChange={() => undefined} />);
    expect(screen.getByRole('radio', { name: 'Dialog' }).querySelector('span')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Inline' }).querySelector('span')).not.toBeNull();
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
