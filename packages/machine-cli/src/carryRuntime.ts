import { CarryBackoff, CarryScheduler, type CarryStore, type RevocationEntry, type SignedDocument } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { openCarryStore, type CarryFileFs, type CarryFileTimer } from './carryFile.js';
import { readCarryContact, recordCarryContact, type CarryContact } from './carryContact.js';
import { runCarryRound, type CarrySyncDeps } from './carrySync.js';
import { effectiveCarrySettings } from './carrySettings.js';
import type { ApplyResult } from './documentApply.js';
import type { Directory } from './directory.js';
import type { HandledRecorder } from './handledIds.js';
import type { MachineIdentity } from './identity.js';
import type { PeerToReach } from './peerConnect.js';
import type { CarryDeps } from './peerService.js';
import type { RevocationSyncDeps } from './revocationSync.js';
import type { Json } from '@wadeck-app/machine-core';

// The daemon side of the carriers (carriers.md WP-6, WP-9, WP-10): the store (carry.json), the local switches (carry-settings.json), the scheduler (start, wake,
// network change, a document stored here, one-shot retries), the round client and the memory of who answered last time (the start barrier, Q3).
// ON by default on every trusted peer (Q1, decided by the user). Nothing here wakes a machine and nothing here runs on a periodic contact timer.

export const ENROLLMENT_WATCH_MS = 30_000;

export interface CarryRuntimeOptions {
  configDir: string;
  self: MachineIdentity;
  /** Epoch seconds, and epoch milliseconds. */
  now: () => number;
  nowMs: () => number;
  /** One line per call; warnings start with `[warn]`. */
  log: (line: string) => void;
  audit: (entry: Record<string, Json>) => void;
  /** The network as the daemon loaded it now (cached by the daemon for a few seconds). */
  network: () => { directory: Pick<Directory, 'machines' | 'find'>; revocations: RevocationEntry[] };
  adminPublicKey: () => string | undefined;
  revocation: RevocationSyncDeps;
  /** The shared applier of documents addressed to this machine (documentApply.ts). */
  applyDocument: (document: unknown) => ApplyResult;
  handled: HandledRecorder;
  /** Called after a document was installed by a round (what a held request waits for may have arrived). */
  onInstalled?: () => void;
  timer: CarryFileTimer;
  fs?: CarryFileFs;
  /** Opens the authenticated channel to a trusted peer. The default of the daemon is the path of `machine run`, never a wake. */
  connect: (peer: PeerToReach) => Promise<PeerSession>;
  /** A string that changes when the network interfaces change (see `interfaceSignature`). */
  interfaces: () => string;
}

export interface CarryRuntime {
  /** What the peer listener serves; undefined while the store is off (no admin key yet, or a newer carry.json). It may appear later (enrolment). */
  deps(): CarryDeps | undefined;
  /** Starts the scheduler (first round, local check). Call once the peer listener accepts connections. */
  start(): void;
  /** Resolves when runs may be served (Q3). */
  barrier(): Promise<void>;
  idle(): Promise<void>;
  flush(): void;
  stop(): void;
}

/** The external addresses of the interfaces, sorted: it changes when a link goes up or down or an address changes (loopback is ignored). */
export function interfaceSignature(shape: Record<string, Array<{ address: string; family: string | number; internal: boolean }> | undefined>): string {
  const lines: string[] = [];
  for (const [name, infos] of Object.entries(shape)) for (const i of infos ?? []) if (!i.internal) lines.push(`${name}=${i.address}`);
  return lines.sort().join(';');
}

export function createCarryRuntime(o: CarryRuntimeOptions): CarryRuntime {
  const warn = (line: string): void => o.log(line);
  let deps: CarryDeps | undefined;
  let flushStore: (() => void) | undefined;
  let scheduler: CarryScheduler | undefined;
  let started = false;
  let stopped = false;
  let watch: unknown;
  let notEnrolled = false;
  let settingsProblem: string | undefined;
  let release: () => void = () => undefined;
  const startedGate = new Promise<void>((resolve) => (release = resolve));

  const contact: CarryContact = readCarryContact(o.configDir, warn);
  const identityKeyOf = (uuid: string): string | undefined => o.network().directory.find(uuid)?.identityPublicKey;
  const isTrusted = (uuid: string): boolean => o.network().directory.find(uuid) !== undefined;

  const holdSwitch = (): { hold: true } | { hold: false; fix: string } => {
    const s = effectiveCarrySettings(o.configDir);
    if (s.problem !== undefined) {
      if (s.problem !== settingsProblem) {
        settingsProblem = s.problem;
        o.log(`[warn] carry: ${s.problem}`);
      }
      return { hold: false, fix: s.problem };
    }
    settingsProblem = undefined;
    return s.hold ? { hold: true } : { hold: false, fix: 'run `machine carry on` on that machine' };
  };

  const open = (): boolean => {
    const opened = openCarryStore({
      configDir: o.configDir,
      now: o.now,
      log: o.log,
      adminPublicKey: o.adminPublicKey,
      identityKeyOf,
      isKnownAddressee: (uuid) => o.network().directory.find(uuid) !== undefined,
      // Revoked and not trusted again by a newer registration: the directory leaves such a machine out.
      isRevokedAddressee: (uuid) => o.network().directory.find(uuid) === undefined && o.network().revocations.some((e) => e.uuid === uuid),
      ...(o.fs ? { fs: o.fs } : {}),
      timer: o.timer,
    });
    if (opened.status !== 'ready') {
      notEnrolled = opened.reason === 'not-enrolled';
      return false;
    }
    notEnrolled = false;
    flushStore = opened.flush;
    const store: CarryStore = opened.store;
    deps = { store, adminPublicKey: o.adminPublicKey, identityKeyOf, hold: holdSwitch, onChanged: opened.save, onStored: (to) => scheduler?.documentStored(to) };

    const backoff = new CarryBackoff(() => o.nowMs());
    const sync: CarrySyncDeps = {
      self: o.self,
      store,
      backoff,
      adminPublicKey: o.adminPublicKey,
      identityKeyOf,
      peerOf: (uuid) => {
        const p = o.network().directory.find(uuid);
        return p === undefined ? undefined : { peerId: p.peerId, name: p.name, identityPublicKey: p.identityPublicKey, pairSecret: p.pairSecret };
      },
      connect: o.connect,
      revocation: o.revocation,
      peerTrusted: isTrusted,
      settings: () => effectiveCarrySettings(o.configDir),
      applyOwn: (document: SignedDocument, source: string) => {
        const result = o.applyDocument(document);
        if (result.status === 'installed' || result.status === 'already-installed') {
          try {
            o.audit({ event: 'document-delivered', source, kind: result.kind, id: result.id, outcome: result.status, via: 'carry' });
          } catch (e) {
            // The audit trail is part of "installed": say it, the document stays installed.
            o.log(`[warn] carry: cannot write the audit log (${(e as Error).message}): fix the disk or permissions of its audit log`);
          }
          try {
            o.handled.add(result.id);
            o.handled.flush();
          } catch (e) {
            o.log(`[warn] carry: document ${result.id} is installed but its id could not be remembered (${(e as Error).message}): a copy in the relay inbox will be applied again, which changes nothing`);
          }
          if (result.status === 'installed') o.onInstalled?.();
        }
        return result;
      },
      now: o.now,
      onChanged: opened.save,
      audit: o.audit,
      log: o.log,
    };
    scheduler = new CarryScheduler({
      now: o.nowMs,
      timer: o.timer,
      peers: () => o.network().directory.machines().filter((m) => m.uuid !== o.self.uuid).map((m) => ({ uuid: m.uuid })),
      isDialable: isTrusted,
      dial: async (uuid) => {
        const r = await runCarryRound(sync, uuid);
        return { reached: r.reached, ...(r.deferred ? { deferred: r.deferred } : {}), acked: r.acked };
      },
      networkSignature: o.interfaces,
      knownPeerReachedBefore: () => Object.keys(contact.reached).some(isTrusted),
      onReached: (uuid, at) => recordCarryContact(o.configDir, contact, uuid, at, warn),
      lastReached: (uuid) => contact.reached[uuid],
      log: o.log,
    });
    o.log(`carry: this machine keeps documents for other machines (${store.count()} held now) and hands them over when a peer comes back: at start, after a sleep, on a network change, or when a document for a peer is stored here (\`machine carry\` shows the switches)`);
    return true;
  };

  const armWatch = (): void => {
    watch = o.timer.set(() => {
      watch = undefined;
      if (stopped) return;
      // Cheap and local: only the existence of the admin pin is looked at (the opener warns once, not at every look).
      if (o.adminPublicKey() !== undefined && open()) {
        o.log('carry: this machine is enrolled: this machine now keeps documents for other machines');
        if (started) scheduler?.start();
        return;
      }
      armWatch();
    }, ENROLLMENT_WATCH_MS);
  };

  open();
  if (deps === undefined && notEnrolled) armWatch();

  return {
    deps: () => deps,
    start: () => {
      if (started) return;
      started = true;
      scheduler?.start();
      release();
    },
    barrier: () => startedGate.then(() => scheduler?.barrier() ?? Promise.resolve()),
    idle: async () => scheduler?.idle(),
    flush: () => flushStore?.(),
    stop: () => {
      stopped = true;
      if (watch !== undefined) o.timer.clear(watch);
      scheduler?.stop();
      flushStore?.();
      release();
    },
  };
}
