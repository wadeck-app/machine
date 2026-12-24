// `machine run --explain-pattern` and the one-line hint (allow-set-request.md "Caller-proposed pattern", phase P1: discovery, offline, NO wire change).
// Both only READ the command the caller typed and print what `suggestPattern` (machine-core) finds. Nothing is sent, nothing is signed, no key is read.
// Phase P1 has no `--pattern` flag yet: the fix printed is the Allow the owner can already sign (`machine admin allow <machine> -- "<template>"`).

import { resolveRunShell, suggestPattern, SHELLS, type PatternSuggestion, type Shell } from '@wadeck-app/machine-core';
import { chooseCallShell } from './callShell.js';
import { connectionOf, resolveTrustedPeer } from './cliWake.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext, type UsageProblem } from './cliTypes.js';
import { problem, unknownShellProblem, usageFail as printUsage } from './usageFail.js';

type ShellSource = 'flag' | 'peer-default' | 'entry' | 'entries-shell' | 'entries-platform' | 'assumed';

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
 * The Allow of a typed template that covers the command AND every other value of its volatile part, or undefined when nothing varies (a read-only command is
 * generalised by the owner's Allow card itself). Computed from the caller's own command: nothing travels.
 */
export function patternAllowCommand(machine: string, shell: string, command: string): string | undefined {
  const suggestion = suggestPattern(shell, command);
  const first = suggestion?.params[0];
  if (suggestion === undefined || first === undefined || suggestion.source !== 'volatile') {
    return undefined;
  }
  return allowLine(machine, shell, suggestion.template);
}

/**
 * The one-line hint printed when a run is held or refused and its command carries a value that a typed template would cover, or undefined. It is
 * computed from the caller's own command (nothing travels), serves the NEXT call, and its wording is not a contract (decision 168).
 */

function explainText(shell: Shell, shellWhy: string, peerName: string | undefined, command: string, s: PatternSuggestion): string {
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
  const bad = (p: UsageProblem): number => printUsage(ctx, p);
  const command = args.explainPattern as string;
  // The command line of this call: the fix of a refused flag.
  const line = `machine run${rest[0] === undefined ? '' : ` ${rest[0]}`} --explain-pattern ${JSON.stringify(command)}`;
  if (command.length === 0) {
    return bad(problem('--explain-pattern needs the command to explain, as ONE quoted argument.', 'machine run --explain-pattern "task list -p ab6b11a2"'));
  }
  if (args.passthrough.length > 0) {
    return bad(problem('give the command once: either --explain-pattern "<command>" or after `--`, not both.', line, '--explain-pattern explains, it never runs anything'));
  }
  if (rest.length > 1) {
    return bad(problem(`unexpected argument "${rest[1] as string}": --explain-pattern takes at most one machine name.`, line, 'the machine only gives the default shell of that peer'));
  }
  for (const [flag, used] of RUN_ONLY_FLAGS) {
    if (used(args)) {
      return bad(problem(`${flag} belongs to a real run: --explain-pattern is offline and nothing is sent.`, line, `${flag} would be ignored: remove it`));
    }
  }
  if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
    return bad(unknownShellProblem(args.shell, line));
  }
  let peerName: string | undefined;
  let peerDefault: Shell | undefined;
  let selfUuid: string | undefined;
  let peerUuid: string | undefined;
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
    peerUuid = trusted.peer.peerId;
    selfUuid = trusted.self.uuid;
    peerDefault = read.connection?.shell;
  }
  // A machine name: the shell comes from the target (its default, else what is signed for it); without one, the platform of this machine is assumed and said.
  let shell: Shell;
  let shellWhy: string;
  let source: ShellSource;
  if (peerName !== undefined && peerUuid !== undefined && selfUuid !== undefined) {
    const chosen = chooseCallShell(ctx.configDir, selfUuid, { uuid: peerUuid, name: peerName, reference: rest[0] as string }, { explicit: args.shell, peerDefault, command }, (w) => io.stderr(`[warn] ${w}\n`));
    if (!chosen.ok) {
      return bad(problem(chosen.cause, chosen.fix, 'nothing was sent: the shell is part of the exact entry'));
    }
    shell = chosen.shell;
    shellWhy = chosen.why;
    source = chosen.source === 'explicit' ? 'flag' : chosen.source;
  } else {
    const chosen = resolveRunShell({ explicit: args.shell, platform: process.platform });
    shell = chosen.shell;
    source =chosen.source === 'explicit' ? 'flag' : 'assumed';
    shellWhy = source === 'flag' ? '--shell' : 'assumed: default of this machine; --shell or a machine name overrides';
  }
  const suggestion = suggestPattern(shell, command);
  if (suggestion === undefined) {
    const message = `no variable part in ${JSON.stringify(command)} that a typed template can stand for (an id, a number or a duration), or the command cannot be allowed as typed: allow the exact command (machine admin allow <machine> --shell ${shell} -- "<command>")`;
    if (args.json) {
      io.stdout(`${JSON.stringify({ v: 1, ok: false, reason: 'no-variable-token', message }, null, 2)}\n`);
    }
    io.stderr(`[fail] ${message}\n`);
    return EXIT.failure;
  }
  if (args.json) {
    io.stdout(`${JSON.stringify({ v: 1, ok: true, shell, shellSource: source, command, source: suggestion.source, template: suggestion.template, params: suggestion.params, unmatched: suggestion.unmatched, accepts: suggestion.accepts, refuses: suggestion.refuses }, null, 2)}\n`);
  } else {
    io.stdout(explainText(shell, shellWhy, peerName, command, suggestion));
  }
  return EXIT.ok;
}
