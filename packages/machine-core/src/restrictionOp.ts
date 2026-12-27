import { hasAliasMarker } from './commandAlias.js';
import { TIME_SYNC_FIX } from './clockSkew.js';
import { commandTextProblem, SHELLS, type PolicyBody, type Shell } from './policy.js';
import type { OpItem } from './policyOp.js';

// The parts of a restriction that the admin side needs and that are not the store: the items of an op built WITHOUT reading the target, the words that say what became of
// an op, and the policy that answers a reset token (policy-deltas-candidate.md 2.1, 2.3, 3.1). Pure: no I/O, no clock (the caller gives `now`).

export type RestrictionRequest = { kind: 'remove'; command: string; shell?: Shell | undefined } | { kind: 'block'; command: string; shell: Shell };

export type RestrictionItems =
  | { ok: true; items: OpItem[] }
  /** `needs-read`: the request cannot be an op (it needs what only a read of the target tells); `invalid`: wrong whatever the target says. */
  | { ok: false; reason: 'needs-read' | 'invalid'; message: string };

/**
 * The items of the op for a request. Nothing is read from the target, so an entry is named by its text and shell only: a removal without a shell names every shell (the entry
 * is removed under whichever shell it was allowed; one that does not exist is retained and harmless, 2.2 rule 5). A text with a command alias cannot be expanded without the
 * aliases of the target: it is `needs-read` and the caller builds a whole policy.
 */
export function restrictionItems(request: RestrictionRequest): RestrictionItems {
  const problem = commandTextProblem(request.command);
  if (problem !== undefined) {
    return { ok: false, reason: 'invalid', message: `${problem}: nothing was signed` };
  }
  if (hasAliasMarker(request.command)) {
    return {
      ok: false,
      reason: 'needs-read',
      message: 'the text names a command alias (<@name>): its expansion is in the policy of the machine, so it cannot be signed without reading it. It goes as a whole policy built on a read of the machine',
    };
  }
  if (request.kind === 'block') {
    return { ok: true, items: [{ list: 'deny', shell: request.shell, text: request.command, action: 'put', expanded: request.command }] };
  }
  const shells: readonly Shell[] = request.shell === undefined ? SHELLS : [request.shell];
  return { ok: true, items: shells.map((shell) => ({ list: 'defaults', shell, text: request.command, action: 'remove' as const, expanded: request.command })) };
}

export interface OpStateContext {
  /** The machine the op was signed for. */
  name: string;
  /** Epoch seconds on THIS machine. */
  now: number;
  /** The end of the admission window of the op, from the signed body. */
  notAfter: number;
}

export interface OpStateText {
  /** `applied`, `lifted`, `waiting`, `held`, `refused`, `expired`: one word the list can sort and colour. */
  label: 'applied' | 'lifted' | 'shadowed' | 'waiting' | 'held' | 'refused' | 'expired';
  /** What happened, with the reason token as the target gave it. */
  cause: string;
  /** What to do; empty when nothing is to be done. */
  fix: string;
  /** No later answer can change it. */
  final: boolean;
}

const UPDATE = (name: string): string => `${name} may run a newer or older build than this machine: run \`machine cli update\` on both, then \`machine admin policy ops ${name}\``;

/** reason -> [cause, fix] of a restriction the target keeps and looks at again every round. */
const DEFERRED: Record<string, (name: string) => [string, string]> = {
  'not-yet-valid': (n) => [`${n} judges the restriction dated in the future (its clock differs from this machine's)`, `fix the clock of ${n} or of this machine (${TIME_SYNC_FIX}); the restriction stays queued and applies by itself`],
  'store-full': (n) => [`${n} already holds the most restrictions it keeps (256)`, `a whole policy that reads the retained restrictions drops them; \`reads\` is not built in the CLI yet (MACH-194 P6): until then ${n} cannot take more`],
  'deny-list-full': (n) => [`the blocks of ${n} (with the retained ones) would exceed the 50 it can hold`, `remove blocks that are not needed with \`machine admin block ${n} --remove\`, or prefer one typed block to several exact ones`],
  'fold-invalid': (n) => [`the restriction does not fit the policy ${n} holds now`, `read the policy again (\`machine admin policy refresh ${n}\`) and sign the restriction again if it is still wanted`],
  'store-damaged': (n) => [`the restriction store of ${n} is damaged: no policy is in force there`, `\`machine admin policy reset ${n}\` signs the repair (it drops the restrictions retained there, and says so first)`],
  'store-missing': (n) => [`the restriction store of ${n} is gone (a file was deleted)`, `${n} needs a whole policy signed on its version; \`machine admin policy reset ${n}\` explains the state (recovery from the CLI is not built yet)`],
  'store-rolled-back': (n) => [`the restriction store of ${n} was rolled back to an older state (a restored backup or a deleted file)`, `${n} needs a whole policy signed on its version; \`machine admin policy reset ${n}\` explains the state (recovery from the CLI is not built yet)`],
  'store-unsupported': (n) => [`the file system of ${n} cannot hold the restriction store (no hard links)`, `a restriction to ${n} must go as a whole policy: move its configuration directory to a file system with hard links (NTFS, ext4, APFS)`],
  'base-damaged': (n) => [`the policy installed on ${n} does not verify, so a restriction cannot be added to it`, `reinstall the policy on ${n}: \`machine policy install <file>\` there, or sign a new one from here`],
  'store-busy': (n) => [`${n} could not commit it (another writer was faster, 5 times in a row)`, `nothing: ${n} tries again by itself at its next round; if it stays, run \`machine cli self-check\` on ${n}`],
  'store-io': (n) => [`${n} could not read or write its restriction store`, `look at the daemon log on ${n} (\`machine cli logs\`) for the file and the system error, fix permissions or disk space there`],
};

/** reason -> fix of a restriction the target refused for good (acknowledged and deleted there). */
const REFUSED: Record<string, (name: string) => string> = {
  expired: () => 'sign it again (a new op with a new window)',
  'bad-signature': () => 'the signature does not match the admin key pinned there: compare `machine admin key status` on both machines',
  'wrong-admin-key': () => 'it is signed by another admin key than the one pinned there: compare `machine admin key status` on both machines',
  'wrong-target': (n) => `it was addressed to another machine than ${n}: sign it again for ${n}`,
  'wrong-mode': (n) => `${n} manages its own allow list (policy mode local): use \`machine policy block -- <command>\` or \`machine policy allow\` on ${n}, or \`machine policy delegate\` there`,
  'unknown-level': UPDATE,
  malformed: UPDATE,
  'invalid-admin-key': () => 'compare `machine admin key status` on both machines',
  'id-conflict': () => 'an op with this id and other content was already admitted: sign the restriction again (a new id)',
  'clock-ahead': () => 'the clock of the signing machine is more than 2 minutes ahead of this machine: fix the time sync of the signing machine (and check this one), then sign it again',
  'window-too-long': () => 'sign it again with a window of at most 30 days',
  'fold-invalid': (n) => `the restriction is not valid for the policy of ${n}: sign it again after \`machine admin policy refresh ${n}\``,
};

/** The words for the state the target reported (`op-status`, display only: "reported by the target, not verified"). */
export function describeOpState(state: string, ctx: OpStateContext): OpStateText {
  const late = ctx.now > ctx.notAfter;
  if (state === 'admitted') {
    return { label: 'applied', cause: `${ctx.name} reports it applied`, fix: '', final: true };
  }
  if (state === 'lifted') {
    return { label: 'lifted', cause: `${ctx.name} reports that a later whole policy named it and lifted it`, fix: '', final: true };
  }
  if (state === 'shadowed') {
    return { label: 'shadowed', cause: `${ctx.name} admitted it, but a later write on the same command wins: it is not in force`, fix: 'if the command should be allowed, sign it again (a new op is dated now and wins over the older write); if the later write is the intent, nothing to do', final: true };
  }
  if (state === 'unknown') {
    return late
      ? { label: 'expired', cause: `${ctx.name} never admitted it before it expired`, fix: 'sign it again (a new op with a new window)', final: true }
      : { label: 'waiting', cause: `${ctx.name} does not know it yet: it is waiting for the machine to come online, or it was lost`, fix: `wait for ${ctx.name}; \`machine admin policy ops ${ctx.name} --resend\` sends it again (safe to repeat)`, final: false };
  }
  if (state.startsWith('deferred:')) {
    const reason = state.slice('deferred:'.length);
    const known = DEFERRED[reason];
    if (late) {
      return { label: 'expired', cause: `${ctx.name} held it (${reason}) until it expired`, fix: 'fix the cause, then sign it again (a new op with a new window)', final: true };
    }
    if (known === undefined) {
      return { label: 'held', cause: `${ctx.name} holds it for a reason this build does not know (${reason})`, fix: UPDATE(ctx.name), final: false };
    }
    const [cause, fix] = known(ctx.name);
    return { label: 'held', cause: `${cause} (${reason})`, fix, final: false };
  }
  if (state.startsWith('refused:')) {
    const reason = state.slice('refused:'.length);
    const fix = REFUSED[reason];
    return { label: 'refused', cause: `${ctx.name} refused it for good (${reason})`, fix: fix === undefined ? UPDATE(ctx.name) : fix(ctx.name), final: true };
  }
  return { label: 'held', cause: `${ctx.name} reported a state this build does not know (${state.slice(0, 40)})`, fix: UPDATE(ctx.name), final: false };
}

export interface ResetContext {
  target: string;
  adminKeyId: string;
  /** Epoch seconds. */
  now: number;
  windowSeconds?: number;
}

/**
 * The policy that answers a reset token (2.3): the lists of `current` (the last verified copy, or nothing) on the reset base, version 6, carrying the token, and no `reads`
 * (a reset names no retained restriction: it drops them). The caller shows what it drops and what it keeps. Widening is the point of a reset: it needs the signature.
 */
export function buildResetBody(current: PolicyBody | undefined, ctx: ResetContext, reset: { token: string; resetBase: number }): PolicyBody {
  if (current !== undefined && current.target !== ctx.target) {
    throw new Error(`the copy of the policy is written for another machine (${current.target}), not for ${ctx.target}: it cannot be the base of a reset`);
  }
  const copy = JSON.parse(JSON.stringify(current ?? { defaults: [], peers: {} })) as Pick<PolicyBody, 'defaults' | 'peers' | 'deny' | 'aliases'>;
  return {
    v: 6,
    target: ctx.target,
    version: reset.resetBase + 1,
    baseVersion: reset.resetBase,
    adminKeyId: ctx.adminKeyId,
    issuedAt: ctx.now,
    notBefore: ctx.now,
    notAfter: ctx.now + (ctx.windowSeconds ?? 7 * 24 * 3600),
    defaults: copy.defaults,
    peers: copy.peers,
    ...(copy.deny === undefined || copy.deny.length === 0 ? {} : { deny: copy.deny }),
    ...(copy.aliases === undefined || copy.aliases.length === 0 ? {} : { aliases: copy.aliases }),
    resets: reset.token,
  };
}
