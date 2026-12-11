import { lifetimeInput, lifetimeWords, type LifetimeChoice } from './lifetimeChoice.js';

/** Under this many seconds the countdown of a held request turns red. */
export const HELD_URGENT_SECONDS = 30;

/** The time left of a held request, as its card says it (minutes and seconds, no hours: a hold is short). */
export function heldLeftText(seconds: number): string {
  if (seconds <= 0) {
    return 'expired';
  }
  return seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s left` : `${seconds} s left`;
}

/** The lifetime chosen on a card, in words (what the Details of the card say it grants); a choice that is not valid yet is said as such. */
export function choiceWords(choice: LifetimeChoice, nowSeconds: number = Math.floor(Date.now() / 1000)): string {
  const lifetime = lifetimeInput(choice);
  return lifetime.ok ? lifetimeWords(lifetime.limits(nowSeconds), nowSeconds) : 'for the lifetime you enter';
}
