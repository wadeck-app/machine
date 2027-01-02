import { POLICY_READ_DOMAIN, isBodySigner, newPolicyReadBody, signPolicyRead, type AdminSigner, type Json } from '@wadeck-app/machine-webcrypto';
import type { SignedPolicy } from '@wadeck-app/machine-core';
import type { AllowApi, AllowContext } from './allowFlow.js';
import { wakingStore } from './wakingStore.js';

// MACH-174 D2: before the page builds a change of ANOTHER machine, the key it is about to sign with first signs a `policy-read` (domain machine/policy-read/v1); the
// backend forwards it, the daemon verifies the answer (ten checks) and the page builds on THAT base, never on "the last policy signed here". One unlock covers the read
// and the policy. A target that cannot answer (unreachable, an older build) is a CHOICE: the error below carries what the card must say; signing on the copy held here
// happens only when the person picks it (`onCopy`), with the note that it was not read.

/** The target cannot tell its policy now: nothing was signed. The card offers the fix, and (only when a copy is held here) the explicit choice to sign on that copy. */
export class ReadUnavailableError extends Error {
  readonly reason: 'unreachable' | 'peer-too-old';
  /** What the daemon said, without the advice: a batch lists one per machine. */
  readonly problem: string;
  readonly fix: string;
  readonly target: { uuid: string; name: string };
  readonly copyVersion: number;
  /** False when no copy is held here: building from nothing on a target that may hold a policy could only be refused, so no button offers it. */
  readonly canSignOnCopy: boolean;
  readonly notes: string[];
  private readonly input: ReadUnavailableInput;
  constructor(input: ReadUnavailableInput) {
    super(`${input.message}. Nothing was signed. ${input.fix.charAt(0).toUpperCase()}${input.fix.slice(1)}`);
    this.name = 'ReadUnavailableError';
    this.input = input;
    this.reason = input.reason;
    this.problem = input.message;
    this.fix = input.fix;
    this.target = input.target;
    this.copyVersion = input.copy.version;
    this.canSignOnCopy = input.copy.current !== null;
    this.notes = input.notes;
  }

  /** The failure after a wake that got no answer (or could not be tried): the same choice, with the cause of the wake. */
  notWoken(cause: string): ReadUnavailableError {
    return new ReadUnavailableError({ ...this.input, message: `${this.target.name} did not wake: ${cause.replace(/\.+$/, '')}` });
  }
}

interface ReadUnavailableInput {
  reason: 'unreachable' | 'peer-too-old';
  message: string;
  fix: string;
  target: { uuid: string; name: string };
  copy: { version: number; current: SignedPolicy | null };
  notes: string[];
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

const NOT_SIGNED_OLDER = 'the module backend is older than this page: it does not tell which machine this is, so the policy of the target cannot be read. Update the machine module (`app-core-cli update`) and reload the page. Nothing was signed';

/** True when nothing is read for this context: the machine itself (its policy is installed here), or the person chose the copy held here. */
const readsNothing = (context: AllowContext, copyChosen: boolean): boolean => context.toSelf || copyChosen;

/** The note of a signature built on the copy held here, by choice: loud, with the command that refreshes it. */
function copyNote(context: AllowContext): string {
  const name = context.target.name;
  return `Built on the copy held here (version ${context.current?.body.version ?? 0}), NOT read from ${name}: run \`machine admin policy refresh ${name}\` first if another admin machine changed its policy`;
}

/** The uuid of this machine, which the read names as its source: only a backend that tells it can have the page read. */
function sourceOf(context: AllowContext): string {
  const selfUuid = context.noticeRecipients?.selfUuid;
  if (selfUuid === undefined) {
    throw new Error(NOT_SIGNED_OLDER);
  }
  return selfUuid;
}

/** Posts one signed read and turns the answer into the context to build on, or throws `ReadUnavailableError` (the target cannot answer). */
async function askRead(api: AllowApi, context: AllowContext, request: unknown): Promise<FreshContext> {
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
    // MACH-382: absent when the target did not say; the context of another machine holds nothing before the read.
    const held = answer['heldByWrites'] as AllowContext['heldByWrites'];
    return { context: { ...context, current, source: 'read from the machine now', ...(held === undefined ? {} : { heldByWrites: held }) }, notes };
  }
  const copy = answer['copy'];
  const reason = answer['reason'];
  if ((reason !== 'unreachable' && reason !== 'peer-too-old') || typeof answer['message'] !== 'string' || typeof answer['fix'] !== 'string' || !isObject(copy) || typeof copy['version'] !== 'number' || (copy['current'] !== null && !isSigned(copy['current']))) {
    throw unexpected();
  }
  throw new ReadUnavailableError({ reason, message: answer['message'], fix: answer['fix'], target: context.target, copy: { version: copy['version'], current: copy['current'] as SignedPolicy | null }, notes });
}

/**
 * The context to build on. The machine itself: as it is (its policy is installed here). Another machine: the base read from it with `key`, or with `onCopy` the copy held
 * here, said loudly. Throws `ReadUnavailableError` when the target cannot answer, and a plain error for everything else (the daemon's refusal keeps its message).
 */
export async function freshContext(api: AllowApi, key: { privateKey: AdminSigner }, context: AllowContext, options: { onCopy: boolean }): Promise<FreshContext> {
  if (readsNothing(context, options.onCopy)) {
    return { context, notes: context.toSelf ? [] : [copyNote(context)] };
  }
  const [answer] = await readAll(api, key, [context], (_context, e) => e);
  if (answer instanceof ReadUnavailableError) {
    throw answer;
  }
  return answer as FreshContext;
}

/** How long `/wake` may take before the page says it is waking: a machine that is awake answers faster, and is never said to be woken. */
export const WAKING_SHOWN_AFTER_MS = 1000;

/**
 * MACH-260: asked BEFORE the reads are signed (with the extension every signature is a click): the daemon returns at once for a machine that answers, is left aside or has no
 * wake setup, else it wakes it and answers when it is up. Returns why the wake failed, by uuid: it is told only if the machine then cannot be read.
 */
export async function wakeTargets(api: AllowApi, targets: ReadonlyArray<{ uuid: string; name: string }>): Promise<Map<string, string>> {
  const failed = new Map<string, string>();
  await Promise.all(
    targets.map(async (target) => {
      let done: (() => void) | undefined;
      const shown = setTimeout(() => (done = wakingStore.begin(target.name)), WAKING_SHOWN_AFTER_MS);
      try {
        await api.post('/wake', { machine: target.uuid, ifConfigured: true });
      } catch (e) {
        failed.set(target.uuid, (e as Error).message);
      } finally {
        clearTimeout(shown);
        done?.();
      }
    }),
  );
  return failed;
}

/** Wakes the targets, signs ONE read per context (with the extension, several go in one `sign-many` message), and reads. A machine that cannot answer is returned as its error. */
async function readAll(api: AllowApi, key: { privateKey: AdminSigner }, contexts: readonly AllowContext[], label: (context: AllowContext, e: Error) => Error): Promise<Array<FreshContext | ReadUnavailableError>> {
  // A backend that cannot have the page read is told before anything is asked of it.
  const sources = contexts.map((c) => {
    try {
      return sourceOf(c);
    } catch (e) {
      throw label(c, e as Error);
    }
  });
  const notWoken = await wakeTargets(api, contexts.map((c) => c.target));
  const bodies = contexts.map((c, i) => newPolicyReadBody({ source: sources[i] as string, target: c.target.uuid, now: Math.floor(Date.now() / 1000) }));
  const signer = key.privateKey;
  let requests: unknown[];
  if (isBodySigner(signer) && signer.signMany !== undefined && bodies.length > 1) {
    const signedMany = await signer.signMany(bodies.map((body) => ({ kind: 'sign' as const, domain: POLICY_READ_DOMAIN, body: body as unknown as Record<string, Json> })), { label: `Read the policy of ${bodies.length} machines` });
    requests = signedMany.map((r) => (r as { signed: unknown }).signed);
  } else {
    requests = [];
    for (const body of bodies) {
      requests.push(await signPolicyRead(body, signer));
    }
  }
  return Promise.all(
    contexts.map(async (context, i) => {
      try {
        return await askRead(api, context, requests[i]);
      } catch (e) {
        if (e instanceof ReadUnavailableError) {
          const cause = notWoken.get(context.target.uuid);
          return cause === undefined ? e : e.notWoken(cause);
        }
        throw label(context, e as Error);
      }
    }),
  );
}

/** One machine of a batch that could not be read: what the dialog says of it, and whether signing on its copy can work. */
export interface UnreadableMachine {
  target: { uuid: string; name: string };
  reason: 'unreachable' | 'peer-too-old';
  message: string;
  fix: string;
  copyVersion: number;
  canSignOnCopy: boolean;
}

/** A batch where at least one machine could not be read: NOTHING was signed. Each machine is listed with its own fix; the choice to sign on copies exists only when every listed machine holds one. */
export class BatchReadUnavailableError extends Error {
  readonly machines: UnreadableMachine[];
  readonly canSignOnCopy: boolean;
  constructor(machines: UnreadableMachine[]) {
    super(`${machines.map((m) => `${m.message}. ${m.fix.charAt(0).toUpperCase()}${m.fix.slice(1)}`).join('. ')}. Nothing was signed`);
    this.name = 'BatchReadUnavailableError';
    this.machines = machines;
    this.canSignOnCopy = machines.every((m) => m.canSignOnCopy);
  }
}

/**
 * Every context of a batch, read ONCE per other machine with the one unlocked key (this machine, and the machines in `copyFor`, are not read). The reads are independent
 * documents: with the extension they go in ONE `sign-many` message (one extra confirmation for the whole batch), otherwise they are signed one after the other with the key.
 * A machine that cannot answer does not stop the others being read: all are listed in ONE `BatchReadUnavailableError`. Any other refusal throws, naming the machine.
 */
export async function freshContexts(api: AllowApi, key: { privateKey: AdminSigner }, contexts: readonly AllowContext[], options: { copyFor: ReadonlySet<string> }): Promise<FreshContext[]> {
  const toRead = contexts.filter((c) => !readsNothing(c, options.copyFor.has(c.target.uuid)));
  const answers = await readAll(api, key, toRead, (context, e) => new Error(`on "${context.target.name}": ${e.message}`));
  const unreadable = answers.filter((a): a is ReadUnavailableError => a instanceof ReadUnavailableError);
  if (unreadable.length > 0) {
    throw new BatchReadUnavailableError(unreadable.map((e) => ({ target: e.target, reason: e.reason, message: e.problem, fix: e.fix, copyVersion: e.copyVersion, canSignOnCopy: e.canSignOnCopy })));
  }
  const byUuid = new Map(toRead.map((c, i) => [c.target.uuid, answers[i] as FreshContext]));
  return contexts.map((c) => byUuid.get(c.target.uuid) ?? { context: c, notes: c.toSelf ? [] : [copyNote(c)] });
}
