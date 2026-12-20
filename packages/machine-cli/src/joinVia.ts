import { existsSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { formatFullKeyFingerprint, formatKeyFingerprint, INTRODUCTION_FIRST_PROOF_WAIT_MS, introductionPairSecret, keyId, newCandidacyRandom, parseIntroductionPin, type AddressEntry, type IntroductionKdf } from '@wadeck-app/machine-core';
import { openGuestChannel, ConnectError, type GuestChannel, type PeerSession } from '@wadeck-app/machine-transport';
import { adminPinFile, type Prompt } from './admin.js';
import type { AllowListMode } from './allowListStep.js';
import { updateConnection } from './connectionsStore.js';
import { readMachine } from './identity.js';
import { createDocumentApplier } from './documentApply.js';
import { enroll, sanitizeHostname, type EnrollOptions, type EnrollWords, type Enrolled } from './join.js';
import { exportMachineInfo } from './network.js';
import { PromptTimeoutError } from './prompt.js';
import { describeAddress } from './peerAddresses.js';
import type { CandidacyState } from './relayStore.js';

// `machine join --via <host:port>` (relay-free.md 3.1) and the LAN join: the new machine knocks at a machine of the network instead of a relay. Decision #396: it first connects in TLS and reads the key the
// host REALLY presented, shows its full fingerprint and sends NOTHING while the connection stays open; the human compares it with `machine admin invite`, and typing the PIN is the validation: only then
// the proof goes, on the SAME session. The PIN (4 digits) is read at a HIDDEN prompt (never a flag, never an environment variable); it authenticates the channel (the pair proof with the key-derived secret) and nothing else: the approval is admin-signed and sealed to this
// machine, the human compares the security code on THIS machine (T-05), and only then is the admin key pinned (`enroll`, the very code of the relay flow).

const VIA_WORDS = (address: string): EnrollWords => {
  const start = `run \`machine admin invite\` again on the machine of the network, then \`machine join --via ${address}\` here`;
  return {
    again: start,
    fresh: start,
    keep: `The approval was not kept (the introduction window closes at the first decision): ${start}`,
    noTerminal: () => `Run \`machine join --via ${address}\` in a terminal window: the security code is compared at a prompt, there is no option to skip it`,
  };
};

export interface JoinViaOptions {
  address: AddressEntry;
  /** Hidden prompt: the introduction PIN is typed here. */
  prompt: Prompt;
  /** The name the scan list showed for this address (absent with `--via`). */
  name?: string;
  /** The short fingerprint the scan list showed for this address (a UDP announce, NOT verified): a presented key that differs aborts before the prompt. Absent with `--via`. */
  announcedFingerprint?: string;
  /** How long the PIN prompt waits (default INTRODUCTION_FIRST_PROOF_WAIT_MS, the time the other machine keeps an idle connection). */
  pinWaitMs?: number;
  /** Tests only: a cheap PIN stretch (the real one costs about 1 s). */
  kdf?: IntroductionKdf;
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  /** Epoch-seconds clock of the approval age (default: the real one). */
  now?: () => Date;
  hostname?: () => string;
  /** The allow-list question, asked BEFORE the knock (the answer is declared in the candidacy, decision 135). */
  chooseAllowList?: () => Promise<AllowListMode>;
  /** How long to wait for the approver in total. */
  timeoutMs: number;
  /** Ctrl-C. */
  signal?: AbortSignal;
  step?: (key: 'candidacy' | 'compare') => void;
}

export interface JoinViaResult {
  enrolled: Enrolled;
  address: AddressEntry;
  /** Key id of the machine that answered (what the TLS channel proved). */
  introducerKeyId: string;
}

export async function runJoinVia(configDir: string, o: JoinViaOptions): Promise<JoinViaResult> {
  const where = describeAddress(o.address);
  if (existsSync(adminPinFile(configDir))) {
    throw new Error(`this machine already belongs to a network (an admin key is pinned in ${adminPinFile(configDir)}): \`machine join --via\` enrolls a NEW machine. To enroll another network, start from a machine without it (a new config directory), or revoke this machine from the network first (\`machine admin revoke\` there)`);
  }
  const me = readMachine(configDir);
  const info = exportMachineInfo(configDir);
  const mode = o.chooseAllowList !== undefined ? await o.chooseAllowList() : undefined;

  const restart = `run \`machine admin invite\` again on the machine of the network if its window is gone, then \`machine join\` here again`;
  o.step?.('candidacy');
  o.say(`Connecting to ${where}...\n`);
  let channel: GuestChannel;
  try {
    channel = await openGuestChannel({ identity: me.identity, host: o.address.host, port: o.address.port });
  } catch (e) {
    // Role 9 of relay-free.md (rendezvous): without a relay the other machine must be reachable from here. Said when the failure is a network one, never silent.
    if (e instanceof ConnectError && (e.kind === 'timeout' || e.kind === 'unreachable' || e.kind === 'refused' || e.kind === 'unresolved')) {
      throw new Error(`${e.message}. Without a relay this machine must reach ${where} directly: both machines on the same network, or a VPN/overlay between them, or a port forward to the peer port of the other machine (then use that address). Across two networks with no such path only a relay can introduce them (\`machine join <relay>\`). Check the address printed by \`machine admin invite\` and that its daemon runs`);
    }
    throw e;
  }
  let session: PeerSession;
  try {
    const presented = keyId(channel.peerPublicKey);
    if (o.announcedFingerprint !== undefined && o.announcedFingerprint !== formatKeyFingerprint(presented)) {
      throw new Error(`the machine at ${where} presented a key (fingerprint ${formatKeyFingerprint(presented)}) that is not the one announced for this address in the list (${o.announcedFingerprint}): any host of the LAN can announce any key, so something else answers at this address. Nothing was sent. Run \`machine join\` again, or give the address yourself (\`machine join --via <host:port>\`, printed by \`machine admin invite\`) and compare the fingerprint it shows`);
    }
    o.say(`Connected to ${o.name !== undefined ? `${o.name} ` : ''}${where}. Its key fingerprint: ${formatFullKeyFingerprint(presented)}. Compare it with the one shown by \`machine admin invite\`. Type the PIN only if they are identical (Ctrl-C otherwise).\n`);
    // Review M1: the other direction of the comparison. The approver reads this fingerprint next to the candidate it is asked about: a machine that is not this one shows another.
    o.say(`The key fingerprint of THIS machine: ${formatFullKeyFingerprint(keyId(info.identityPublicKey))}. \`machine admin invite\` shows it with the new machine and asks you to compare it before answering y: it must read exactly the same there.\n`);
    // Typing the PIN is the validation. Nothing was sent so far; the other machine keeps this connection open for 5 minutes at most (or the end of its window), and so does this prompt.
    const waitMs = o.pinWaitMs ?? INTRODUCTION_FIRST_PROOF_WAIT_MS;
    let limit: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_, reject) => {
      limit = setTimeout(() => reject(new Error(`no PIN was typed within ${+(waitMs / 60_000).toFixed(1)} minutes: the other machine does not keep an idle connection longer. Nothing was sent: ${restart}`)), waitMs);
    });
    expired.catch(() => undefined);
    const interrupted = new Promise<never>((_, reject) => {
      o.signal?.addEventListener('abort', () => reject(new Error(`interrupted: nothing was sent. ${restart}`)), { once: true });
    });
    interrupted.catch(() => undefined);
    let typed: string;
    try {
      typed = await Promise.race([o.prompt(`PIN shown by \`machine admin invite\` on the machine at ${where} (hidden, 4 digits): `), expired, interrupted]);
    } catch (e) {
      if (e instanceof PromptTimeoutError) throw new Error(`no PIN was typed within ${e.seconds} s: the other machine does not keep an idle connection much longer. Nothing was sent: ${restart}`);
      throw e;
    } finally {
      clearTimeout(limit);
    }
    const parsed = parseIntroductionPin(typed);
    if (!parsed.ok) throw new Error(parsed.message);
    session = await channel.prove(introductionPairSecret(parsed.pin, o.kdf));
  } catch (e) {
    channel.close();
    throw e;
  }
  let ended = false;
  try {
    const random = newCandidacyRandom();
    const frame = { type: 'candidacy', name: info.name, hostname: sanitizeHostname((o.hostname ?? osHostname)()), identityPublicKey: info.identityPublicKey, random, uuid: info.uuid.toLowerCase(), ...(mode !== undefined ? { policyMode: mode } : {}) };
    session.send(frame);
    o.say(`[ok] ${where} knows the PIN. Next, compare the security code shown there with the one shown here: they must read exactly the same\n`);
    const approval = await waitForApproval(session, o, where);
    ended = true;
    // The approver may hand over documents on this same session while the human compares the code (peers, notice recipients, aliases): kept in memory, applied only after the admin key is pinned.
    const documents = collectDocuments(session);
    const received = Math.floor((o.now?.() ?? new Date()).getTime() / 1000);
    const state: CandidacyState = { v: 1, id: 'introduction', random, name: info.name, identityPublicKey: info.identityPublicKey, createdAt: received, expiresAt: received + 15 * 60, uuid: info.uuid, ...(mode !== undefined ? { policyMode: mode } : {}), approval, approvalReceivedAt: received };
    const enrollOptions: EnrollOptions = { say: o.say, ask: o.ask, words: VIA_WORDS(where), ...(o.now ? { now: o.now } : {}), ...(o.step ? { step: (key: 'login' | 'candidacy' | 'compare') => o.step?.(key as 'candidacy' | 'compare') } : {}) };
    const enrolled = await enroll(configDir, state, info, enrollOptions);
    await applyCollected(configDir, me, documents, o, where);
    // The address the person typed is how this machine reaches the introducer from now on (connections.json, public): `machine run` works with no relay.
    const introducer = enrolled.peers.find((p) => p.uuid !== info.uuid);
    if (introducer !== undefined) {
      try {
        updateConnection(configDir, introducer.uuid, (current) => ({ ...(current ?? { type: 'direct' as const }), addresses: [{ host: o.address.host, port: o.address.port }] }));
      } catch (e) {
        o.say(`[warn] the address ${where} could not be remembered for "${introducer.name}" (${(e as Error).message}): pass --address ${where} to \`machine run\`\n`);
      }
    }
    return { enrolled, address: o.address, introducerKeyId: session.peerPublicKey.slice(0, 12) };
  } finally {
    if (!ended) session.close();
    else setTimeout(() => session.close(), 200).unref();
  }
}

const MAX_COLLECTED_DOCUMENTS = 256;
/** After the code was confirmed, how long to wait for the end of the documents the approver is still sending. */
const COLLECT_GRACE_MS = 10_000;

interface Collected {
  documents: unknown[];
  /** Resolves when the approver said it is done, or the session ended. */
  done: Promise<void>;
}

function collectDocuments(session: PeerSession): Collected {
  const documents: unknown[] = [];
  const done = (async () => {
    for (;;) {
      let message: unknown;
      try {
        message = await session.next();
      } catch {
        return;
      }
      const m = (typeof message === 'object' && message !== null ? message : {}) as { type?: unknown; document?: unknown };
      if (m.type === 'introduction-end') return;
      if (m.type !== 'introduction-document' || documents.length >= MAX_COLLECTED_DOCUMENTS) continue;
      documents.push(m.document);
      const id = (m.document as { body?: { id?: unknown } } | null)?.body?.id;
      try {
        if (typeof id === 'string') session.send({ type: 'introduction-document-ack', id });
      } catch {
        return;
      }
    }
  })();
  return { documents, done };
}

/** The documents the approver handed over, applied with the very code of the relay inbox and the direct delivery: verified against the admin key just pinned. A refusal is told with the fix, never silent. */
async function applyCollected(configDir: string, me: ReturnType<typeof readMachine>, collected: Collected, o: JoinViaOptions, where: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([collected.done, new Promise<void>((resolve) => (timer = setTimeout(resolve, COLLECT_GRACE_MS)))]);
  clearTimeout(timer);
  if (collected.documents.length === 0) {
    o.say(`[warn] ${where} handed over no document: this machine does not know the other machines yet. Ask its admin to run \`machine admin distribute ${me.name}\` when they are online\n`);
    return;
  }
  const apply = createDocumentApplier({ configDir, self: me, now: () => Math.floor((o.now?.() ?? new Date()).getTime() / 1000), log: (line) => o.say(`${line}\n`) });
  const kinds: string[] = [];
  const problems: string[] = [];
  for (const document of collected.documents) {
    const result = apply(document);
    if (result.status === 'installed' || result.status === 'already-installed') kinds.push(result.kind);
    else problems.push(`${'kind' in result ? result.kind : 'document'}: ${'message' in result ? result.message : result.status}`);
  }
  if (kinds.length > 0) o.say(`[ok] ${kinds.length} document(s) from ${where} installed (${[...new Set(kinds)].join(', ')})\n`);
  if (problems.length > 0) o.say(`[warn] ${problems.length} document(s) from ${where} were not installed (${problems.join('; ')}). Ask its admin to run \`machine admin distribute ${me.name}\`\n`);
}

async function waitForApproval(session: PeerSession, o: JoinViaOptions, where: string): Promise<unknown> {
  const restart = `ask for a new PIN (\`machine admin invite\` on the machine of the network) and run \`machine join --via ${where}\` again`;
  let limit: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    limit = setTimeout(() => reject(new Error(`no decision after ${Math.round(o.timeoutMs / 1000)} s: nothing was enrolled. The window of the other machine lasts at most 15 minutes: ${restart}`)), o.timeoutMs);
  });
  expired.catch(() => undefined);
  const interrupted = new Promise<never>((_, reject) => {
    o.signal?.addEventListener('abort', () => reject(new Error(`interrupted: nothing was enrolled. ${restart}`)), { once: true });
  });
  interrupted.catch(() => undefined);
  let announced = false;
  try {
    for (;;) {
      let message: unknown;
      try {
        message = await Promise.race([session.next(), expired, interrupted]);
      } catch (e) {
        if ((e as Error).message === 'connection closed') {
          throw new Error(`the connection to ${where} ended before the answer: its introduction window was closed, ran out (15 minutes at most), or 3 wrong PINs were typed, the machine stopped, or the network dropped. Nothing was enrolled: ${restart}`);
        }
        throw e;
      }
      const m = (typeof message === 'object' && message !== null ? message : {}) as { type?: unknown; status?: unknown; approval?: unknown; message?: unknown; reason?: unknown };
      if (m.type === 'refused' && m.reason === 'unknown-message') {
        throw new Error(`${where} does not understand a candidacy: it runs a version of machine without relay-free enrollment. Run \`machine cli update\` on it, then ${restart}`);
      }
      if (m.type !== 'candidacy-result') throw new Error(`${where} answered something that is not a candidacy answer: it runs an incompatible version of machine. Update both machines (\`machine cli update\`), then ${restart}`);
      if (m.status === 'pending') {
        if (!announced) {
          announced = true;
          o.say(`\nWaiting for the approver (up to ${Math.max(1, Math.round(o.timeoutMs / 60_000))} min, Ctrl-C to stop).\nOn the machine at ${where} run: machine admin approve\nWhen it approves, a security code appears there and here: compare them, they must read exactly the same.\n\n`);
        }
        continue;
      }
      if (m.status === 'approved') {
        if (m.approval === undefined || m.approval === null) throw new Error(`${where} said approved but sent no approval: nothing was enrolled. ${restart}`);
        return m.approval;
      }
      if (m.status === 'rejected') throw new Error(`the approver rejected this machine: nothing was enrolled. If it was a mistake, ${restart}`);
      if (m.status === 'refused') throw new Error(`${where} refused the candidacy: ${typeof m.message === 'string' ? m.message.replace(/[^\x20-\x7e]/g, '?') : 'no reason given'}`);
      throw new Error(`${where} sent an answer this machine does not know (${String(m.status).slice(0, 20).replace(/[^\x20-\x7e]/g, '?')}): update both machines, then ${restart}`);
    }
  } finally {
    clearTimeout(limit);
  }
}
