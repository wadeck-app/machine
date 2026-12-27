// The flags that mean nothing on `machine admin block` / `machine policy block` are refused with the reason, never ignored (deny-list.md: DL-2, DL-4, DL-5, DL-9, DL-14).

import type { UsageProblem } from './cliTypes.js';

interface BlockFlags {
  times?: string | undefined;
  for?: string | undefined;
  until?: string | undefined;
  renew?: boolean | undefined;
  stdin?: string | undefined;
  stdinFormat?: string | undefined;
  stdinMax?: string | undefined;
  stdinChars?: string | undefined;
  peer?: string | undefined;
  list?: boolean | undefined;
  remove?: boolean | undefined;
  shell?: string | undefined;
  out?: string | undefined;
}

/** The cause and the fix when a flag does not apply to a block, or undefined. `command` is `admin` or `policy` (`machine <command> block`). */
export function blockFlagProblem(command: string, args: BlockFlags): UsageProblem | undefined {
  const where = `machine ${command} block`;
  const block = command === 'admin' ? 'machine admin block <machine> -- <command>' : 'machine policy block -- <command>';
  const lifetime = args.times !== undefined ? '--times' : args.for !== undefined ? '--for' : args.until !== undefined ? '--until' : undefined;
  if (lifetime !== undefined) {
    return { cause: `${lifetime} does not apply to \`${where}\`: a block has no lifetime.`, fix: block, detail: `a block that expires would be lifted by the clock without your signature; remove it later with \`${where} --remove\`` };
  }
  if (args.renew) {
    return { cause: `--renew does not apply to \`${where}\`: a block has no counter and no expiry.`, fix: block };
  }
  if (args.stdin !== undefined || args.stdinFormat !== undefined || args.stdinMax !== undefined || args.stdinChars !== undefined) {
    return { cause: `--stdin, --stdin-format, --stdin-max and --stdin-chars do not apply to \`${where}\`: a block judges the command text only.`, fix: block, detail: 'the payload is never read for a block' };
  }
  if (args.peer !== undefined) {
    return { cause: `--peer does not apply to \`${where}\`: a block is machine-wide.`, fix: 'machine policy allow --peer <machine> -- <command>', detail: 'a block wins over the default list and over every own list; to restrict one peer, give it an own list' };
  }
  if (args.list) {
    return { cause: `\`${where}\` has no --list.`, fix: command === 'admin' ? 'machine admin allow <machine> --list' : 'machine policy allow --list', detail: '`machine allowed` and the allow lists show the blocks after the allow entries' };
  }
  if (command === 'policy' && args.out !== undefined) {
    return { cause: `--out does not apply to \`${where}\`: the local policy is installed on this machine.`, fix: block };
  }
  return undefined;
}
