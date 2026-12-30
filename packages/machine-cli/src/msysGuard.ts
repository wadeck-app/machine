import { findMsysRewrites, msysRewriteLines } from '@wadeck-app/machine-core';

// violations-suppress: shared/no-out-of-repo-path example of an MSYS rewrite in a comment, no path is used
// Git Bash on Windows (MSYS) rewrites "/Users/me/x" into "C:/Program Files/Git/Users/me/x" before machine starts: the rewritten text would be
// sent (run) or SIGNED / RECORDED (every verb that writes a command into a policy, a block list or a set). Detection is the pure function of
// machine-core; this decides what the CLI does with it.

/**
 * The explicit acknowledgement to sign a text that really names the Git folder. A flag, not an environment variable: it is typed in the
 * command it covers, shows in the shell history and cannot stay set by accident for every later command.
 */
export const MSYS_ACK_FLAG = '--allow-msys-paths';

export type MsysVerb = 'run' | 'allow' | 'block' | 'policy-allow' | 'policy-block' | 'batch-allow' | 'allow-set';

export type MsysGuardResult = { kind: 'ok' } | { kind: 'warn'; text: string } | { kind: 'refuse'; cause: string; fix: string };

// The command line the user meant, for the verbs whose text is typed after "--".
function typedRetry(verb: MsysVerb, reference: string, original: string): string | undefined {
  switch (verb) {
    case 'run':
      return `machine run ${reference} -- ${original}`;
    case 'allow':
      return `machine admin allow ${reference} -- ${original}`;
    case 'block':
      return `machine admin block ${reference} -- ${original}`;
    case 'policy-allow':
      return 'machine policy allow -- ' + original;
    case 'policy-block':
      return 'machine policy block -- ' + original;
  }
  return undefined;
}

// What each refusing verb did NOT do, and where the text came from when it is not typed on the command line.
const NOTHING: Record<Exclude<MsysVerb, 'run'>, string> = {
  allow: 'Nothing was signed.',
  block: 'Nothing was signed.',
  'policy-allow': 'Nothing was signed.',
  'policy-block': 'Nothing was signed.',
  'batch-allow': 'Nothing was sent.',
  'allow-set': 'Nothing was signed.',
};

/**
 * `reference` is the machine (or, for allow-set, "<machine> <set-id>"). `run` only warns (the target refuses what it does not allow);
 * every other verb refuses unless `acknowledged` (the flag), in which case it warns.
 */
export function msysGuard(text: string, o: { verb: MsysVerb; reference: string; acknowledged: boolean }): MsysGuardResult {
  const finds = findMsysRewrites(text);
  if (finds.length === 0) {
    return { kind: 'ok' };
  }
  let original = text;
  for (const f of finds) original = original.split(f.found).join(f.original);
  const typed = typedRetry(o.verb, o.reference, original);
  // A text that is read from a manifest or a set is not typed here: the fix is to correct it at its source.
  const source =
    o.verb === 'batch-allow'
      ? `write the path "${original}" in the entry of the manifest, then send it again: machine batch-allow ${o.reference} --manifest <file>`
      : `ask its sender for the path "${original}" in the entry, or refuse the set: machine admin allow-set ${o.reference} --deny`;
  // The two last lines of the warning (retry with the conversion off) only make sense for a command typed here.
  const lines = msysRewriteLines(finds, typed ?? '').slice(0, typed === undefined ? 2 : undefined);
  if (o.verb === 'run' || o.acknowledged) {
    return { kind: 'warn', text: `[warn] ${lines.join('\n       ')}\n` };
  }
  const where = typed === undefined ? ` (the text comes from ${o.verb === 'batch-allow' ? 'the manifest' : 'the set, not from this command line'})` : '';
  return {
    kind: 'refuse',
    cause: `${lines.slice(0, 2).join(' ')}${where} The text would name a path that exists on no machine as intended. ${NOTHING[o.verb]} If the text really names the Git folder, add ${MSYS_ACK_FLAG}.`,
    fix: typed === undefined ? source : `MSYS_NO_PATHCONV=1 ${typed}`,
  };
}
