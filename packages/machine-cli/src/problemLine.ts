/**
 * One problem line of `Network.problems` as the CLI prints it. A failure (the policy store is damaged, rolled back or deleted: no policy is in force) starts with
 * `[fail] ` and is printed as it is; anything else is a warning and gets `[warn] `. Never silent, never a double prefix.
 */
export const problemLine = (problem: string): string => (problem.startsWith('[fail] ') ? problem : `[warn] ${problem}`);
