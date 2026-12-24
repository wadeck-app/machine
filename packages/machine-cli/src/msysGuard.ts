import { findMsysRewrites, msysRewriteLines } from '@wadeck-app/machine-core';

// Git Bash on Windows (MSYS) rewrites "/Users/me/x" into "C:/Program Files/Git/Users/me/x" before machine starts: the rewritten text would be
// sent (run) or SIGNED (admin allow). Detection is the pure function of machine-core; this decides what the CLI does with it.

/** The explicit acknowledgement to sign a text that really names the Git folder (no flag yet: cli.ts parses the flags). */
export const MSYS_ACK_ENV = 'MACHINE_ALLOW_MSYS_PATHS';

export type MsysGuardResult = { kind: 'ok' } | { kind: 'warn'; text: string } | { kind: 'refuse'; cause: string; fix: string };

export function msysGuard(text: string, o: { verb: 'run' | 'allow'; reference: string; acknowledged: boolean }): MsysGuardResult {
  const finds = findMsysRewrites(text);
  if (finds.length === 0) return { kind: 'ok' };
  let original = text;
  for (const f of finds) original = original.split(f.found).join(f.original);
  const retry = o.verb === 'run' ? `machine run ${o.reference} -- ${original}` : `machine admin allow ${o.reference} -- ${original}`;
  const lines = msysRewriteLines(finds, retry);
  if (o.verb === 'run' || o.acknowledged) {
    return { kind: 'warn', text: `[warn] ${lines.join('\n       ')}\n` };
  }
  return {
    kind: 'refuse',
    cause: `${lines.slice(0, 2).join(' ')} Signing it would allow a path that exists on no machine as intended. Nothing was signed. If the text is really meant, set ${MSYS_ACK_ENV}=1.`,
    fix: `MSYS_NO_PATHCONV=1 ${retry}`,
  };
}
