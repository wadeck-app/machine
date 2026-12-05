// The flags that mean nothing on `machine admin block` / `machine policy block` are refused with the reason, never ignored (deny-list.md: DL-2, DL-4, DL-5, DL-9, DL-14).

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
export function blockFlagProblem(command: string, args: BlockFlags): string | undefined {
  const where = `machine ${command} block`;
  const lifetime = args.times !== undefined ? '--times' : args.for !== undefined ? '--for' : args.until !== undefined ? '--until' : undefined;
  if (lifetime !== undefined) {
    return `${lifetime} does not apply to \`${where}\`: a block has no lifetime (a block that expires would be lifted by the clock without your signature); remove it later with \`${where} --remove\``;
  }
  if (args.renew) return `--renew does not apply to \`${where}\`: a block has no counter and no expiry, there is nothing to renew`;
  if (args.stdin !== undefined || args.stdinFormat !== undefined || args.stdinMax !== undefined || args.stdinChars !== undefined) {
    return `--stdin, --stdin-format, --stdin-max and --stdin-chars do not apply to \`${where}\`: a block judges the command text only, the payload is never read for it`;
  }
  if (args.peer !== undefined) {
    return `--peer does not apply to \`${where}\`: a block is machine-wide and wins over the default list and over every own list (to restrict one peer, give it an own list with \`machine policy allow --peer <machine>\`)`;
  }
  if (args.list) return `${where} has no --list: \`${command === 'admin' ? 'machine admin allow <machine> --list' : 'machine policy allow --list'}\` and \`machine allowed\` show the blocks after the allow lists`;
  if (command === 'policy' && args.out !== undefined) return `--out does not apply to \`${where}\`: the local policy is signed and installed on this machine, there is no file to hand over`;
  return undefined;
}
