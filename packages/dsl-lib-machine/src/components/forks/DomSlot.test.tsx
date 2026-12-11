import React from 'react';
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomSlot, SlotPortal, useSlotElements } from './DomSlot.js';

describe('DomSlot', () => {
  it('shows a DOM element created elsewhere inside itself', () => {
    const el = document.createElement('div');
    el.textContent = 'the content of a row';
    const { container } = render(<DomSlot el={el} />);
    expect(container.textContent).toBe('the content of a row');
    expect(container.firstElementChild?.contains(el)).toBe(true);
  });

  it('gives the element back when it goes away, so the same element can be shown again', () => {
    const el = document.createElement('div');
    el.textContent = 'kept';
    const first = render(<DomSlot el={el} />);
    first.unmount();
    expect(el.parentElement).toBeNull();
    const second = render(<DomSlot el={el} />);
    expect(second.container.textContent).toBe('kept');
  });
});

describe('useSlotElements and SlotPortal', () => {
  it('gives the same element for the same id and a different one for another id', () => {
    const seen: HTMLElement[] = [];
    function Probe() {
      const slotOf = useSlotElements();
      seen.push(slotOf('a'), slotOf('a'), slotOf('b'));
      return null;
    }
    render(<Probe />);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]).not.toBe(seen[2]);
  });

  it('draws its children inside the element of the slot', () => {
    const el = document.createElement('div');
    const { container } = render(
      <>
        <DomSlot el={el} />
        <SlotPortal el={el} id="a">
          <p>the content</p>
        </SlotPortal>
      </>,
    );
    expect(container.querySelector('p')?.textContent).toBe('the content');
    expect(el.contains(container.querySelector('p'))).toBe(true);
  });
});

describe('DomSlot with odd input', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('an element that is not a DOM node draws an empty host and warns once, it does not throw', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = render(<DomSlot {...({ el: null } as unknown as { el: HTMLElement })} />);
    expect(container.textContent).toBe('');
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toMatch(/\[DomSlot\].*el/);
  });

  it('SlotPortal with such an element draws nothing and warns, it does not throw', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = render(
      <SlotPortal {...({ el: undefined } as unknown as { el: HTMLElement })} id="a">
        <p>lost</p>
      </SlotPortal>,
    );
    expect(container.textContent).toBe('');
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toMatch(/\[SlotPortal\].*el/);
  });
});
