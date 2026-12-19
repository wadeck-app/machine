import { useRef, type KeyboardEventHandler, type MouseEventHandler, type PointerEventHandler } from 'react';

/**
 * The rows of a DataTable are keyed by position, so a refresh that adds rows between the press and the release of a click hands the button that was pressed to the row that took its place.
 * This remembers the row (its `data-row-key`) under the pointer at press time: `confirms(rowId)` is false when the click is about to act on another row, and the caller says so instead of acting.
 * A keyboard activation (no press) is never refused.
 */
export function usePressedRow() {
  const pressed = useRef<string | null>(null);
  const onPointerDownCapture: PointerEventHandler = (e) => {
    pressed.current = (e.target as Element).closest?.('tr[data-row-key]')?.getAttribute('data-row-key') ?? null;
  };
  const onKeyDownCapture: KeyboardEventHandler = () => {
    pressed.current = null;
  };
  // The click bubbles up after the row action ran: the press is spent.
  const onClick: MouseEventHandler = () => {
    pressed.current = null;
  };
  const confirms = (rowId: string): boolean => pressed.current === null || pressed.current === rowId;
  return { handlers: { onPointerDownCapture, onKeyDownCapture, onClick }, confirms };
}
