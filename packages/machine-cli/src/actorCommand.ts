import { getErrorMessage, type ActorDefinition } from '@wadeck-app/machine-core';
import { EXIT, type CommandContext } from './cliTypes.js';
import { actorsFile, readActors, updateActor } from './log/actorStore.js';
import { problem } from './usageFail.js';

// `machine actor set|remove|list` (decision 207): the actors of THIS machine, a name and the program that receives its messages. Unsigned: no passphrase, no question.

const USAGE = 'usage: machine actor set <name> -- <program> [args] | machine actor remove <name> | machine actor list';

const lines = (actors: readonly ActorDefinition[]): string =>
  actors.length === 0 ? '  (no actor)' : actors.map((a) => `  ${a.name}  starts ${JSON.stringify(a.command)}`).join('\n');

export function runActor(ctx: CommandContext): number {
  const { rest, args, configDir, emit, out } = ctx;
  const [op = 'list', name, extra] = rest;
  const bad = (cause: string, fix: string): number => {
    const p = problem(cause, fix, USAGE);
    out.detail(p.detail ?? USAGE);
    return out.fail(p.cause, p.fix, EXIT.usage);
  };
  if (op !== 'set' && op !== 'remove' && op !== 'list') {
    return bad(`unknown actor operation "${op}": set, remove or list.`, 'machine actor list');
  }
  if (op === 'list') {
    if (name !== undefined || args.passthrough.length > 0) {
      return bad('`list` takes no argument.', 'machine actor list');
    }
  } else {
    const form = `machine actor ${op} ${name ?? '<name>'}${op === 'set' ? ' -- <program> [args]' : ''}`;
    if (name === undefined) {
      return bad('the name of the actor is missing.', form);
    }
    if (extra !== undefined) {
      return bad(`"${extra}" is not expected here${op === 'set' ? ' (the program goes after --)' : ''}.`, form);
    }
    if (op === 'set' && args.passthrough.length === 0) {
      return bad('the program of the actor is missing.', form);
    }
    if (op === 'remove' && args.passthrough.length > 0) {
      return bad('only `set` takes a program.', form);
    }
  }

  try {
    if (op === 'remove' && !readActors(configDir).some((a) => a.name === name)) {
      return ctx.fail(`the actor "${name}" is not defined on this machine: nothing to remove. \`machine actor list\` shows the actors`);
    }
    if (op !== 'list') {
      updateActor(configDir, name as string, op === 'set' ? args.passthrough : undefined);
    }
    const actors = readActors(configDir);
    const done = op === 'set'
      ? `[ok] actor defined in ${actorsFile(configDir)}; no restart needed, messages waiting for it are delivered within seconds`
      : `[ok] actor "${name}" removed: the messages waiting for it stay blocked until it is defined again`;
    emit({ actors }, op === 'list' ? `Actors on this machine:\n${lines(actors)}\n` : `${done}\n${lines(actors)}\n`);
    return EXIT.ok;
  } catch (e) {
    return ctx.fail(getErrorMessage(e));
  }
}
