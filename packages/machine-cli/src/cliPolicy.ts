import { nextBlock, nextLines } from './nextBlock.js';
import { runRequests } from './cliRequests.js';
import { REQUESTS_FULL } from './pendingHint.js';
import { InputDeclarationError, SHELLS, type Shell, getErrorMessage } from '@wadeck-app/machine-core';
import { inputOf } from './allowText.js';
import { msysGuard } from './msysGuard.js';
import type { Prompt } from './admin.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { NotInitializedError } from './errors.js';
import { EXIT, editExit, parseIndex, type CommandContext, type UsageProblem } from './cliTypes.js';
import { readPolicyMode } from './policyMode.js';
import { runDelegate, runLocalAllow, runLocalBlock, runLocalCmdAlias, runLocalEnable, type LocalIo } from './policyLocal.js';
import { runLocalAllowSet, runLocalDenySet } from './policyLocalSet.js';
import { cmdAliasWords } from './cmdAliasFlags.js';
import { actorWords, runLocalActor } from './adminActor.js';
import { unknownSubcommandMessage } from './cliHelp.js';
import { arityProblem, problem, quotingProblem, unknownShellProblem, usageFail } from './usageFail.js';

// `machine policy local enable | local | delegate | allow` (hard rule 4 as amended): the machine manages its own allow list.

export async function runPolicyModeCommand(ctx: CommandContext, io: { prompt: Prompt; ask: (label: string) => Promise<string> }): Promise<number> {
  const { args, rest, configDir, fail, emit } = ctx;
  // A usage error: `[fail] cause`, `Fix: the command to type`; the whole usage line goes to the log.
  const bad = (p: UsageProblem): number => usageFail(ctx, p);
  const epochSeconds = () => Math.floor((ctx.io.now?.() ?? new Date()).getTime() / 1000);
  const [sub, first, second] = rest;
  // The questions and the explanations go to the normal output, the warnings to the error output; with --json the document is alone on stdout.
  const local: LocalIo = {
    prompt: io.prompt,
    ask: io.ask,
    say: args.json ? ctx.io.stderr : ctx.io.stdout,
    warn: ctx.io.stderr,
    detail: ctx.out.detail,
    now: epochSeconds,
  };
  try {
    if (sub === 'local') {
      if (first === undefined) {
        const mode = readPolicyMode(configDir);
        emit(
          mode.mode === 'local' ? { policyMode: 'local', localPolicyKeyId: mode.localKeyId, since: mode.since } : { policyMode: 'admin' },
          mode.mode === 'local'
            ? `policy mode: local (this machine manages its own allow list, policy key ${mode.localKeyId})\nwhat waits for your approval: \`machine requests --full\`; edit the list with \`machine policy allow\`, give it back with \`machine policy delegate\`\n`
            : 'policy mode: admin (the allow list is signed by the admin)\ntake it over with `machine policy local enable`\n',
        );
        return EXIT.ok;
      }
      if (first !== 'enable' || second !== undefined) {
        return bad(first === 'enable' ? arityProblem('policy local enable', '', undefined, second, 'usage: machine policy local enable [--hint <text>]') : problem(`unknown policy local subcommand "${first}".`, 'machine policy local enable', unknownSubcommandMessage('policy', `local ${first}`)));
      }
      const r = await runLocalEnable(configDir, { ...local, ...(args.hint !== undefined ? { hint: args.hint } : {}) });
      emit(
        { policyMode: 'local', localPolicyKeyId: r.keyId, setAside: r.setAside },
        [
          `[ok] this machine now manages its own allow list`,
          `policy key id: ${r.keyId}`,
          'the allow list is EMPTY: every command from a peer is refused until you allow one',
          '',
          ...nextLines([['machine policy allow -- <command>', 'the exact command line a peer may run here'], ['machine policy allow --list', 'shows the list']]),
          '',
          'back to the admin: `machine policy delegate`. The passphrase is asked each time and cannot be recovered: if it is lost the list stays as it is (getting-started.md, "Forgotten local passphrase")',
          '',
        ].join('\n'),
      );
      return EXIT.ok;
    }

    if (sub === 'delegate') {
      if (first !== undefined) {
        return bad(arityProblem('policy delegate', '', undefined, first));
      }
      const r = await runDelegate(configDir, local);
      emit(
        { policyMode: 'admin', archivedKey: r.archivedKey, ...(r.archivedPolicy !== undefined ? { archivedPolicy: r.archivedPolicy } : {}) },
        [
          '[ok] allow list given back to the admin: the allow list is EMPTY until the admin signs and sends a policy for this machine',
          `the local policy key was archived: ${r.archivedKey} (no longer used, delete it by hand when you do not need it)`,
          'on the admin machine: `machine admin allow <this machine> -- <command>`',
          '',
        ].join('\n'),
      );
      return EXIT.ok;
    }

    if (sub === 'actor') {
      const parsed = actorWords(rest.slice(1), args.passthrough, 'machine policy');
      if (!parsed.ok) {
        return bad(parsed.problem);
      }
      const r = await runLocalActor(configDir, { ...local, mode: parsed.mode, ...(parsed.name !== undefined ? { name: parsed.name } : {}), ...(parsed.command !== undefined ? { command: parsed.command } : {}) });
      emit(r, '');
      return editExit(r);
    }

    if (sub === 'cmd-alias') {
      // Command aliases <@name> of THIS machine (command-aliases.md section 7): `set <name> <text>`, `rm <name>`, `list`.
      const parsed = cmdAliasWords(rest.slice(1), args.passthrough, 'machine policy');
      if (!parsed.ok) {
        return bad(parsed.problem);
      }
      const r = await runLocalCmdAlias(configDir, { ...local, mode: parsed.mode, ...(parsed.name !== undefined ? { name: parsed.name } : {}), ...(parsed.text !== undefined ? { text: parsed.text } : {}) });
      emit(r, '');
      return editExit(r);
    }

    if (sub === 'block') {
      const blockUsage = 'usage: machine policy block [--shell cmd|ps|bash|sh] [--reason <text>] -- <command> | machine policy block --remove [--shell <shell>] (-- <command> | --index <n>)';
      if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
        return bad(unknownShellProblem(args.shell, 'machine policy block', '-- <command>'));
      }
      const blockWords = args.passthrough.length > 0 ? args.passthrough : rest.slice(1);
      const blockIndex = parseIndex(args.index);
      if (!blockIndex.ok) {
        return bad(problem(`${blockIndex.message}.`, 'machine policy allow --list', blockUsage));
      }
      if (blockIndex.index !== undefined && blockWords.length > 0) {
        return bad(problem('--index replaces the command: give one or the other.', `machine policy block --remove --index ${blockIndex.index}`, blockUsage));
      }
      // violations-suppress: shared/no-out-of-repo-path example of an MSYS rewrite in a comment, no path is used
      // A text that Git Bash rewrote ("/path" into "C:/Program Files/Git/path") is refused before anything is read or signed (and before the quoting check), unless acknowledged.
      if (blockIndex.index === undefined && blockWords.length > 0) {
        const msys = msysGuard(blockWords.join(' '), { verb: 'policy-block', reference: '', acknowledged: args.allowMsysPaths === true });
        if (msys.kind === 'refuse') {
          return ctx.out.fail(msys.cause, msys.fix, EXIT.usage);
        }
        if (msys.kind === 'warn') {
          ctx.io.stderr(msys.text);
        }
      }
      if (blockIndex.index === undefined) {
        if (blockWords.length === 0) {
          return bad(problem('`machine policy block` needs a command.', 'machine policy block -- <command>', blockUsage));
        }
        if (blockWords.length > 1 && blockWords.some((word) => /[\s"'`]/.test(word))) {
          return bad(quotingProblem('machine policy block', 'blocked'));
        }
      }
      if (args.remove && args.reason !== undefined) {
        return bad(problem('--reason is the words of a block you add: it cannot be combined with --remove.', 'machine policy block --reason "<text>" -- <command>', blockUsage));
      }
      const r = await runLocalBlock(configDir, {
        ...local,
        mode: args.remove ? 'remove' : 'block',
        ...(blockIndex.index === undefined ? { command: blockWords.join(' ') } : { index: blockIndex.index }),
        ...(args.shell !== undefined ? { shell: args.shell as Shell } : {}),
        ...(args.reason !== undefined ? { reason: args.reason } : {}),
        defaultShell: process.platform === 'win32' ? 'cmd' : 'sh',
      });
      emit(r, '');
      return editExit(r);
    }

    if (sub === 'allow-set' || sub === 'deny-set') {
      // The sets of commands a caller asked of THIS machine (`machine batch-allow`), decided here with the local policy key (MACH-168).
      const setUsage = 'usage: machine policy allow-set <set-id> (--entries <numbers or ids> | --all-entries | --aliases <names>) [--aliases <names>] [--times <n> | --for <duration> | --until <date>] | machine policy deny-set <set-id> [--reason <text>]';
      const form = sub === 'allow-set' ? '<set-id> --entries <numbers or ids>' : '<set-id>';
      if (first === undefined) {
        return bad(arityProblem(`policy ${sub}`, form, 'the id of a set', undefined, setUsage));
      }
      if (second !== undefined) {
        return bad(arityProblem(`policy ${sub}`, form, undefined, second, setUsage));
      }
      if (!/^[0-9a-f][0-9a-f-]{7,35}$/.test(first)) {
        return bad(problem(`"${first.slice(0, 40)}" is not a set id.`, 'machine requests', `${setUsage} (give the first 8 or more characters of the id that \`machine requests\` prints: 0-9, a-f and -)`));
      }
      const lifetimeGiven = [args.times, args.for, args.until].some((v) => v !== undefined);
      if (sub === 'deny-set') {
        if (lifetimeGiven || args.entries !== undefined || args.allEntries === true || args.aliasPicks !== undefined) {
          return bad(problem('`machine policy deny-set` signs nothing, so it takes no lifetime, no --entries, no --all-entries and no --aliases.', `machine policy deny-set ${first}`, setUsage));
        }
        const r = await runLocalDenySet(configDir, { setId: first, ...(args.reason !== undefined ? { reason: args.reason } : {}), say: local.say });
        emit(r, '');
        return EXIT.ok;
      }
      const chosen = [args.entries !== undefined, args.allEntries === true].filter(Boolean).length;
      if (chosen > 1 || (chosen === 0 && args.aliasPicks === undefined)) {
        return bad(problem('choose what to do with the set: --entries, --all-entries or --aliases.', `machine policy allow-set ${first} --entries <numbers or ids>`, `${setUsage} (--entries <numbers or ids> signs those entries, --all-entries signs every entry that can be signed, --aliases <names> signs proposed command aliases (alone or with the entries); \`machine requests\` lists the entries and aliases with their numbers and names; to refuse the whole set: \`machine policy deny-set ${first}\`)`));
      }
      if (args.reason !== undefined) {
        return bad(problem('--reason belongs to `machine policy deny-set`.', `machine policy deny-set ${first} --reason "<text>"`, setUsage));
      }
      const r = await runLocalAllowSet(configDir, {
        ...local,
        setId: first,
        action: args.allEntries === true ? { kind: 'all' } : args.entries !== undefined ? { kind: 'entries', text: args.entries } : { kind: 'aliases' },
        ...(args.aliasPicks !== undefined ? { aliasPicks: args.aliasPicks } : {}),
        ...(args.allowMsysPaths === true ? { allowMsysPaths: true } : {}),
        lifetime: { ...(args.times !== undefined ? { times: args.times } : {}), ...(args.for !== undefined ? { for: args.for } : {}), ...(args.until !== undefined ? { until: args.until } : {}) },
      });
      emit(r, '');
      return EXIT.ok;
    }

    // sub === 'allow'
    const usage ='usage: machine policy allow [--shell cmd|ps|bash|sh] [--peer <machine>] [--times <n> | --for <duration> | --until <date>] [--renew] -- <command> | machine policy allow --remove [--shell <shell>] [--peer <machine>] (-- <command> | --index <n>) | machine policy allow --list';
    if (args.list && args.remove) {
      return bad(problem('--list and --remove cannot be combined.', 'machine policy allow --list', usage));
    }
    if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
      return bad(unknownShellProblem(args.shell, 'machine policy allow', '-- <command>'));
    }
    const words = args.passthrough.length > 0 ? args.passthrough : rest.slice(1);
    const parsedIndex = parseIndex(args.index);
    const index = parsedIndex.ok ? parsedIndex.index : undefined;
    if (!parsedIndex.ok) {
      return bad(problem(`${parsedIndex.message}.`, 'machine policy allow --list', usage));
    }
    if (index !== undefined && words.length > 0) {
      return bad(problem('--index replaces the command: give one or the other.', `machine policy allow --remove --index ${index}`, usage));
    }
    // violations-suppress: shared/no-out-of-repo-path example of an MSYS rewrite in a comment, no path is used
    // A text that Git Bash rewrote ("/path" into "C:/Program Files/Git/path") is refused before anything is read or signed (and before the quoting check), unless acknowledged.
    if (index === undefined && words.length > 0) {
      const msys = msysGuard(words.join(' '), { verb: 'policy-allow', reference: '', acknowledged: args.allowMsysPaths === true });
      if (msys.kind === 'refuse') {
        return ctx.out.fail(msys.cause, msys.fix, EXIT.usage);
      }
      if (msys.kind === 'warn') {
        ctx.io.stderr(msys.text);
      }
    }
    if (args.list) {
      if (words.length > 0 || args.peer !== undefined) {
        return bad(problem('--list takes no command and no --peer.', 'machine policy allow --list', usage));
      }
    } else if (index === undefined) {
      if (words.length === 0 && !args.remove && args.peer === undefined) {
        // MACH-198 (D-198-1): no command, no --list/--remove: do not just fail, show what waits (the same listing as `machine requests`) and the next step.
        const code = await runRequests({ ...ctx, rest: [] });
        if (code === EXIT.ok && !args.json) {
          ctx.io.stdout(nextBlock([['machine policy allow --shell <shell> -- <command>', `allow one of them: \`${REQUESTS_FULL}\` prints the exact command of each`], ['machine policy allow --list', 'what is allowed here']]));
        }
        return code;
      }
      if (words.length === 0) {
        return bad(problem('`machine policy allow` needs a command.', 'machine policy allow -- <command>', usage));
      }
      if (words.length > 1 && words.some((word) => /[\s"'`]/.test(word))) {
        return bad(quotingProblem('machine policy allow', 'allowed'));
      }
    }
    const mode = args.list ? 'list' : args.remove ? 'remove' : 'allow';
    if (args.actor !== undefined && mode !== 'allow') {
      return bad(problem('--actor names the actor of an entry you add: it cannot be combined with --remove or --list.', 'machine policy allow --actor <name> -- <command>', usage));
    }
    let declared: ReturnType<typeof inputOf>;
    try {
      declared = inputOf(args);
    } catch (e) {
      if (e instanceof InputDeclarationError) {
        return bad(problem(`${getErrorMessage(e)}. Nothing was signed.`, `machine policy allow --stdin text --stdin-chars letters+digits+space -- <command>`));
      }
      throw e;
    }
    const r = await runLocalAllow(configDir, {
      ...local,
      mode,
      ...(mode !== 'list' && index === undefined ? { command: words.join(' ') } : {}),
      ...(index !== undefined ? { index } : {}),
      ...(mode === 'allow' ? { lifetime: { ...(args.times !== undefined ? { times: args.times } : {}), ...(args.for !== undefined ? { for: args.for } : {}), ...(args.until !== undefined ? { until: args.until } : {}) } } : {}),
      ...(mode === 'allow' && args.renew ? { renew: true } : {}),
      ...(mode === 'allow' && args.actor !== undefined ? { actor: args.actor } : {}),
      ...(declared !== undefined ? { input: declared.declaration, inputAdded: declared.added } : {}),
      ...(args.shell !== undefined ? { shell: args.shell as Shell } : {}),
      ...(args.peer !== undefined ? { peer: args.peer } : {}),
      defaultShell: process.platform === 'win32' ? 'cmd' : 'sh',
    });
    emit(r, '');
    return editExit(r);
  } catch (e) {
    if (e instanceof UnresolvedReferenceError) {
      return fail(getErrorMessage(e), EXIT.reference);
    }
    if (e instanceof NotInitializedError) {
      return fail(getErrorMessage(e));
    }
    throw e;
  }
}
