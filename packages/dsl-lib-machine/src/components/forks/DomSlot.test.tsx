import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DomSlot, SlotPortal, useSlotElements } from './DomSlot.js';

describe('DomSlot', () => {
  it('shows a DOM element created elsewhere inside itself', () => {
    const el = document.createElement('div');
    el.textContent = 'the card of the set';
    const { container } = render(<DomSlot el={el} />);
    expect(container.textContent).toBe('the card of the set');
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
          <p>the card</p>
        </SlotPortal>
      </>,
    );
    expect(container.querySelector('p')?.textContent).toBe('the card');
    expect(el.contains(container.querySelector('p'))).toBe(true);
  });
});
