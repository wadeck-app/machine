import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * The height of the form, kept while busy: the form is replaced by ONE status line, and a shorter dialog would move the footer buttons.
 * `attachBody` goes on the body element; `heightPx` is the height to hold (0: nothing measured yet).
 */
export function useKeptFormHeight(busy: boolean) {
  const body = useRef<HTMLElement | null>(null);
  const formHeight = useRef(0);
  const busyNow = useRef(busy);
  busyNow.current = busy;
  // The dialog is a portal that mounts after this component's own layout effect: the first measure is taken when the body attaches, the effect below keeps it current.
  const attachBody = useCallback((el: HTMLElement | null) => {
    body.current = el;
    if (el !== null && !busyNow.current) {
      formHeight.current = el.offsetHeight;
    }
  }, []);
  useLayoutEffect(() => {
    if (!busy && body.current !== null) {
      formHeight.current = body.current.offsetHeight;
    }
  });
  return { attachBody, heightPx: formHeight.current };
}
