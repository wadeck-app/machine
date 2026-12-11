import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { devWarn } from './devWarn.js';

/**
 * @fork
 * @upstream none
 * @lacks a host for a DOM element that another part of the page created and keeps mounted (the target of a portal that must survive a folded row); no dsl-ui component renders an element it does not own
 * @considered Collapsible, Card
 */

// The part of the page that lives in a row's expansion while its content is mounted ONCE elsewhere (a portal into `el`): folding the row
// moves the element out and back, so it never loses its state. Three pieces work together: useSlotElements gives the element of an id,
// DomSlot shows it where it must be, SlotPortal draws the content into it.

/**
 * Shows a DOM element created elsewhere inside itself, and gives it back when it goes away. Code-only: `el` is a DOM node, a view cannot write it.
 *
 * @dsl-view-candidate status: incubating (used by one project only; no story or docs page yet; not proposed; useSlotElements and SlotPortal are its two companions)
 * @registryCategory disposition
 * @registryTags portal host dom element keep mounted
 */
export function DomSlot({ el }: { el: HTMLElement }) {
  const host = useRef<HTMLDivElement>(null);
  const valid = el instanceof Node;
  if (!valid) {
    devWarn('[DomSlot] el expects a DOM element (the one useSlotElements gives) but received something else: nothing is shown in the slot.');
  }
  useLayoutEffect(() => {
    const h = host.current;
    if (h === null || !valid) {
      return undefined;
    }
    h.appendChild(el);
    return () => {
      if (el.parentElement === h) {
        h.removeChild(el);
      }
    };
  }, [el, valid]);
  return <div ref={host} />;
}

/** One element per id, created once and kept for the life of the component: the same id always gives the same element. */
export function useSlotElements(): (id: string) => HTMLElement {
  const slots = useRef(new Map<string, HTMLElement>());
  return (id) => {
    let el = slots.current.get(id);
    if (el === undefined) {
      el = document.createElement('div');
      slots.current.set(id, el);
    }
    return el;
  };
}

/** Draws its children inside the element of a slot (shown elsewhere by a DomSlot), keyed by the id of the slot. */
export function SlotPortal({ el, id, children }: { el: HTMLElement; id: string; children: React.ReactNode }) {
  if (!(el instanceof Node)) {
    devWarn('[SlotPortal] el expects a DOM element (the one useSlotElements gives) but received something else: nothing is drawn.');
    return null;
  }
  return createPortal(children, el, id);
}
