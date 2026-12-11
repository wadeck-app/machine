// dsl-ui does not export its dev warning (reportAuthoringMistake is internal), so the forks share this one.
const seen = new Set<string>();

/** One console warning per distinct message, in development and test builds only: odd input degrades, it never crashes. */
export function devWarn(message: string): void {
  if (process.env.NODE_ENV === 'production') {
    return;
  }
  if (seen.has(message)) {
    return;
  }
  seen.add(message);
  console.warn(message);
}
