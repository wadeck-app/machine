import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createDaemon, type DaemonHandle } from '@wadeck-app/singleton-daemon-kit';
import { adminPinFile, readAdminPin } from './admin.js';
import type { CarryFileFs, CarryFileTimer } from './carryFile.js';
import { createCarryRuntime, interfaceSignature, type CarryRuntime } from './carryRuntime.js';
import type { PeerToReach } from './peerConnect.js';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { resolveAdvertised, type AdvertiseSpec, type InterfaceProvider } from './addressDiscovery.js';
import { createAddressPublisher } from './addressPublisher.js';
import { makeCommands } from './commands.js';
import { NotInitializedError } from './errors.js';
import { readMachine } from './identity.js';
import { installRevocation, loadNetwork, recordRevocationSeen, revocationState, type Network } from './network.js';
import { HandledIds } from './handledIds.js';
import { startInboxLoop, type InboxLoop, type InboxTimer } from './inboxLoop.js';
import { ALLOW_SYNC_TOPIC, AUDIT_RETENTION_DAYS, HoldTable, keyId, getErrorMessage } from '@wadeck-app/machine-core';
import { networkInterfaces } from 'node:os';
import { createCategoryReader } from './discoveryCategories.js';
import { createDiscoveryService, realDiscoverySocket, type DiscoveryService, type DiscoverySocketFactory } from './discoveryService.js';
import { readDiscoveryMode, writeDiscovered } from './discoveryStore.js';
import type { CategoryRead, Json, NetworkInterfacesShape } from '@wadeck-app/machine-core';
import { createHoldLimitsReader } from './holdLimitsStore.js';
import { startPeerListener, type PeerServiceDeps, type ServicedPeerListener } from './peerService.js';
import { createRelayClient, type RelayClient } from './relayClient.js';
import { readRelayConfig } from './relayStore.js';
import { removeDaemonPortFile, writeDaemonPortFile } from './daemonPortFile.js';
import { startUpdates, type DaemonUpdates } from './daemonUpdates.js';
import { createRestartGate } from './restartGate.js';
import { registerOnStart, type RegisterOnStartOptions } from './appCoreRegistration.js';
import { isReleaseVersion } from '@wadeck-app/shared-cli/ReleaseVersion';
import { fileURLToPath } from 'node:url';
import { FileAuditLog, FileUsageStore } from './stores.js';
import { sweepWakeAudit, wakeAuditFile } from './wakeAudit.js';
import { LastUseStore } from './lastUseStore.js';
import { policyFingerprint } from './policyMode.js';
import { createNetworkCache } from './networkCache.js';
import { reconcileAtStart } from './policyStore.js';
import { makeRequestsListDeps } from './requestsView.js';
import { makePolicyReadDeps } from './policyReadView.js';
import { makeOpStatusDeps } from './opStatusView.js';
import { createRequestNotifier, type RequestNotifier } from './requestNotifier.js';
import { createDocumentApplier } from './documentApply.js';
import { recordNoticeEndOutcome } from './noticeEnds.js';
import { makeReachabilityProbe } from './reachabilityWiring.js';
import type { ReachabilityProbe } from './reachabilityProbe.js';
import { makeCarryConnect, makeNoticeConnect, makeNoticeRecipients, makeNoticeStoreDeps } from './noticeWiring.js';
import { makeAllowSetStore } from './allowSetsStore.js';
import { makeAppMessageDeps } from './appMessageDeps.js';
import { APP_INBOX_TOPICS, AppMessageHandlers, taskInboxHandler } from './appMessageHandlers.js';
import { appMessageOutboxFile } from './appMessageOutbox.js';
import { createWakeForDelivery } from './wakeForDelivery.js';
import { sendAppMessage, type AppMessageSenderDeps } from './appMessageSend.js';
import { acceptAllowView } from './allowCache.js';
import { syncAllowViews } from './allowSync.js';
import { createOutboxFlusher, type OutboxFlusher, type WakeForDelivery } from './outboxFlusher.js';
import { reloadingOutbox, type DroppableOutbox } from './outboxShared.js';
import { pruneWake, readWake } from './outboxWake.js';
import { createQueueEventSink } from './queueEventSink.js';
import { createIntroductionService, type IntroductionService } from './introductionService.js';
import { type BlobFeeder, createBlobFeeder } from './blobs/blobFeeder.js';
import { createBlobFetcher } from './blobs/blobFetch.js';
import { type BlobStatusAnswer, type BlobSubmit, createBlobSubmit } from './blobs/blobSubmit.js';
import { createBlobSweeper } from './blobs/blobSweeper.js';
import { BlobStore } from './blobs/blobStore.js';
import { actorCommands, type ActorDaemonDeps, createActorHost, mayDeliver, watchActors, watchSettingsFile } from './log/actorDaemon.js';
import { logSettingsFile } from './log/logSettings.js';
import type { ActorHost } from './log/actorHost.js';
import { registerCmdApplier } from './log/cmdApplier.js';
import { readLogSettings } from './log/logSettings.js';
import type { AttachmentSupport } from './log/attachmentSupport.js';
import type { LogNode } from './log/logService.js';
import { createDaemonLog, logCommands } from './log/logWiring.js';
import type { AwaitTracker } from './log/awaitTracker.js';
import type { LogSettings } from './log/logSettings.js';
import { distributeCommands, startAwaitTimer } from './log/distributeCommands.js';
import { precheckOnDisk } from './distributePrecheck.js';

/** Default loopback port of the local API (orch 47900, queue 47910-47911); the kit walks up when it is taken. */
export const DEFAULT_DAEMON_PORT = 47920;
/** Default port of the peer listener, the only non-loopback listener of the daemon (hard rule 1). */
export const DEFAULT_PEER_PORT = 47921;
export const DEFAULT_PEER_HOST = '0.0.0.0';

/** How long the loaded network (registrations, revocations, policy) is reused: bounds how late a revocation takes effect. */
const NETWORK_CACHE_SECONDS = 5;

export interface DaemonStart {
  /** Loopback port of the local API. */
  port?: number;
  version: string;
  peerPort?: number;
  peerHost?: string;
  /** Receives everything the daemon wants an admin to see (rejected connections, bookkeeping failures). */
  log?: (line: string) => void;
  /**
   * `--advertise`: where peers can reach this machine, REPLACING the interface discovery (NAT, a hostname, a VPN). Without a port the
   * port of the peer listener is used. Only meaningful with a relay: without relay.json the daemon says it has no effect.
   */
  advertise?: AdvertiseSpec[];
  /** Tests only: the network interfaces (default: os.networkInterfaces). */
  interfaces?: InterfaceProvider;
  /** Tests only: the timer and the client of the inbox loop, which runs only when this machine joined a relay (relay.json). */
  inbox?: { timer?: InboxTimer; client?: RelayClient; heartbeatMs?: number };
  /** Tests only: let the notice sender reach a recipient on loopback (a record of the relay may not point there). */
  notices?: { allowLocal?: boolean };
  /** Tests only: false makes this daemon behave as a build WITHOUT allow sets (`allow-set-*` frames are unknown messages), to test the "update the target" path. Default: true. */
  allowSets?: boolean;
  /** LAN discovery. ABSENT: no discovery service at all (the in-process daemons of the tests). The `machine daemon` command passes `{}`: real UDP and the real interfaces. The fields are tests only: socket, interfaces, platform, network category, and `pollMs` 0 for no timers (the test calls `discoveryRefresh`). */
  discovery?: { socket?: DiscoverySocketFactory; interfaces?: () => NetworkInterfacesShape; platform?: NodeJS.Platform; categories?: () => Promise<CategoryRead>; pollMs?: number };
  /**
   * Carriers (carriers.md): this machine keeps sealed documents for OTHER machines in carry.json, answers the carry frames of its peers and dials them to hand
   * documents over and collect its own: at start, after a sleep, on a network change, when a document for a peer is stored here. ABSENT: no carrying at all (the
   * in-process daemons of the tests). The `machine daemon` command passes `{}` (ON by default, decided by the user, Q1; the local switches are `machine carry`).
   * NOT DONE: the origin fan-out at signing (WP-11) and the admin report (WP-12). The fields are tests only: file system, timer, connection, interface signature.
   */
  carry?: { fs?: CarryFileFs; timer?: CarryFileTimer; connect?: (peer: PeerToReach) => Promise<PeerSession>; interfaces?: () => string };
  /** Tests only: the clock of the audit retention (the sweep of archives older than 90 days of audit.log and wake-audit.log). Default: the system clock. */
  auditNow?: () => Date;
  /** Tests only: the update manager, the bundle path and the periodic timer of the update check. */
  updates?: DaemonUpdates;
  /** Tests only: the executor of allowed commands and its limits (default: machine-exec with the limits of peerService.ts). */
  exec?: Pick<PeerServiceDeps, 'run' | 'timeoutMs' | 'maxOutputBytes'>;
  /** Tests only: replaces the registration of the module with app-core (the default one writes into the real app-core folder). */
  register?: (options: RegisterOnStartOptions) => Promise<unknown>;
  /** The automatic flush of the app-message outbox (outboxFlusher.ts). Always on; the fields are tests only, except `wakeForDelivery` (asked to wake a machine that does not answer before the flush dials it; NONE by default: nothing is woken). */
  outbox?: { timer?: CarryFileTimer; connect?: (peer: PeerToReach) => Promise<PeerSession>; interfaces?: () => string; wakeForDelivery?: WakeForDelivery };
}

export interface RunningDaemon {
  port: number;
  peerPort: number;
  stop: () => Promise<void>;
  stopped: Promise<void>;
  /** The loop that reads the documents the admin sends through the relay; absent when this machine has no relay.json. */
  inbox: InboxLoop | undefined;
}

/**
 * Start the daemon in the current process (orch supervises it as a foreground job). Fails loudly when the machine has
 * no identity: a daemon that starts anyway would restart-loop under orch with nothing to say.
 *
 * Order matters: the kit daemon starts FIRST because it evicts a previous daemon of the same config directory; only
 * then are the audit log opened and the peer port bound, so a restart or an update finds both free.
 */
export async function startMachineDaemon(configDir: string, options: DaemonStart): Promise<RunningDaemon> {
  let self;
  try {
    self = readMachine(configDir);
  } catch (e) {
    if (e instanceof NotInitializedError) {
      throw new Error(`cannot start the daemon: ${getErrorMessage(e)}`);
    }
    throw e;
  }
  const log = options.log ?? ((line: string) => process.stderr.write(`[machine] ${line}\n`));
  const now = () => Math.floor(Date.now() / 1000);

  // The requests held for approval (`run --wait`): in memory, shared by the peer service and the `deny` command of the local API.
  // How many it keeps is the owner's setting (hold-limits.json): read now (a bad file is a [warn] at start) and again at each admission, no restart needed.
  // What this daemon tells the queue about its own changes (MACH-289): pushed in the background after the change is saved; a queue failure is a log line, never an error of the command.
  const queueEvents = createQueueEventSink({ log: (line) => log(`[warn] ${line}`) });
  void queueEvents.declareEvents();
  const holdLimits = createHoldLimitsReader(configDir, log);
  holdLimits();
  const holds = new HoldTable(holdLimits);
  let listener: ServicedPeerListener | undefined;
  let inbox: InboxLoop | undefined;
  let updateCheck: { stop: () => void } | undefined;
  // The carriers (carry.json, the scheduler, the round client): stopped and flushed at stop.
  let carryRuntime: CarryRuntime | undefined;
  // The automatic flush of the app-message outbox: stopped at stop.
  let outboxFlusher: OutboxFlusher | undefined;
  // The ordered log (log/logService.ts): created with the app-message handlers, started last.
  let logNode: LogNode | undefined;
  // The queues and children of the actors (log/actorDaemon.ts): messages of the log with an actor.
  let actorHost: ActorHost | undefined;
  let stopActorsWatch: (() => void) | undefined;
  // Attachments (attachments.md): the fetch of the files queued messages wait for, and the files of a submit.
  let blobFeeder: BlobFeeder | undefined;
  let blobSubmit: BlobSubmit | undefined;
  let attachmentSupport: AttachmentSupport | undefined;
  let stopLogSettingsWatch: (() => void) | undefined;
  // A change of the policy or of actors.json may allow or define what a blocked queue waits for. Deferred: it is told from inside a read of the policy.
  const wakeActors = (): void =>
    void setImmediate(() => {
      // first: a queue tried while the round runs waits for it instead of repeating an old reason
      blobFeeder?.kick();
      try {
        actorHost?.wake();
      } catch (e) {
        // the daemon stopping is the one expected cause; every other one is named here
        log(`[warn] actor: the queues were not tried again after a change (${(e as Error).message}). Fix the cause named there, then run \`machine distribute status\``);
      }
    });
  // The awaited call (awaited-call.md): the origin-side tracker, the settings the log reads, and the stop of the timer that runs its ceiling and probes.
  let awaitTracker: AwaitTracker | undefined;
  let logSettings: (() => LogSettings) | undefined;
  let stopAwaitTimer: (() => void) | undefined;
  // D-LOG-14: tells every peer what this machine allows it (after a policy or a registration is installed, and at start). Set once the app-message sender exists.
  let syncAllow: (() => void) | undefined;
  let notifier: RequestNotifier | undefined;
  // The introduction window (relay-free.md): created once the audit log is open, asked through a getter by the local API.
  let introduction: IntroductionService | undefined;
  // LAN discovery (lan-discovery.md): nothing active means no socket; created once the peer listener is up.
  let discovery: DiscoveryService | undefined;
  // The audit log is opened after the kit daemon (it evicts the previous one first): the report of a failed admin action waits for it, and says so when it is asked too early.
  let auditLog: FileAuditLog | undefined;
  // The usage stats (last-use.json): the last accepted use of each allowed command, kept after the audit journal is pruned. Display data: a failure is a [warn].
  let lastUse: LastUseStore | undefined;
  // Can this machine reach each peer directly (decision 86): probes only while the page or the CLI asked recently.
  let reachability: ReachabilityProbe | undefined;
  const started = (): ReachabilityProbe => {
    if (reachability === undefined) {
      throw new Error('the daemon is still starting: ask again in a moment');
    }
    return reachability;
  };
  // Ends the daemon after the answer of the command that asked: orch starts it again with the new version.
  const restartGate = createRestartGate({ activity: () => ({ holds: holds.list().length, running: listener?.running() ?? 0 }), quit: () => void setImmediate(() => void handle.stop('command')), now: () => Date.now(), log });
  let markStopped: () => void = () => undefined;
  const onProcessExit = () => removeDaemonPortFile(configDir, process.pid);
  const stopped = new Promise<void>((resolve) => (markStopped = resolve));
  const handle: DaemonHandle = await createDaemon({
    hooks: {
      onShutdown: (reason) => {
        // Before the listener closes: the audit line says why the held requests are about to end (an update restart, a stop command, a signal).
        listener?.stopping(reason);
        introduction?.stop();
        discovery?.stop();
        updateCheck?.stop();
        restartGate.stop();
        notifier?.close();
        reachability?.stop();
        inbox?.stop();
        carryRuntime?.stop();
        outboxFlusher?.stop();
        stopAwaitTimer?.();
        // the held distributeWatch requests answer now: the listener would otherwise wait for them
        awaitTracker?.close();
        logNode?.stop();
        // the children are killed now; a message in delivery is sent again at the next start, flagged
        stopActorsWatch?.();
        stopLogSettingsWatch?.();
        blobFeeder?.stop();
        void actorHost?.stop();
        // Started, not awaited (a synchronous hook): the pushes in flight get their chance, the others are lost with the process.
        void queueEvents.flush();
        listener?.close();
        lastUse?.close();
        removeDaemonPortFile(configDir, process.pid);
        process.removeListener('exit', onProcessExit);
        markStopped();
      },
    },
    configDir,
    commands: {
    ...makeCommands(configDir, options.version, undefined, holds, {
      // The probe needs the machine identity and the network: it is created when the daemon is up, the first question finds it.
      ask: () => started().ask(),
      refreshPeer: (uuid) => started().refreshPeer(uuid),
      settled: () => started().settled(),
      stop: () => reachability?.stop(),
    }, {
      // The admin machine was renamed from the page: this daemon speaks with the new name from now on (messages, notices).
      // After an AUTOMATIC update the restart waits for the held requests and the running commands (restartGate.ts).
      restart: { activity: () => ({ holds: holds.list().length, running: listener?.running() ?? 0 }), request: (version) => restartGate.request(version) },
      introduction: () => {
        if (introduction === undefined) {
          throw new Error('the daemon is still starting: ask again in a moment');
        }
        return introduction;
      },
      ...(options.discovery === undefined
        ? {}
        : {
            discovery: () => {
              if (discovery === undefined) {
                throw new Error('the daemon is still starting: ask again in a moment');
              }
              return discovery;
            },
          }),
      onSelfRenamed: (name) => {
        self.name = name;
      },
      // A failed admin action reported by the page or the CLI (decision 125): ONE line in this audit log, written by the one writer that holds its chain head.
      audit: (entry) => {
        if (auditLog === undefined) {
          throw new Error('the daemon is still starting: its audit log is not open yet, ask again in a moment');
        }
        auditLog.write(entry);
      },
      // The log of this daemon: one line per policy signed from the page, or refused (MACH-143).
      log,
    }),
    // ordered log: the two local commands of the CLI (`submitViaDaemon`, `resultViaDaemon`, log/logClient.ts)
    ...logCommands(() => logNode, (record) => {
      if (auditLog === undefined) {
        throw new Error('the daemon is still starting: its audit log is not open yet, ask again in a moment');
      }
      auditLog.write(record);
    }, self.uuid),
    // `machine distribute status`, `retry`, `skip`: the queues of the actors.
    ...actorCommands(() => actorHost),
    // The awaited call (distribute-protocol.md): `distributeSubmit`, the held request `distributeWatch` and `distributeRelease`.
    ...distributeCommands({
      service: () => logNode,
      awaits: () => awaitTracker,
      settings: () => {
        if (logSettings === undefined) {
          throw new Error('the daemon is still starting: ask again in a moment');
        }
        return logSettings();
      },
      precheck: (text, actor) => precheckOnDisk(configDir, text, actor),
      files: () => blobSubmit,
      support: () => attachmentSupport,
    }),
    // the attachment store: asked by `machine status` and, before any submit with files, by the CLI and the SDK
    blobStatus: async (payload?: unknown): Promise<BlobStatusAnswer> =>
      blobSubmit === undefined ? { ok: false, code: 'starting', message: 'the daemon is still starting', fix: 'ask again in a moment' } : blobSubmit.status(payload),
    },
    port: options.port ?? DEFAULT_DAEMON_PORT,
    // A machine daemon runs until it is told to stop: peers must be able to reach it at any time.
    idleTimeout: null,
    appVersion: options.version,
  });

  try {
    // The audit log refuses to open when it was tampered with: the daemon does not start on a broken log.
    // It rotates and migrates itself (audit-rotation.md): each such event is a line of the daemon log, and what is wrong in the OLD archives is a [warn] here, never silent.
    // It also deletes the archives older than 90 days (retention, D-7-2): after a rotation, every 24 h from its write path (no timer) and once at start below.
    const audit = new FileAuditLog(join(configDir, 'audit.log'), {
      // MACH-307: `machine send`, run by the daemon, and the CLI append to this file too: each write is chained from the real head, under their lock.
      lockWrites: true,
      onNotice: (line) => log(line),
      ...(options.auditNow === undefined ? {} : { now: options.auditNow }),
      retention: {
        warn: (text) => log(`[warn] ${text}`),
        // An archive is deleted only when the usage stats are durable: a failed write of last-use.json skips the sweep (it would lose the last use of a command).
        beforeSweep: (headSeq) => {
          if (lastUse === undefined) {
            return undefined;
          }
          if (!lastUse.flush()) {
            throw new Error(`${join(configDir, 'last-use.json')} could not be written (see the earlier warning), so no archive is deleted until it can: the last use of the allowed commands would be lost`);
          }
          return headSeq;
        },
        // wake-audit.log has the same retention (Q-A3), under its own lock; its failure never touches the audit log or a command.
        afterSweep: (nowMs, atStart) => {
          try {
            const r = sweepWakeAudit(configDir, { nowMs, allowUnusual: atStart, onNotice: (line) => log(`wake ${line}`) });
            if (r === undefined) {
              return;
            }
            for (const w of [...r.warnings, ...(r.refused === undefined ? [] : [r.refused]), ...(r.unusual === null || r.refused !== undefined ? [] : [r.unusual])]) log(`[warn] wake-audit.log: ${w}`);
          } catch (e) {
            log(`[warn] the retention of ${wakeAuditFile(configDir)} failed (${(e as Error).message}): its archives older than ${AUDIT_RETENTION_DAYS} days are kept and no command is affected; it is retried at the next rotation, start or 24 h.`);
          }
        },
      },
    });
    for (const warning of audit.warnings) log(warning.startsWith('[warn]') ? warning : `[warn] ${warning}`);
    auditLog = audit;
    try {
      lastUse = LastUseStore.open(join(configDir, 'last-use.json'), join(configDir, 'audit.log'), { warn: (text) => log(`[warn] ${text}`) });
    } catch (e) {
      log(`[warn] the usage stats of the Allowed page could not be opened (${(e as Error).message}): the last use of the allowed commands is not shown. Fix the cause named above, then restart the daemon (\`machine stop\`, \`machine daemon\`); no command is affected`);
    }
    // Q-S2: the archives past the retention are deleted at EVERY start, whatever the stop duration (an unusual amount is applied and warned). After the usage stats caught up, so no entry that is not folded in yet is deleted. Never throws.
    audit.sweepAtStart();
    // The peer service writes the audit line of an accepted request through this sink: the same line feeds the usage stats, after it is durable.
    const peerAudit = {
      write: (entry: Record<string, Json>): void => {
        audit.write(entry);
        if (entry['event'] === 'accepted') {
          lastUse?.recordAccepted(entry, audit.lastSeq());
        }
      },
    };
    const usage = new FileUsageStore(join(configDir, 'usage.json'));

    // A change of the policy files (`machine policy allow`, `delegate`, `admin allow` on this machine) applies at once, not after the cache delay. It is also sent to the
    // peers (D-LOG-14): the CLI of the admin machine installs the policy of ITS OWN machine without telling the daemon, so no `onInstalled` runs for it.
    let previousNetwork: Network | undefined;
    const networkCache = createNetworkCache<Network>({
      load: () => {
        const loaded = loadNetwork(configDir, now());
        for (const problem of loaded.problems) if (!previousNetwork || !previousNetwork.problems.includes(problem)) {
          log(`network: ${problem}`);
        }
        previousNetwork = loaded;
        return loaded;
      },
      fingerprint: () => policyFingerprint(configDir),
      now,
      maxAgeSeconds: NETWORK_CACHE_SECONDS,
      onPolicyFilesChanged: () => {
        syncAllow?.();
        wakeActors();
      },
    });
    const network = (): Network => networkCache.get();
    // A store target takes in what an older build installed under the old names (logged, never silent), then loads.
    reconcileAtStart(configDir, now(), log);
    // Load once now so that a corrupt file stops the start instead of the first connection.
    network();

    reachability = makeReachabilityProbe(configDir, now, { allowLocal: options.notices?.allowLocal === true });

    // Request notices (request-notices.md): told to the recipients of the signed list, best effort, over the same connection path as `machine run`.
    notifier = createRequestNotifier({
      // A getter: a rename of this machine from the page changes the name the notices carry at once.
      self: { uuid: self.uuid, get name() { return self.name; } },
      recipients: makeNoticeRecipients(configDir),
      peerOf: (uuid) => network().directory.find(uuid),
      connect: makeNoticeConnect(configDir, self, now, options.notices?.allowLocal === true),
      audit: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }),
      problem: log,
      now,
    });

    // ONE set of handled document ids for the relay inbox and the direct deliveries (carriers.md D-C15). A corrupt file throws here, naming it and the fix.
    const handledIds = new HandledIds(join(configDir, 'inbox-state.json'));

    // The documents of the admin that peers hand over directly (decision 86): the very verification and installation of the relay inbox.
    const applyDocument = createDocumentApplier({
      configDir,
      self,
      now,
      log: (line) => log(line),
      audit: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }),
      events: queueEvents,
      // A new peer or a new policy applies at once, like for a document of the inbox: no cache delay.
      onInstalled: () => {
        networkCache.invalidate();
        syncAllow?.();
        wakeActors();
      },
      onRevocationInstalled: () => {
        networkCache.invalidate();
        listener?.revalidate();
      },
    });

    // Carriers (carriers.md): only when the option asks for it (`machine daemon` does). The store opens now; the scheduler starts once the listener is up.
    if (options.carry !== undefined) {
      const carryOptions = options.carry;
      carryRuntime = createCarryRuntime({
        configDir,
        self,
        now,
        nowMs: () => Date.now(),
        log,
        audit: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }),
        network: () => network(),
        adminPublicKey: () => {
          if (!existsSync(adminPinFile(configDir))) {
            return undefined;
          }
          try {
            return readAdminPin(configDir).adminPublicKey;
          } catch (e) {
            log(`[warn] carry: the pinned admin key is unusable (${(e as Error).message}): no document can be verified, so none is kept for other machines`);
            return undefined;
          }
        },
        revocation: {
          state: () => revocationState(configDir),
          install: (signed) => {
            const result = installRevocation(configDir, signed, { now: now() });
            networkCache.invalidate();
            return result;
          },
          seen: (peerUuid, announced) => recordRevocationSeen(configDir, peerUuid, announced, now(), (warning) => log(`revocation: ${warning}`)),
        },
        applyDocument,
        handled: handledIds,
        timer: carryOptions.timer ?? {
          set: (fn, ms) => {
            const handle = setTimeout(fn, ms);
            handle.unref();
            return handle;
          },
          clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        },
        ...(carryOptions.fs ? { fs: carryOptions.fs } : {}),
        connect: carryOptions.connect ?? makeCarryConnect(configDir, self, now, options.notices?.allowLocal === true),
        interfaces: carryOptions.interfaces ?? (() => interfaceSignature(networkInterfaces() as never)),
      });
    }

    introduction = createIntroductionService({
      configDir,
      nowMs: () => Date.now(),
      audit: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }),
      log: (line) => log(line),
      // #399: the networks where the join scan is not answered (public) are named to the person who opens the window.
      discoveryNote: async () => discovery?.scanNote(),
      addresses: () =>
        resolveAdvertised({
          advertise: options.advertise ?? [],
          port: listener?.port ?? options.peerPort ?? DEFAULT_PEER_PORT,
          ...(options.peerHost !== undefined ? { peerHost: options.peerHost } : {}),
          ...(options.interfaces ? { provider: options.interfaces } : {}),
        }),
    });
    // Direct app-messages (distributed-mode.md step 6): handlers are registered by code, here only the `task` stub that keeps the message in app-inbox.json.
    const appHandlers = new AppMessageHandlers();
    // Wrapper topics (task, flow, worker presence): every one keeps the message in app-inbox.json for `machine inbox --topic <t>`; a topic without a handler is refused `no-handler`.
    for (const topic of APP_INBOX_TOPICS) appHandlers.register(topic, taskInboxHandler(configDir, now, queueEvents));
    // How this daemon sends an app-message (shared by the outbox flusher and the ordered log).
    const connectPeer = options.outbox?.connect ?? makeCarryConnect(configDir, self, now, options.notices?.allowLocal === true);
    const senderDeps = (): AppMessageSenderDeps & { outbox: DroppableOutbox } => ({
      self: { uuid: self.uuid, privateKeyPkcs8: self.identity.privateKeyPkcs8 },
      outbox: reloadingOutbox(appMessageOutboxFile(configDir), { now, audit: { write: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }) } }),
      now,
      peer: (uuid) => {
        const p = network().directory.find(uuid);
        return p === undefined ? undefined : { name: p.name, identityPublicKey: p.identityPublicKey };
      },
      connect: async (uuid) => {
        const p = network().directory.find(uuid);
        if (p === undefined) {
          throw new Error(`machine ${uuid} is not registered on this machine`);
        }
        return connectPeer(p);
      },
    });
    // D-LOG-14: the views other machines send of what they allow this one (display and prediction data, grants nothing). A bad payload fails the handler: the sender is told.
    appHandlers.register(ALLOW_SYNC_TOPIC, (m) => void acceptAllowView(configDir, m.origin, m.payload));
    syncAllow = (): void => {
      syncAllowViews({ selfName: self.name, policy: () => network().policy, peers: () => network().directory.machines(), send: (to, payload) => sendAppMessage(senderDeps(), { to, topic: ALLOW_SYNC_TOPIC, payload }), log }).catch((e: unknown) => log(`[warn] allow-sync: ${(e as Error).message}`));
    };
    // Attachments (attachments.md section 6): the store of this machine and its purge. Every registered machine counts, left-aside ones included.
    const blobs = new BlobStore(configDir, now);
    // Read fresh, so a raised cap applies at once; a damaged file keeps the last valid settings (`logSettings` warns about it; it is set below, before the first use).
    const blobSettings = (): LogSettings => {
      try {
        return readLogSettings(configDir);
      } catch {
        return (logSettings as () => LogSettings)();
      }
    };
    const sweeper = createBlobSweeper({
      configDir,
      store: blobs,
      applied: () => logNode?.appliedUpTo() ?? 0,
      peers: () => network().directory.machines().map((m) => m.uuid),
      settings: blobSettings,
      audit: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }),
      log,
    });
    // The ordered log (log/): eight topics (the 7 of the log and log-outcome) with their OWN handlers (not the inbox-keeping one), all implied by enrolment (no manifest entry). A corrupt log file throws here, naming it.
    const daemonLog = createDaemonLog({ configDir, self, now, network, senderDeps, connect: connectPeer, handlers: appHandlers, log, audit: (record) => audit.write(record), files: sweeper });
    logNode = daemonLog;
    attachmentSupport = daemonLog.support;
    logSettings = daemonLog.logSettings;
    // a corrupt blobs/index.json or log/files-done.json stops the start here, naming the file
    sweeper.start();
    awaitTracker = daemonLog.awaits;
    stopAwaitTimer = startAwaitTimer(daemonLog.awaits, daemonLog.logSettings, log);
    // The replicated alias commands (topic `cmd`, D-LOG-12): expanded with the signed aliases of THIS machine, checked against ITS allow list for the proposer of the slot, launched like `machine run`.
    const actorDeps: ActorDaemonDeps = { configDir, self, policy: () => network().policy, policyMode: () => network().policyMode, usage, audit: peerAudit, now, settle: (id, outcome) => {
      // a queue changed: what it held back may be purged now. Deferred: told from inside the queue step
      setImmediate(sweeper.sweep);
      return daemonLog.settleDeferred(id, outcome);
    }, log, files: { gate: (actor, message) => (blobFeeder as BlobFeeder).gate(actor, message) }, onRemoved: () => blobFeeder?.kick() };
    const actors = createActorHost(actorDeps);
    actorHost = actors;
    const fetcher = createBlobFetcher({
      store: blobs,
      connect: async (uuid) => {
        const p = network().directory.find(uuid);
        if (p === undefined) {
          throw new Error(`machine ${uuid} is not registered on this machine`);
        }
        return connectPeer(p);
      },
      sweep: sweeper.sweep,
      audit: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }),
      log,
    });
    const feeder = createBlobFeeder({
      configDir,
      self,
      store: blobs,
      sweeper,
      fetch: fetcher.fetch,
      holders: () => network().directory.machines().filter((m) => m.uuid !== self.uuid).map((m) => ({ uuid: m.uuid, name: m.name })),
      allowed: (actor, message) => mayDeliver(actorDeps, actor, message),
      keepDays: () => blobSettings().attachmentKeepDays,
      now,
      audit: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }),
      log,
      wake: (actor) => actors.wake(actor),
      lost: (actor, id, reason) => actors.lost(actor, id, reason),
    });
    blobFeeder = feeder;
    blobSubmit = createBlobSubmit({ configDir, store: blobs, sweeper, settings: blobSettings, lost: async () => (await daemonLog.status()).lost ?? [] });
    registerCmdApplier(logNode, {
      actors: {
        enqueue: (actor, message) => {
          actors.enqueue(actor, message);
          // a message behind a head fetches its files too, so the machine that holds them may sleep later
          if (message.attachments !== undefined) {
            feeder.kick();
          }
        },
      },
      blobs,
      configDir,
      self: { uuid: self.uuid, name: self.name },
      policy: () => network().policy,
      policyMode: () => network().policyMode,
      usage,
      audit: peerAudit,
      now,
      nameOf: (uuid) => (uuid === self.uuid ? self.name : (network().directory.find(uuid)?.name ?? uuid)),
      isKnownMachine: (uuid) => uuid === self.uuid || network().directory.find(uuid) !== undefined,
      idempotent: () => {
        try {
          return readLogSettings(configDir).cmdIdempotent;
        } catch (e) {
          // not silent, and the safe side: an alias command left in doubt by a crash is not run twice
          log(`[warn] log: ${(e as Error).message}. Treating cmdIdempotent as false until it is fixed`);
          return false;
        }
      },
    });
    // A corrupt app-message-handled.json throws here, naming the file: the daemon does not start with an empty set of handled ids.
    const appMessages = makeAppMessageDeps({
      configDir,
      now,
      adminPublicKey: () => readAdminPin(configDir).adminPublicKey,
      directory: { find: (uuid) => network().directory.find(uuid) },
      handlers: appHandlers,
      nameOf: (uuid) => (uuid === self.uuid ? self.name : (network().directory.find(uuid)?.name ?? uuid)),
    });
    listener = await startPeerListener(
      {
        self,
        appMessages,
        blobs,
        onUnknownPeer: (info) => introduction?.onUnknownPeer(info),
        onRegisteredKnock: (info) => introduction?.onRegisteredKnock(info),
        // A registered peer that connects or speaks is a contact trigger of the outbox flusher (rate limited per peer, nothing is dialed unless a message waits for it).
        directory: {
          lookup: (key) => {
            const peer = network().directory.lookup(key);
            if (peer !== undefined) {
              outboxFlusher?.onPeerContact(peer.peerId);
              // the ordered log asks this peer for the decided entries it misses (rate limited per peer)
              logNode?.onPeerContact(peer.peerId);
              blobFeeder?.peerContact(peer.peerId);
            }
            return peer;
          },
        },
        policy: () => network().policy,
        policyMode: () => network().policyMode,
        usage,
        audit: peerAudit,
        now,
        revocation: {
          state: () => revocationState(configDir),
          // A list that was installed must take effect now, not after the cache delay: D must not connect right after C learned of it.
          install: (signed) => {
            const result = installRevocation(configDir, signed, { now: now() });
            networkCache.invalidate();
            return result;
          },
          seen: (peerUuid, announced) => recordRevocationSeen(configDir, peerUuid, announced, now(), (warning) => log(`revocation: ${warning}`)),
        },
        // The read-only `requests-list` exchange (decision 74): signed by the admin, answered from this machine's audit.log.
        requests: makeRequestsListDeps(configDir, now, log),
        policyRead: makePolicyReadDeps(configDir, log),
        // The unsigned, display-only `op-status` (policy-deltas-candidate.md 3.2): the status rows of the store. It grants nothing.
        opStatus: makeOpStatusDeps(configDir),
        // The outcome of every hold is kept, so the Requests page can tell the person that the command was released (or why not) after an Allow.
        holds: { table: holds, onChange: () => inbox?.holdChanged(), onEnded: (id, outcome, failure) => recordNoticeEndOutcome(configDir, { machine: self.uuid, id, outcome, at: now(), ...(failure !== undefined ? { failure } : {}) }, now()) },
        notices: makeNoticeStoreDeps(configDir),
        events: queueEvents,
        notifier,
        // The sets of commands that callers ask for (allow-set-request.md): kept in allow-sets.json, they grant nothing.
        ...(options.allowSets === false ? {} : { allowSets: { store: makeAllowSetStore(configDir), recipients: makeNoticeRecipients(configDir) } }),
        // A machine of the notice-recipients list may refuse a held request (decision 85).
        remoteDeny: { recipients: makeNoticeRecipients(configDir) },
        documents: { apply: applyDocument, handled: handledIds },
        // A getter: a machine that is enrolled after the daemon started opens its carry store without a restart (carriers.md decision 2 of 2026-12-24).
        get carry() {
          return carryRuntime?.deps();
        },
        startBarrier: () => carryRuntime?.barrier() ?? Promise.resolve(),
        ...options.exec,
        onConnectionRejected: (reason) => log(`connection refused: ${reason}`),
        onProblem: log,
      },
      { host: options.peerHost ?? DEFAULT_PEER_HOST, port: options.peerPort ?? DEFAULT_PEER_PORT },
    );
    if (options.discovery !== undefined) {
      const platform = options.discovery.platform ?? process.platform;
      const categories = options.discovery.categories ?? createCategoryReader({ platform, now: () => Date.now() });
      discovery = createDiscoveryService({
        selfUuid: self.uuid,
        selfName: () => self.name,
        keyIdPrefix: () => keyId(self.identity.publicKey).slice(0, 16),
        peerPort: () => listener?.port ?? options.peerPort ?? DEFAULT_PEER_PORT,
        peers: () => {
          const directory = network().directory;
          return directory.machines().flatMap((m) => {
            const peer = directory.find(m.uuid);
            return peer === undefined ? [] : [{ uuid: m.uuid, pairSecret: peer.pairSecret }];
          });
        },
        peerName: (uuid) => network().directory.find(uuid)?.name ?? uuid.slice(0, 8),
        mode: () => readDiscoveryMode(configDir),
        windowOpen: () => introduction?.status().open === true,
        onScanAnswered: (address) => introduction?.noteScan(address),
        interfaces: options.discovery.interfaces ?? (() => networkInterfaces() as never),
        categories,
        platform,
        now: () => Date.now(),
        socket: options.discovery.socket ?? realDiscoverySocket,
        log: (line) => log(line),
        persist: (hints) => writeDiscovered(configDir, hints),
      });
      if (options.discovery.pollMs !== 0) {
        discovery.start();
      }
    }
    // The outbox of app-messages is flushed on contact triggers only (start, sleep, network change, a connecting peer) and on its retry schedule; never otherwise.
    {
      outboxFlusher = createOutboxFlusher({
        senderDeps,
        // Only a message sent with --wake reaches wakeForDelivery.
        wakeIds: () => readWake(configDir),
        afterFlush: (live) => pruneWake(configDir, live),
        nowMs: () => Date.now(),
        timer: options.outbox?.timer ?? {
          set: (fn, ms) => {
            const handle = setTimeout(fn, ms);
            handle.unref();
            return handle;
          },
          clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        },
        interfaces: options.outbox?.interfaces ?? (() => interfaceSignature(networkInterfaces() as never)),
        log,
        audit: (entry) => audit.write({ ts: new Date(now() * 1000).toISOString(), ...entry }),
        // The real wake (D-K5b: only for a message sent with --wake, rate-limited by wakeRatePerHour, audited); tests inject a fake.
        wakeForDelivery: options.outbox?.wakeForDelivery ?? createWakeForDelivery({ configDir, refreshPeer: (uuid) => started().refreshPeer(uuid) }),
      });
    }
    // Last step: the file means "everything is up". A failure here stops the daemon (below) instead of leaving it half alive.
    writeDaemonPortFile(configDir, { pid: process.pid, port: handle.port, peerPort: listener.port });
    // The listener accepts connections: the carriers may call their peers now (the first round of the start, and the barrier of the runs).
    carryRuntime?.start();
    outboxFlusher?.start();
    // The ordered log applies and catches up only now: the appliers are registered and the listener is up.
    logNode?.start();
    // Resumes the persisted queues. One that cannot be read is named and the others go on; the daemon keeps running (commands do not depend on it).
    try {
      actorHost?.start();
    } catch (e) {
      log(`[error] actor: ${(e as Error).message}`);
    }
    // `machine actor set` or a hand edit of actors.json: the blocked queues are tried again, without restart.
    stopActorsWatch = watchActors(configDir, wakeActors);
    // the files a queued message waits for: fetched at start, and again when log-settings.json changes (a raised store cap)
    blobFeeder?.kick();
    stopLogSettingsWatch = watchSettingsFile(logSettingsFile(configDir), wakeActors);
    // A new or late machine catches up on what each peer allows it.
    syncAllow?.();
    // Updates: the state a previous updater left, the loop guard, a check now and every 30 minutes. A problem there is a log line, never a stop.
    updateCheck = startUpdates(configDir, options.version, options.updates, log);
    // The admin page module is offered to app-core after the daemon is up. Never awaited, never a stop: a failure is a log line.
    // A development build does not register (it would stage a repo build into the real app-core): it says so instead of staying silent.
    if (options.register !== undefined || isReleaseVersion(options.version)) {
      void (options.register ?? registerOnStart)({
        packageRoot: dirname(fileURLToPath(import.meta.url)),
        machineConfigDir: configDir,
        moduleStamp: options.version,
        log,
      }).catch((e: unknown) => log(`app-core registration failed: ${(e as Error).message}`));
    } else {
      log(`app-core registration skipped: ${options.version} is a development build, not an installed release`);
    }
    // A machine that joined a relay sends its heartbeat and reads the documents of the admin; one that did not, never calls any relay.
    // A corrupt relay.json stops the start here, like every other corrupt file.
    const relayConfig = readRelayConfig(configDir);
    if (relayConfig === undefined && (options.advertise?.length ?? 0) > 0) {
      log('--advertise has no effect: this machine has not joined a relay (no relay.json), so no address record is published. Run `machine join <relay>`, or use `machine run <machine> --address <host:port>` between machines');
    }
    if (relayConfig !== undefined) {
      const client = options.inbox?.client ?? createRelayClient({ baseUrl: relayConfig.relayUrl, token: relayConfig.token });
      const peerPort = listener.port;
      // One timer: the inbox loop calls the publisher at the start of every heartbeat round.
      const publisher = createAddressPublisher({
        configDir,
        self,
        client,
        now,
        log: (line) => log(line),
        addresses: () =>
          resolveAdvertised({
            advertise: options.advertise ?? [],
            port: peerPort,
            ...(options.peerHost !== undefined ? { peerHost: options.peerHost } : {}),
            ...(options.interfaces ? { provider: options.interfaces } : {}),
          }),
        isEnrolled: () => existsSync(adminPinFile(configDir)),
      });
      inbox = startInboxLoop({
        configDir,
        events: queueEvents,
        self,
        handled: handledIds,
        client,
        audit,
        now,
        publisher,
        // A revocation installed from the inbox takes effect now: no cache delay, and the open sessions of the revoked peer are closed.
        onRevocationInstalled: () => {
          networkCache.invalidate();
          listener?.revalidate();
        },
        // A new peer or a new policy applies at once too: `machine run` right after `machine admin allow` must not be refused by a cache.
        onInstalled: () => {
          networkCache.invalidate();
          syncAllow?.();
          wakeActors();
        },
        log: (line) => log(line),
        // Decision 70: no policy yet (mode admin: it comes through this very inbox) -> the inbox is read every 10 s for the first 5 minutes.
        needsPolicy: () => {
          const network = loadNetwork(configDir, now());
          return network.enrolled && network.policyMode === 'admin' && network.policy === undefined;
        },
        // Hold-for-approval: while a request is held the inbox is read every 5 s, so an Allow from the admin applies quickly.
        holdActive: () => holds.list().length > 0,
        ...(options.inbox?.timer ? { timer: options.inbox.timer } : {}),
        ...(options.inbox?.heartbeatMs !== undefined ? { heartbeatMs: options.inbox.heartbeatMs } : {}),
      });
    }
  } catch (e) {
    await handle.stop('error');
    throw e;
  }
  // Last resort for a process that ends without going through stop (uncaught error): never leave a file that names a dead pid.
  process.once('exit', onProcessExit);
  return { port: handle.port, peerPort: listener.port, stop: () => Promise.resolve(handle.stop('command')), stopped, inbox };
}
