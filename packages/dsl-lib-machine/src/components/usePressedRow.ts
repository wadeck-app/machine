import { useEffect, useRef } from 'react';

/**
 * The rows of a DataTable are keyed by position, so a refresh that adds rows between the press and the release of a click hands the button that was pressed to the row that took its place.
 * This remembers the row (its `data-row-key`) under the pointer at press time: `confirms(rowId)` is false when the click is about to act on another row, and the caller says so instead of acting.
 * A keyboard activation (no press) is never refused. The listeners sit on the document (capture phase), so no wrapper element is needed around the table.
 */
export function usePressedRow() {
  const pressed = useRef<string | null>(null);
  useEffect(() => {
    const onPointerDown = (e: Event) => {
      pressed.current = (e.target as Element | null)?.closest?.('tr[data-row-key]')?.getAttribute('data-row-key') ?? null;
    };
    const onKeyDown = () => {
      pressed.current = null;
    };
    // The click reaches the document after the row action ran: the press is spent.
    const onClick = () => {
      pressed.current = null;
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onClick);
    };
  }, []);
  const confirms = (rowId: string): boolean => pressed.current === null || pressed.current === rowId;
  return { confirms };
}
