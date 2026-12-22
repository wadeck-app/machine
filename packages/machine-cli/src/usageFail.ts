import { EXIT, type CommandContext, type UsageProblem } from './cliTypes.js';

// A usage error of a command (B6/B6b): `[fail] <cause>.`, `Fix: <the exact command to type>`, `Details: <log>`; three lines at most, never a pasted usage block.
// The long text (the whole usage line, the list of the forms) goes to the command log through `out.detail` (shown on stderr with --verbose).

/** Prints the usage error and returns its exit code (2 unless the command says otherwise). */
export function usageFail(ctx: Pick<CommandContext, 'out'>, problem: UsageProblem, exit: number = EXIT.usage): number {
  if (problem.detail !== undefined) ctx.out.detail(problem.detail);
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
