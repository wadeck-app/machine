import { CarryBackoff, CarryScheduler, type CarryStore, type RevocationEntry, type SignedDocument } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { markOriginApplied, originFile, readOrigin, type OriginEntry } from './carryOrigin.js';
import { clearNoticesAfterPolicyAck } from './deliveryRetry.js';
import { recordNoticeSent } from './noticeRecipientsSent.js';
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
  /**
   * A document signed on this machine got the verified signed ack of its addressee (carriers.md D-C38): what its sidecar says is done now (notices cleared, the list marked stored).
   * Returns warnings (printed with `[warn]`). Default: the real thing (`clearNoticesAfterPolicyAck`, `recordNoticeSent`).
   */
  onOriginApplied?: (entry: OriginEntry) => string[];
}

export interface CarryRuntime {
  /** What the peer listener serves; undefined while the store is off (no admin key yet, or a newer carry.json). It may appear later (enrolment). */
  deps(): CarryDeps | undefined;
  /** Starts the scheduler (first round, local check). Call once the peer listener accepts connections. */
  start(): void;
  /** Resolves when runs may be served (Q3). */
  barrier(): Promise<void>;
  idle(): Promise<void>;
  /**
   * Moves the copies the signing process kept in carry-origin.json into the store (this machine is a carrier of its own documents) and closes the entries the addressee
   * acknowledged. Also done at open and after every dial. Never throws.
   */
  adoptOrigin(): void;
  flush(): void;
  stop(): void;
}

/** The external addresses of the interfaces, sorted: it changes when a link goes up or down or an address changes (loopback is ignored). */
export function interfaceSignature(shape: Record<string, Array<{ address: string; family: string | number; internal: boolean }> | undefined>): string {
  const lines: string[] = [];
  for (const [name, infos] of Object.entries(shape)) for (const i of infos ?? []) if (!i.internal) {
    lines.push(`${name}=${i.address}`);
  }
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

  const told = new Set<string>();
  const warnOnce = (key: string, line: string): void => {
    if (told.has(key)) {
      return;
    }
    told.add(key);
    o.log(line);
  };
  let adoptedCount = 0;

  const originApplied =
    o.onOriginApplied ??
    ((entry: OriginEntry): string[] => {
      const { sidecar, meta } = entry;
      if (sidecar === undefined) {
        return [];
      }
      if (sidecar.kind === 'policy') {
        const key = o.adminPublicKey();
        return key === undefined ? [] : clearNoticesAfterPolicyAck(o.configDir, { uuid: meta.to, name: meta.toName }, sidecar.policy, key, o.now());
      }
      try {
        recordNoticeSent(o.configDir, meta.to, { serial: sidecar.noticeList.body.serial, at: o.now(), stored: true });
        return [];
      } catch (e) {
        return [`the list of notice recipients for ${meta.toName} was acknowledged but the record of it could not be written (${(e as Error).message})`];
      }
    });

  const adopt = (trigger: boolean): void => {
    if (deps === undefined || stopped) {
      return;
    }
    try {
      let entries: OriginEntry[];
      try {
        entries = readOrigin(o.configDir, o.now());
      } catch (e) {
        warnOnce(`origin:${(e as Error).message}`, `[warn] carry: ${(e as Error).message}`);
        return;
      }
      const live = entries.filter((e) => e.applied === undefined && e.document !== undefined);
      if (live.length === 0) {
        return;
      }
      if (!holdSwitch().hold) {
        warnOnce('origin-hold', `[warn] carry: ${originFile(o.configDir)} holds ${live.length} document(s) signed on this machine for offline machines, but this machine keeps no documents (the switch is off): run \`machine carry on\` so that they are handed over`);
        return;
      }
      const adminPublicKey = o.adminPublicKey();
      if (adminPublicKey === undefined) {
        return;
      }
      const closed: string[] = [];
      let fresh = 0;
      for (const e of live) {
        const r = deps.store.put(e.document, { adminPublicKey, now: o.now() });
        if (r.status === 'stored') {
          fresh += 1;
          deps.onChanged?.();
          if (trigger) {
            scheduler?.documentStored(e.meta.to);
          }
        } else if (r.status === 'refused') {
          // An ack of the addressee (verified when the store took it): the document is applied there. Anything else is said once, and the copy stays.
          if (r.reason === 'acked') {
            closed.push(e.meta.id);
          } else if (r.reason !== 'expired') {
            warnOnce(`origin:${e.meta.id}:${r.reason}`, `[warn] carry: the copy of the ${e.meta.kind} document for ${e.meta.toName} signed here was not kept (${r.reason}): ${r.message}`);
          }
        }
      }
      if (fresh > 0) {
        adoptedCount += fresh;
        o.log(`carry: ${fresh} document${fresh === 1 ? '' : 's'} signed on this machine ${fresh === 1 ? 'is' : 'are'} now held for ${fresh === 1 ? 'its addressee' : 'their addressees'} (${adoptedCount} since start)`);
      }
      if (closed.length > 0) {
        for (const entry of markOriginApplied(o.configDir, closed, o.now())) for (const w of originApplied(entry)) o.log(`[warn] carry: ${w}`);
      }
    } catch (e) {
      warnOnce(`origin-error:${(e as Error).message}`, `[warn] carry: the documents signed on this machine could not be adopted (${(e as Error).message}): they stay in ${originFile(o.configDir)}`);
    }
  };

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
          if (result.status === 'installed') {
            o.onInstalled?.();
          }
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
        adopt(false);
        const r = await runCarryRound(sync, uuid);
        // The ack that closed a copy during the round (or one that arrived while it ran) closes the entry of this machine too.
        adopt(false);
        return { reached: r.reached, ...(r.deferred ? { deferred: r.deferred } : {}), acked: r.acked };
      },
      networkSignature: o.interfaces,
      knownPeerReachedBefore: () => Object.keys(contact.reached).some(isTrusted),
      onReached: (uuid, at) => recordCarryContact(o.configDir, contact, uuid, at, warn),
      lastReached: (uuid) => contact.reached[uuid],
      log: o.log,
    });
    o.log(`carry: this machine keeps documents for other machines (${store.count()} held now) and hands them over when a peer comes back: at start, after a sleep, on a network change, or when a document for a peer is stored here (\`machine carry\` shows the switches)`);
    adopt(false);
    return true;
  };

  const armWatch = (): void => {
    watch = o.timer.set(() => {
      watch = undefined;
      if (stopped) {
        return;
      }
      // Cheap and local: only the existence of the admin pin is looked at (the opener warns once, not at every look).
      if (o.adminPublicKey() !== undefined && open()) {
        o.log('carry: this machine is enrolled: this machine now keeps documents for other machines');
        if (started) {
          scheduler?.start();
        }
        return;
      }
      armWatch();
    }, ENROLLMENT_WATCH_MS);
  };

  open();
  if (deps === undefined && notEnrolled) {
    armWatch();
  }

  return {
    deps: () => deps,
    adoptOrigin: () => adopt(started),
    start: () => {
      if (started) {
        return;
      }
      started = true;
      scheduler?.start();
      release();
    },
    barrier: () => startedGate.then(() => scheduler?.barrier() ?? Promise.resolve()),
    idle: async () => scheduler?.idle(),
    flush: () => flushStore?.(),
    stop: () => {
      stopped = true;
      if (watch !== undefined) {
        o.timer.clear(watch);
      }
      scheduler?.stop();
      flushStore?.();
      release();
    },
  };
}
