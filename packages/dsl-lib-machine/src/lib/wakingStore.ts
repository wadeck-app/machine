// The machines this page is waking right now (MACH-260): written by the flows that wake before they read, read by whatever shows the wait ("Waking <machine>...").

let current: string[] = [];
const listeners = new Set<() => void>();

const set = (next: string[]): void => {
  current = next;
  for (const listener of [...listeners]) {
    listener();
  }
};

export const wakingStore = {
  /** The same array until something changes (useSyncExternalStore). */
  names: (): string[] => current,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** Marks `name` as waking; call the returned function when the wake ends. */
  begin(name: string): () => void {
    set([...current, name]);
    return () => {
      const at = current.indexOf(name);
      set(current.filter((_, i) => i !== at));
    };
  },
};

export const wakingText = (names: readonly string[]): string | undefined => (names.length === 0 ? undefined : `Waking ${names.join(', ')}...`);
