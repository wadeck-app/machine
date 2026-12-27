import { EXIT, type CommandContext, type UsageProblem } from './cliTypes.js';
import { SHELLS } from '@wadeck-app/machine-core';

// A usage error of a command (B6/B6b): `[fail] <cause>.`, `Fix: <the exact command to type>`, `Details: <log>`; three lines at most, never a pasted usage block.
// The long text (the whole usage line, the list of the forms) goes to the command log through `out.detail` (shown on stderr with --verbose).

/** Prints the usage error and returns its exit code (2 unless the command says otherwise). */
export function usageFail(ctx: Pick<CommandContext, 'out'>, problem: UsageProblem, exit: number = EXIT.usage): number {
  if (problem.detail !== undefined) {
    ctx.out.detail(problem.detail);
  }
  return ctx.out.fail(problem.cause, problem.fix, exit);
}

/** A usage problem in one expression: the cause, the exact command to type and the optional longer text (the log). */
export const problem = (cause: string, fix: string, detail?: string): UsageProblem => (detail === undefined ? { cause, fix } : { cause, fix, detail });

/**
 * `machine <command>` with the wrong number of arguments: names the missing one (`missing`, for example "the admin.json file") or the first extra one.
 * `form` is what follows `machine <command>` in the fix.
 */
export function arityProblem(command: string, form: string, missing: string | undefined, extra: string | undefined, detail?: string): UsageProblem {
  const cause = missing !== undefined ? `\`machine ${command}\` needs ${missing}.` : `unexpected argument "${extra ?? ''}" for \`machine ${command}\`.`;
  return problem(cause, form === '' ? `machine ${command}` : `machine ${command} ${form}`, detail);
}

/** The words of a command that carry spaces or quotes: the whole command goes in ONE quoted argument. `fixPrefix` is the command up to `--`; `verb` ends the log sentence. */
export function quotingProblem(fixPrefix: string, verb: 'allowed' | 'blocked' | 'sent'): UsageProblem {
  return problem(
    'the command has words with spaces or quotes: pass it as ONE quoted argument.',
    `${fixPrefix} -- "<the whole command>"`,
    `the command has words with spaces or quotes: pass the whole command as ONE quoted argument, for example -- "grep 'foo bar' file", so that it is ${verb} exactly as written`,
  );
}

const withFlag = (before: string, flag: string, after: string | undefined): string => `${before} ${flag}${after === undefined || after === '' ? '' : ` ${after}`}`;

/** An unknown `--shell`: the one problem of every command that takes it. `before` is the command up to the flag, `after` what follows it in the fix (for example `-- <command>`). */
export function unknownShellProblem(shell: string, before: string, after?: string): UsageProblem {
  return problem(`unknown shell "${shell}": expected one of ${SHELLS.join(', ')}.`, withFlag(before, `--shell <${SHELLS.join('|')}>`, after));
}

/** A `--address` that is not `<host>:<port>`: the same sentence for every command that takes it (`before` and `after` as in `unknownShellProblem`). */
export function invalidAddressProblem(address: string, before: string, after?: string): UsageProblem {
  return problem(
    `invalid --address "${address}": expected <host>:<port>.`,
    withFlag(before, '--address 192.168.1.20:47921', after),
    `invalid --address "${address}": expected <host>:<port>, for example 192.168.1.20:47921, laptop.example.net:47921 or [::1]:47921`,
  );
}
