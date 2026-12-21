// `machine run --explain-pattern` and the one-line hint (allow-set-request.md "Caller-proposed pattern", phase P1: discovery, offline, NO wire change).
// Both only READ the command the caller typed and print what `suggestPattern` (machine-core) finds. Nothing is sent, nothing is signed, no key is read.
// Phase P1 has no `--pattern` flag yet: the fix printed is the Allow the owner can already sign (`machine admin allow <machine> -- "<template>"`).

import { resolveRunShell, suggestPattern, SHELLS, type PatternSuggestion, type Shell } from '@wadeck-app/machine-core';
import { connectionOf, resolveTrustedPeer } from './cliWake.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext } from './cliTypes.js';

type ShellSource = 'flag' | 'peer-default' | 'assumed';

/** `--explain-pattern` is offline: these flags are what a REAL run sends or waits for, so they are refused instead of being silently ignored. */
const RUN_ONLY_FLAGS: Array<[string, (a: CommandContext['args']) => boolean]> = [
  ['--times', (a) => a.times !== undefined],
  ['--for', (a) => a.for !== undefined],
  ['--why', (a) => a.why !== undefined],
  ['--no-wait', (a) => a.noWait],
  ['--wait', (a) => a.wait !== undefined],
  ['--on-refusal', (a) => a.onRefusal !== undefined],
  ['--address', (a) => a.address !== undefined],
  ['--stdin', (a) => a.stdin !== undefined || a.stdinFormat !== undefined || a.stdinChars !== undefined || a.stdinMax !== undefined],
  ['--wake', (a) => a.wake],
  ['--no-wake', (a) => a.noWake],
];

const KIND: Readonly<Record<string, string>> = { hexid: 'a hex id', uuid: 'a uuid', int: 'a number', duration: 'a duration', name: 'a name' };

const kindOf = (type: string): string => KIND[type.split('(')[0] as string] ?? 'a value';

/** The Allow the owner signs for the template (the same text an `Allow` of a typed entry takes). */
const allowLine = (machine: string, shell: string, template: string): string => `machine admin allow ${machine} --shell ${shell} -- "${template}"`;

/**
 * The one-line hint printed when a run is held or refused and its command carries a value that a typed template would cover, or undefined. It is
 * computed from the caller's own command (nothing travels), serves the NEXT call, and its wording is not a contract (decision 168).
 */
export function patternHintLine(machine: string, shell: string, command: string): string | undefined {
  const suggestion = suggestPattern(shell, command);
  const first = suggestion?.params[0];
  // A read-only command is generalised by the owner's Allow card itself: the caller has nothing to ask for.
  if (suggestion === undefined || first === undefined || suggestion.source !== 'volatile') {
    return undefined;
  }
  return `[hint] "${first.sample}" looks like ${kindOf(first.type)}: one Allow can cover every value. Ask the owner to allow the pattern: ${allowLine(machine, shell, suggestion.template)} (what it accepts and refuses: machine run --explain-pattern "${command}")`;
}

function explainText(shell: Shell, source: ShellSource, peerName: string | undefined, command: string, s: PatternSuggestion): string {
  const shellWhy =
    source === 'flag'
      ? '--shell'
      : source === 'peer-default'
        ? `default of ${peerName as string}: machine peer connect ${peerName as string} --shell; --shell overrides`
        : 'assumed: default of this machine; --shell or a machine name overrides';
  const lines = [`command:  ${command}`, `shell:    ${shell} (${shellWhy})`, `template: ${s.template}`];
  for (const p of s.params) {
    lines.push(`  ${p.label} = ${p.type}  ${JSON.stringify(p.sample)}  ${p.accepts}`);
  }
  if (s.unmatched.length === 0) {
    lines.push('unmatched: none');
  } else {
    lines.push('unmatched: (kept as fixed words)');
    for (const u of s.unmatched) {
      lines.push(`  ${u.token}  ${u.why}`);
    }
  }
  const list = (label: string, items: string[]): void => {
    items.forEach((item, i) => lines.push(`${i === 0 ? label : ' '.repeat(label.length)}${item}`));
  };
  list('accepts:  ', s.accepts);
  list('refuses:  ', s.refuses);
  lines.push(`allow:    ${allowLine(peerName ?? '<machine>', shell, s.template)}`);
  lines.push('          (the owner signs it; the request in flight stays the exact command, and one Allow of the pattern covers every value it accepts)');
  return `${lines.join('\n')}\n`;
}

/** `machine run [<machine>] [--shell <s>] --explain-pattern "<command>" [--json]`: offline, exit 0 with a suggestion, 1 when nothing varies. */
export function runExplainPattern(ctx: CommandContext): number {
  const { args, rest, io } = ctx;
  const usage = (message: string): number => ctx.fail(message, EXIT.usage);
  const command = args.explainPattern as string;
  if (command.length === 0) {
    return usage('--explain-pattern needs the command to explain, as ONE quoted argument: machine run --explain-pattern "task list -p ab6b11a2"');
  }
  if (args.passthrough.length > 0) {
    return usage('give the command once: either --explain-pattern "<command>" or after `--`, not both (--explain-pattern explains, it never runs anything)');
  }
  if (rest.length > 1) {
    return usage(`unexpected argument "${rest[1] as string}": --explain-pattern takes at most one machine name (it gives the default shell of that peer)`);
  }
  for (const [flag, used] of RUN_ONLY_FLAGS) {
    if (used(args)) {
      return usage(`${flag} belongs to a real run: --explain-pattern is offline and nothing is sent, so it would be ignored; remove ${flag}`);
    }
  }
  if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
    return usage(`unknown shell "${args.shell}": expected one of ${SHELLS.join(', ')}`);
  }
  let peerName: string | undefined;
  let peerDefault: Shell | undefined;
  if (rest[0] !== undefined) {
    // The same local resolution as `run` (the directory of trusted machines and connections.json): no key, no connection.
    const trusted = resolveTrustedPeer(ctx, rest[0], { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.explainPattern);
    if ('exit' in trusted) {
      return trusted.exit;
    }
    const read = connectionOf(ctx, trusted.peer);
    if (!read.ok) {
      return read.exit;
    }
    peerName = trusted.peer.name;
    peerDefault = read.connection?.shell;
  }
  const chosen = resolveRunShell({ explicit: args.shell, peerDefault, platform: process.platform });
  const source: ShellSource = chosen.source === 'explicit' ? 'flag' : chosen.source === 'peer-default' ? 'peer-default' : 'assumed';
  const suggestion = suggestPattern(chosen.shell, command);
  if (suggestion === undefined) {
    const message = `no variable part in ${JSON.stringify(command)} that a typed template can stand for (an id, a number or a duration), or the command cannot be allowed as typed: allow the exact command (machine admin allow <machine> --shell ${chosen.shell} -- "<command>")`;
    if (args.json) {
      io.stdout(`${JSON.stringify({ v: 1, ok: false, reason: 'no-variable-token', message }, null, 2)}\n`);
    }
    io.stderr(`[fail] ${message}\n`);
    return EXIT.failure;
  }
  if (args.json) {
    io.stdout(`${JSON.stringify({ v: 1, ok: true, shell: chosen.shell, shellSource: source, command, source: suggestion.source, template: suggestion.template, params: suggestion.params, unmatched: suggestion.unmatched, accepts: suggestion.accepts, refuses: suggestion.refuses }, null, 2)}\n`);
  } else {
    io.stdout(explainText(chosen.shell, source, peerName, command, suggestion));
  }
  return EXIT.ok;
}
