// How the pages word the allow list type of a machine (policy-mode-exposure.md, decisions 135 to 137). BROWSER-SAFE: the real routes and the scenario mocks share it.

export type AllowListMode = 'admin' | 'local';

/** What a candidate declared with its candidacy (an unsigned intent): "admin", "local" or "not declared", never a silence. */
export function candidateAllowListText(mode: AllowListMode | undefined, unusable: boolean): string {
  if (mode !== undefined) {
    return mode;
  }
  return unusable ? 'not declared (the relay sent an unusable value)' : 'not declared';
}

/** This machine reads its own mode from its own files: always known. */
export const selfAllowListText = (mode: AllowListMode): string => mode;

/**
 * A peer: until the machines publish it (a later release writes it in the signed address record), nobody can tell. Said in the cell and, with the reason, in the details,
 * so a missing value is never read as "admin".
 */
export const PEERS_NOT_REPORTED = {
  cell: 'not reported',
  reason: 'this machine does not publish its allow list type yet, so it cannot be known from here: ask on that machine (`machine status`)',
} as const;

/**
 * The value and the details sentence of THIS machine, from the `policyMode` the daemon `list` answers. A daemon that sends none (older than this module) or something else is
 * said, never read as `admin`.
 */
export function selfAllowList(mode: unknown): { cell: string; text: string } {
  if (mode === 'admin') {
    return { cell: 'admin', text: 'admin (the allow list is signed by the admin)' };
  }
  if (mode === 'local') {
    return { cell: 'local', text: 'local (this machine manages its own allow list)' };
  }
  if (mode === undefined) {
    return { cell: 'not reported', text: 'not reported: the daemon of this machine is older than this module and cannot tell: update it with `machine cli update` and restart it' };
  }
  return { cell: 'not reported', text: 'not reported: the daemon sent an unexpected value for the allow list: the module and the daemon are not the same version, update with `machine cli update` and restart it' };
}
