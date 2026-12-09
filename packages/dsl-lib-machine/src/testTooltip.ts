import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// The text of the dsl-ui tooltip of an element, read the way a user gets it: the pointer rests on the element, the card opens after its delay (300 ms), then the
// pointer leaves. Real timers only (a test with fake timers reads the sr-only `role="tooltip"` text instead, which a Tooltip with `describe` keeps in the page).
export async function hoverTip(element: Element): Promise<string> {
  const user = userEvent.setup();
  await user.hover(element);
  const card = await screen.findByTestId('tooltip-card');
  const text = card.textContent ?? '';
  await user.unhover(element);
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
