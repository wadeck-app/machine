import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// The text of the dsl-ui tooltip of an element, read the way a user gets it: the pointer rests on the element, the card opens after its delay (300 ms), then the
// pointer leaves. Real timers only (a test with fake timers reads the sr-only `role="tooltip"` text instead, which a Tooltip with `describe` keeps in the page).
export async function hoverTip(element: Element): Promise<string> {
  const user = userEvent.setup();
  await user.hover(element);
  const card = await screen.findByTestId('tooltip-card');
  const text = card.textContent ?? '';
  // A Radix dialog sets pointer-events none on the body while open: `unhover` moves the pointer to the body and the check refuses it, so the pointer leaves to the dialog itself.
  const dialog = element.closest('[role="dialog"]');
  if (dialog !== null) {
    await user.pointer({ target: dialog });
  } else {
    await user.unhover(element);
  }
  return text;
}

// The text of the dsl-ui tooltip of an element WITHOUT hovering: a Tooltip keeps its text in the page (role="tooltip", sr-only) and points the element it wraps at it with
// aria-describedby. Throws when the element has no tooltip, so a missing tooltip fails the test loudly (no `undefined` to compare).
export function describedTip(element: Element): string {
  const host = element.closest('[aria-describedby]');
  const texts = (host?.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)).filter((e): e is HTMLElement => e !== null && e.getAttribute('role') === 'tooltip').map((e) => e.textContent ?? '');
  if (texts.length === 0) {
    throw new Error('no dsl-ui tooltip (role="tooltip") describes this element or an ancestor of it');
  }
  return texts.join(' ');
}

// The text a user SEES in an element: its text content without the sr-only copy of the tooltips it holds (role="tooltip"), which a dsl-ui Tooltip keeps in the page.
export function visibleText(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const tip of Array.from(copy.querySelectorAll('[role="tooltip"]'))) tip.remove();
  return (copy.textContent ?? '').trim();
}

// The one element showing `text`, not the sr-only copy of a tooltip: `ignore: '[role="tooltip"]'` of the testing library skips the span itself, not the element
// inside it that carries the text. Throws when there is none or more than one.
export function getByVisibleText(text: string | RegExp, container: HTMLElement = document.body): HTMLElement {
  const found = within(container).getAllByText(text).filter((e) => e.closest('[role="tooltip"]') === null);
  if (found.length !== 1) {
    throw new Error(`expected exactly one visible element with the text ${String(text)}, found ${found.length}`);
  }
  return found[0] as HTMLElement;
}

// jsdom has no layout: every element measures 0 x 0, so a dsl-ui `Text` with `truncate` never counts as cut and its tooltip (shown only when the text IS cut) never opens.
// This makes every element look cut (scrollWidth 500 > clientWidth 100) until the returned function restores the measures. Layout itself is checked in a real browser (check:layout).
export function makeEveryTextLookCut(): () => void {
  const proto = HTMLElement.prototype;
  const saved = { scrollWidth: Object.getOwnPropertyDescriptor(proto, 'scrollWidth'), clientWidth: Object.getOwnPropertyDescriptor(proto, 'clientWidth') };
  Object.defineProperty(proto, 'scrollWidth', { configurable: true, get: () => 500 });
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => 100 });
  return () => {
    // jsdom defines both on Element, not on HTMLElement: deleting the own override restores the inherited measure.
    delete (proto as { scrollWidth?: number }).scrollWidth;
    delete (proto as { clientWidth?: number }).clientWidth;
    if (saved.scrollWidth !== undefined) {
      Object.defineProperty(proto, 'scrollWidth', saved.scrollWidth);
    }
    if (saved.clientWidth !== undefined) {
      Object.defineProperty(proto, 'clientWidth', saved.clientWidth);
    }
  };
}

// The words of a text, for the word budgets of the Requests page (a tooltip is 12 words at most).
export const wordCount = (text: string): number => text.trim().split(/\s+/).filter((w) => w !== '').length;
