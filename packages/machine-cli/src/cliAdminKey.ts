import { runKeyAccept, runKeyList, runKeyMeasure, runKeyReencrypt, runKeyReject } from './adminKeyCommand.js';
import { keyCopyAuditVia } from './adminKeyCopyCli.js';
import { KeyCopyRefusal } from './adminKeyPending.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { runShareKey, shareKeyFailed, shareKeyJson, ShareKeyRefusal } from './adminShareKey.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { NotInitializedError } from './errors.js';
import { PromptTimeoutError } from './prompt.js';
import { RelayError } from './relayClient.js';
import { arityProblem, problem, usageFail } from './usageFail.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// `machine admin key ...` and `machine admin share-key ...` (decision 177, admin-key-distribution.md): the command-line side of the encrypted admin key copies.

export interface KeyCommandIo {
  prompt: (label: string) => Promise<string>;
  ask: (label: string) => Promise<string>;
  /** Epoch seconds. */
  now: () => number;
}

const KEY_USAGE_DETAIL = 'usage: machine admin key [list] | accept [<code>] | reject [<code>] | reencrypt | measure';

/** `machine admin key [list|accept [<code>]|reject [<code>]|reencrypt|measure]`: the key file of this machine and the copies other machines sent. */
export async function runAdminKeyCommand(ctx: CommandContext, io: KeyCommandIo): Promise<number> {
  const { args, rest, configDir, fail, emit } = ctx;
  const [, first, second] = rest;
  const action = first ?? 'list';
  const say = args.json ? ctx.io.stderr : ctx.io.stdout;
  if (args.days !== undefined || args.list || args.remove) {
    return usageFail(ctx, problem('--days, --list and --remove do not apply to `machine admin key`.', 'machine admin key list'));
  }
  try {
    if (action === 'list' && rest[2] === undefined) {
      const r = runKeyList(configDir, io.now());
      emit({ pending: r.pending, adminKeyCopy: r.fileLine ?? null }, r.text);
      return EXIT.ok;
    }
    if ((action === 'accept' || action === 'reject') && rest[3] === undefined) {
      const options = { prompt: io.prompt, ask: io.ask, say, now: io.now, audit: keyCopyAuditVia(ctx) };
      if (action === 'accept') {
        await runKeyAccept(configDir, second, options);
      } else {
        await runKeyReject(configDir, second, options);
      }
      return EXIT.ok;
    }
    if (action === 'reencrypt' && second === undefined) {
      await runKeyReencrypt(configDir, { prompt: io.prompt, say, now: io.now });
      return EXIT.ok;
    }
    if (action === 'measure' && second === undefined) {
      await runKeyMeasure(configDir, { prompt: io.prompt, say });
      return EXIT.ok;
    }
    const known = ['list', 'accept', 'reject', 'reencrypt', 'measure'].includes(action);
    if (!known) {
      return usageFail(ctx, problem(`unknown action "${action}" for \`machine admin key\`.`, 'machine admin key list', KEY_USAGE_DETAIL));
    }
    const extra = action === 'list' ? rest[2] : action === 'accept' || action === 'reject' ? rest[3] : second;
    return usageFail(ctx, arityProblem(`admin key ${action}`, action === 'accept' || action === 'reject' ? '[<code>]' : '', undefined, extra, KEY_USAGE_DETAIL));
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    if (e instanceof KeyCopyRefusal) {
      return ctx.out.fail(getErrorMessage(e), e.fix, EXIT.failure);
    }
    return fail((e as Error).message);
  }
}

/** `machine admin share-key --to <machine>[,<machine>...] [--resend]`: every machine that receives a copy is named, there is no --all. */
export async function runAdminShareKey(ctx: CommandContext, io: KeyCommandIo): Promise<number> {
  const { args, rest, configDir, fail, emit } = ctx;
  if (args.all) {
    return usageFail(ctx, problem('unknown option "--all" for `machine admin share-key`.', 'machine admin share-key --to <machine>[,<machine>...]', 'there is no --all: every machine that receives a copy is named with --to'));
  }
  if (rest[1] !== undefined || args.to === undefined || args.to.trim().length === 0) {
    const detail = 'usage: machine admin share-key --to <machine>[,<machine>...] [--resend]';
    if (rest[1] !== undefined) {
      return usageFail(ctx, arityProblem('admin share-key', `--to ${args.to?.trim() || '<machine>'}`, undefined, rest[1], detail));
    }
    return usageFail(ctx, problem('`machine admin share-key` needs --to.', 'machine admin share-key --to <machine>[,<machine>...]', detail));
  }
  if (args.days !== undefined) {
    return usageFail(ctx, problem('--days does not apply to `machine admin share-key`: a copy of the admin key has no expiry of its own.', `machine admin share-key --to ${args.to}`));
  }
  const references = args.to.split(',').map((r) => r.trim());
  if (references.some((r) => r.length === 0)) {
    return usageFail(ctx, problem('--to names an empty machine.', 'machine admin share-key --to <machine>[,<machine>...]', 'write --to <machine>[,<machine>...] without an empty item'));
  }
  try {
    const r = await runShareKey(configDir, { references, resend: args.resend, prompt: io.prompt, ask: io.ask, say: args.json ? ctx.io.stderr : ctx.io.stdout, now: io.now, audit: keyCopyAuditVia(ctx), detail: ctx.out.detail });
    emit(shareKeyJson(r), '');
    if (r.distribution.formatted.err) {
      ctx.io.stderr(r.distribution.formatted.err);
    }
    // A copy that was not sent is loud: exit 1 (the ones delivered stay delivered).
    return r.distribution.formatted.failed || r.declined.length > 0 || shareKeyFailed(r) ? EXIT.failure : EXIT.ok;
  } catch (e) {
    if (e instanceof ShareKeyRefusal) {
      return ctx.out.fail(getErrorMessage(e), e.fix, EXIT.failure);
    }
    if (e instanceof UnresolvedReferenceError) {
      return ctx.out.fail(getErrorMessage(e), 'machine list shows the machines this machine trusts', EXIT.reference);
    }
    if (e instanceof RelayError || e instanceof NotInitializedError) {
      return fail(getErrorMessage(e));
    }
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    return fail((e as Error).message);
  }
}
