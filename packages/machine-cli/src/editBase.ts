import type { PolicyBody } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { readAdminPin, type Prompt } from './admin.js';
import { readMachine } from './identity.js';
import { useDeliveryWake } from './deliveryWake.js';
import { clockText } from './humanTime.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { fetchVerifiedBase } from './policyBase.js';
import { readPolicyOnPeer } from './policyReadRemote.js';
import { pendingNotice, readPolicyRecord, takeRecordNotices } from './policyRecord.js';
import { PromptTimeoutError } from './prompt.js';

// The base of an admin edit for ANOTHER machine (policy-read-from-target.md, section 2 and D-193-1): unlock the admin key ONCE, read the policy the target enforces now,
// verify it, build on it. One function for `admin allow | block | cmd-alias | allow-set | prune`, never a copy per command. A target that cannot be read (asleep, unreachable, an
// older build) is never a dead end and never an automatic fallback: the person is told, and chooses explicitly to sign on the last verified copy.

/** Connects to the target (wake included) and runs `use` on the session; the real one is `withPeerSession`. Injected in tests. */
export type SessionRunner = <T>(use: (session: PeerSession) => Promise<T>) => Promise<{ ok: true; value: T } | { ok: false; error: string }>;

/** The next step when the target cannot be reached: said before the passphrase, nothing was asked or signed. */
export const unreachableFix = (name: string): string => `start ${name} (if a wake address is configured for it, \`machine wake ${name}\` wakes it), then run the command again. Nothing was signed`;

type Unlocked = Awaited<ReturnType<typeof unlockAdminKeyRetry>>;

export interface EditBaseSource {
  pin: ReturnType<typeof readAdminPin>;
  target: { uuid: string; name: string };
}

export interface PreparedBase {
  /** The policy the change is built on; undefined = from nothing (version 0). */
  current: PolicyBody | undefined;
  /** Where it comes from, for the log line of the review. */
  source: string;
  /** `[warn]` lines to say before the question: moved records, a pending document, an older answer than the copy, the signing on a copy. */
  notes: string[];
  /** The unlocked admin key: the SAME pair signs the read and the policy. */
  pair: Unlocked;
  /** false: the target was NOT read, the change is built on the last verified copy (chosen explicitly). */
  read: boolean;
  /** The sentence that says the base is from nothing, when it is (read: the target has no policy; not read: no verified copy held here). */
  fromNothing: string | undefined;
}

export interface PrepareInput {
  withSession: SessionRunner | undefined;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  /** Where the facts for the command log go (`out.detail`): the base read, its version and the time. */
  detail?: ((text: string) => void) | undefined;
  /** Epoch seconds. */
  now: () => number;
  /** The caller already holds the unlocked key (allow-set read the sets with it). */
  pair?: Unlocked;
  /** The caller already reached the target with that key: no probe. */
  reached?: boolean;
  /** The caller already tried to reach the target and could not (the connection error): no second probe, the explicit choice is offered at once. */
  knownUnreachable?: string;
}

const yes = (answer: string): boolean => /^\s*(y|yes)\s*$/i.test(answer);

/** Reads the policy `source.target` enforces now with the unlocked admin `key` and verifies it (`fetchVerifiedBase`): no question, no fallback; the caller decides what a refusal means. */
export function readVerifiedBase(configDir: string, source: EditBaseSource, o: { withSession: SessionRunner; key: Uint8Array; now: () => number }): ReturnType<typeof fetchVerifiedBase> {
  const { pin, target } = source;
  const selfUuid = readSelf(configDir);
  return fetchVerifiedBase(configDir, {
    target,
    adminPublicKey: pin.adminPublicKey,
    now: o.now(),
    read: async () => {
      const read = await o.withSession((session) => readPolicyOnPeer(session, { adminPrivateKeyPkcs8: o.key, source: selfUuid, target: target.uuid, now: o.now() }));
      return read.ok ? read.value : { ok: false, reason: 'unreachable', message: read.error };
    },
  });
}

export async function prepareEditBase(configDir: string, source: EditBaseSource, o: PrepareInput): Promise<PreparedBase> {
  const { pin, target } = source;
  if (o.withSession === undefined) {
    throw new Error(`internal error: no way to read the policy of "${target.name}" was given to this command: nothing was signed`);
  }
  const withSession = o.withSession;
  let pair = o.pair;
  const unlock = async (): Promise<Unlocked> => (pair ??= await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say)));

  let why: { reason: 'unreachable' | 'peer-too-old'; text: string } | undefined;
  if (o.knownUnreachable !== undefined) {
    why = { reason: 'unreachable', text: `${target.name} cannot be reached (${o.knownUnreachable})` };
  } else if (o.reached !== true) {
    const probe = await withSession(async () => undefined);
    if (!probe.ok) {
      why = { reason: 'unreachable', text: `${target.name} cannot be reached (${probe.error})` };
    }
  }
  if (why === undefined) {
    const fetched = await readVerifiedBase(configDir, source, { withSession, key: (await unlock()).privateKeyPkcs8, now: o.now });
    if (fetched.ok) {
      const cache = safeCache(configDir, target.uuid, pin.adminPublicKey);
      const pending = pendingNotice(configDir, target.uuid, target.name, pin.adminPublicKey, cache);
      const notes = [...fetched.warnings, ...(pending === undefined ? [] : [pending])];
      const read = fetched.base?.body;
      o.detail?.(`read the policy of ${target.name} from it: ${fetched.version === 0 ? 'none yet (version 0)' : `version ${fetched.version}`}, at ${clockText(o.now(), o.now())}`);
      return {
        current: read,
        source: `read from ${target.name}`,
        notes,
        pair: pair as Unlocked,
        read: true,
        fromNothing: read === undefined ? `${target.name} has no policy yet (version 0): this change builds from nothing.` : undefined,
      };
    }
    // Only a target that cannot ANSWER may be signed on its last copy; a refusal of what it answered (another key, a restore, mode local, a store gone wrong) never is.
    if (fetched.reason !== 'unreachable' && fetched.reason !== 'peer-too-old') {
      throw new Error(`${fetched.cause}: ${fetched.fix}`);
    }
    why = { reason: fetched.reason, text: fetched.reason === 'peer-too-old' ? `${target.name} runs a build that cannot tell its policy (it does not know the policy-read message): update it with \`machine cli update\` on that machine` : `${target.name} did not answer the read of its policy (${fetched.fix})` };
  }

  // The explicit choice. The copy held here is displayed as what it is: the last version this machine verified, not what the target holds now.
  const damaged: string[] = [];
  const cache = safeCache(configDir, target.uuid, pin.adminPublicKey, damaged);
  const legacy = [...takeRecordNotices(), ...damaged];
  const copy = cache === undefined ? 'there is no verified copy held here: it would be built from nothing (version 0, empty)' : `the last verified copy held here is version ${cache.body.version}`;
  o.say(`[warn] ${why.text}. Nothing is signed yet.\n`);
  o.say(`You may sign on the last verified copy WITHOUT reading ${target.name}: ${copy}. The document goes out through the relay inbox, a carrier or --out. If ${target.name} changed meanwhile it REFUSES the document (stale-base, nothing is applied): run \`machine admin policy refresh ${target.name}\` once it is reachable, then sign again.\n`);
  let answer: string;
  try {
    answer = await o.ask(`Sign on the last verified copy without reading ${target.name}? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new Error(`no terminal to choose: run the command in a terminal window. ${unreachableFix(target.name)}`);
  }
  if (!yes(answer)) {
    throw new Error(`not confirmed: ${target.name} was not read and nothing was signed. ${unreachableFix(target.name)}`);
  }
  // The wake was already tried by the read: the delivery of this command does not wait for it a second time (the document then goes to the inbox or the file, as before).
  if (why.reason === 'unreachable') {
    useDeliveryWake(undefined);
  }
  await unlock();
  const pending = pendingNotice(configDir, target.uuid, target.name, pin.adminPublicKey, cache);
  return {
    current: cache?.body,
    source: `the last verified copy held here, NOT read from ${target.name} (${why.reason === 'peer-too-old' ? 'older build' : 'unreachable'})`,
    notes: [...legacy, ...(pending === undefined ? [] : [pending]), `[warn] signed on the last verified copy (${cache === undefined ? 'none: version 0' : `version ${cache.body.version}`}), ${target.name} was not read: it refuses a document built on an older version. \`machine admin policy refresh ${target.name}\` reads it, then sign again`],
    pair: pair as Unlocked,
    read: false,
    fromNothing: cache === undefined ? `This machine holds no verified copy of ${target.name}'s policy: building on version 0 (empty). If ${target.name} already has a policy it will refuse this change and tell its version.` : undefined,
  };
}

/** The verified copy held here; a damaged one is not a base (said in `damaged`, never silent: `policy refresh` moves it aside). */
function safeCache(configDir: string, uuid: string, adminPublicKey: string, damaged?: string[]): ReturnType<typeof readPolicyRecord> {
  try {
    return readPolicyRecord(configDir, uuid, adminPublicKey);
  } catch (e) {
    damaged?.push(`[warn] ${(e as Error).message}`);
    return undefined;
  }
}

const readSelf = (configDir: string): string => readMachine(configDir).uuid;
