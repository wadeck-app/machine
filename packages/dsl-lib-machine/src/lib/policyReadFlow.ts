import { newPolicyReadBody, signPolicyRead, type AdminSigner } from '@wadeck-app/machine-webcrypto';
import type { SignedPolicy } from '@wadeck-app/machine-core';
import type { AllowApi, AllowContext } from './allowFlow.js';

// MACH-174 D2: before the page builds a change of ANOTHER machine, the key it is about to sign with first signs a `policy-read` (domain machine/policy-read/v1); the
// backend forwards it, the daemon verifies the answer (ten checks) and the page builds on THAT base, never on "the last policy signed here". One unlock covers the read
// and the policy. A target that cannot answer (unreachable, an older build) is a CHOICE: the error below carries what the card must say; signing on the copy held here
// happens only when the person picks it (`onCopy`), with the note that it was not read.

/** The target cannot tell its policy now: nothing was signed. The card offers the fix, and (only when a copy is held here) the explicit choice to sign on that copy. */
export class ReadUnavailableError extends Error {
  readonly reason: 'unreachable' | 'peer-too-old';
  readonly fix: string;
  readonly target: { uuid: string; name: string };
  readonly copyVersion: number;
  /** False when no copy is held here: building from nothing on a target that may hold a policy could only be refused, so no button offers it. */
  readonly canSignOnCopy: boolean;
  readonly notes: string[];
  constructor(input: { reason: 'unreachable' | 'peer-too-old'; message: string; fix: string; target: { uuid: string; name: string }; copy: { version: number; current: SignedPolicy | null }; notes: string[] }) {
    super(`${input.message}. Nothing was signed. ${input.fix.charAt(0).toUpperCase()}${input.fix.slice(1)}`);
    this.name = 'ReadUnavailableError';
    this.reason = input.reason;
    this.fix = input.fix;
    this.target = input.target;
    this.copyVersion = input.copy.version;
    this.canSignOnCopy = input.copy.current !== null;
    this.notes = input.notes;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const unexpected = (): Error =>
  new Error('the module backend sent an unexpected answer for the policy read: the page and the module are not the same version: update the machine module (`app-core-cli update`) and reload the page');

const isSigned = (v: unknown): v is SignedPolicy => isObject(v) && isObject(v['body']) && typeof v['signature'] === 'string';

export interface FreshContext {
  context: AllowContext;
  /** What the person must know about the base the change is built on (read, replaced, no policy yet, or NOT read). */
  notes: string[];
}

/**
 * The context to build on. The machine itself: as it is (its policy is installed here). Another machine: the base read from it with `key`, or with `onCopy` the copy held
 * here, said loudly. Throws `ReadUnavailableError` when the target cannot answer, and a plain error for everything else (the daemon's refusal keeps its message).
 */
export async function freshContext(api: AllowApi, key: { privateKey: AdminSigner }, context: AllowContext, options: { onCopy: boolean }): Promise<FreshContext> {
  if (context.toSelf) {
    return { context, notes: [] };
  }
  const name = context.target.name;
  if (options.onCopy) {
    const version = context.current?.body.version ?? 0;
    return { context, notes: [`Built on the copy held here (version ${version}), NOT read from ${name}: run \`machine admin policy refresh ${name}\` first if another admin machine changed its policy`] };
  }
  const selfUuid = context.noticeRecipients?.selfUuid;
  if (selfUuid === undefined) {
    throw new Error('the module backend is older than this page: it does not tell which machine this is, so the policy of the target cannot be read. Update the machine module (`app-core-cli update`) and reload the page. Nothing was signed');
  }
  const request = await signPolicyRead(newPolicyReadBody({ source: selfUuid, target: context.target.uuid, now: Math.floor(Date.now() / 1000) }), key.privateKey);
  const answer = await api.post('/policy-read', { machine: context.target.uuid, request });
  if (!isObject(answer) || answer['ok'] !== true || typeof answer['read'] !== 'boolean' || !Array.isArray(answer['notes'])) {
    throw unexpected();
  }
  const notes = (answer['notes'] as unknown[]).filter((n): n is string => typeof n === 'string');
  if (answer['read'] === true) {
    const current = answer['current'];
    if (current !== null && !isSigned(current)) {
      throw unexpected();
    }
    return { context: { ...context, current, source: 'read from the machine now' }, notes };
  }
  const copy = answer['copy'];
  const reason = answer['reason'];
  if ((reason !== 'unreachable' && reason !== 'peer-too-old') || typeof answer['message'] !== 'string' || typeof answer['fix'] !== 'string' || !isObject(copy) || typeof copy['version'] !== 'number' || (copy['current'] !== null && !isSigned(copy['current']))) {
    throw unexpected();
  }
  throw new ReadUnavailableError({ reason, message: answer['message'], fix: answer['fix'], target: context.target, copy: { version: copy['version'], current: copy['current'] as SignedPolicy | null }, notes });
}

/**
 * Batch Allow and the Allowed-page edit (MACH-174 D3, not built) still build on the copy held here. This is the loud sentence they show until they read the target: empty
 * when every machine is this one (its policy is installed here, there is nothing to read).
 */
export function unreadBaseWarning(contexts: Iterable<Pick<AllowContext, 'toSelf' | 'target'>>): string {
  const names = [...new Set([...contexts].filter((c) => !c.toSelf).map((c) => c.target.name))];
  if (names.length === 0) {
    return '';
  }
  const first = names[0] as string;
  return `Built on the copy held here, NOT read from ${names.join(', ')}: if another admin machine changed ${names.length === 1 ? 'its' : 'their'} policy, this signature would be refused as stale or would not include that change. Run \`machine admin policy refresh ${first}\` first${names.length === 1 ? '' : ' (for each machine)'}.`;
}
