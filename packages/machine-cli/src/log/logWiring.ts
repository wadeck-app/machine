import type { PeerToReach } from '../peerConnect.js';
import type { AppMessageHandlers } from '../appMessageHandlers.js';
import { QUEUED_REASONS, sendAppMessage, type AppMessageSenderDeps } from '../appMessageSend.js';
import { type AttachmentSupport, createAttachmentSupport } from './attachmentSupport.js';
import { AwaitTracker, FileAwaitStore } from './awaitTracker.js';
import type { DroppableOutbox } from '../outboxShared.js';
import type { MachineIdentity } from '../identity.js';
import type { Network } from '../network.js';
import { LOG_TOPICS, type Json } from '@wadeck-app/machine-core';
import { createLogService, type LogNode, type LogResult, type LogServiceDeps,type LogStatus, type LogWire } from './logService.js';
import { DEFAULT_LOG_SETTINGS, readLogSettings, type LogSettings } from './logSettings.js';
import { type DivergentSince, FileAppliedStore,FileCounterStore, FileDecidedStore, FilePendingStore, FileVoterStore } from './logStores.js';

// Glue between the log service and the daemon: file stores under <configDir>/log/, the app-message wire (sendAppMessage: signed, acked, deduped, outbox for
// a machine that is off), a FRESH reachability probe with the `log.probeTimeoutMs` setting, the eight topic handlers registered by code, and the two local
// commands the CLI calls (`logSubmit`, `logResult`).

export interface DaemonLogOptions {
  configDir: string;
  self: MachineIdentity;
  /** Epoch seconds. */
  now: () => number;
  network: () => Network;
  /** The same sender deps as the outbox flusher (a fresh view of the outbox file on each call). */
  senderDeps: () => AppMessageSenderDeps & { outbox: DroppableOutbox };
  /** Opens the authenticated channel (the path of `machine run`, never a wake). */
  connect: (peer: PeerToReach) => Promise<{ close(): void }>;
  handlers: AppMessageHandlers;
  log: (line: string) => void;
  /** The audit log of the daemon: the lines of the awaited calls (rejected and conflicting outcomes, unreachable machines). */
  audit: (record: Record<string, Json>) => void;
  /** `done` of the attachment messages (attachments.md section 6), sent and received with the catch-up. */
  files?: LogServiceDeps['files'];
  /** Tests: the settings (default: log-settings.json of the config directory, read again every 5 s). */
  settings?: () => LogSettings;
}

const SETTINGS_REREAD_MS = 5000;

/** sendAppMessage records the message BEFORE the first try; a log message that is not acknowledged at once is removed again (the pull with log-fetch replaces the retry). */
export function neverQueuedWire(senderDeps: () => AppMessageSenderDeps & { outbox: DroppableOutbox }): LogWire {
  return {
    send: async (to, topic, payload, lifetimeSeconds) => {
      const deps = senderDeps();
      const r = await sendAppMessage(deps, { to, topic, payload, lifetimeSeconds });
      if (r.state === 'acked') {
        return;
      }
      deps.outbox.drop([r.id]);
      // a build from before the larger log messages refuses them by size: it stays behind until it is updated
      const name = deps.peer(to)?.name ?? to;
      const update = /\((?:app-message-)?too-large\)/.test(r.message) ? ` ${name} runs an older build that cannot read a message of this size, and applies nothing from this entry on: run \`machine cli update\` on ${name}.` : '';
      throw new Error(`${r.message.replace(/ The message \S+ stays in the outbox.*$/, '')}${update} Nothing was queued: a machine that missed a log message catches up with log-fetch when it is back`);
    },
  };
}

/** The key every voter checks a command or a vote against: this machine's own key, or the key pinned by the CURRENT registration of a peer (none when it is revoked, expired or re-registered under another key). */
export function originKeyResolver(self: Pick<MachineIdentity, 'uuid'> & { identity: { publicKey: string } }, network: () => Pick<Network, 'directory'>): (uuid: string) => string | undefined {
  return (uuid) => (uuid === self.uuid ? self.identity.publicKey : network().directory.find(uuid)?.identityPublicKey);
}

/** Throws, naming the file, when a store or log-settings.json is corrupt: the daemon does not start with an empty log. */
export function createDaemonLog(o: DaemonLogOptions): LogNode & { awaits: AwaitTracker; logSettings: () => LogSettings; support: AttachmentSupport } {
  let cached: { at: number; settings: LogSettings } = { at: Date.now(), settings: readLogSettings(o.configDir) };
  const settings =
    o.settings ??
    ((): LogSettings => {
      if (Date.now() - cached.at > SETTINGS_REREAD_MS) {
        try {
          cached = { at: Date.now(), settings: readLogSettings(o.configDir) };
        } catch (e) {
          // keeps the last valid settings, says so once per read (not silent)
          o.log(`[warn] log: ${(e as Error).message}. Using the last valid settings until it is fixed`);
          cached = { ...cached, at: Date.now() };
        }
      }
      return cached.settings;
    });
  // machines named in `leftAside` (log-settings.json) are not part of the log of this machine: no probe, no vote, no pre-check
  const peerIds = (): string[] =>
    o
      .network()
      .directory.machines()
      .filter((m) => !settings().leftAside.includes(m.name))
      .map((m) => m.uuid);
  const wire = neverQueuedWire(o.senderDeps);
  // `uuid` when the machine answers a fresh handshake within `log.probeTimeoutMs`
  const probeOne = async (uuid: string): Promise<string | undefined> => {
    const limit = settings().probeTimeoutMs;
    const peer = o.network().directory.find(uuid);
    if (peer === undefined) {
      return undefined;
    }
    let late = false;
    let timer: NodeJS.Timeout | undefined;
    const connecting = o.connect(peer);
    // a handshake that ends after the limit is closed, never kept
    connecting.then(
      (s) => {
        if (late) {
          s.close();
        }
      },
      () => undefined,
    );
    try {
      const session = await Promise.race([
        connecting,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            late = true;
            reject(new Error(`no handshake within ${limit} ms`));
          }, limit);
        }),
      ]);
      session.close();
      return uuid;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };
  const probe = async (): Promise<string[]> => (await Promise.all(peerIds().map(probeOne))).filter((u): u is string => u !== undefined);
  // Origin side of an awaited call (W4 tracker): `log-outcome` messages land in it; the service starts it for a call submitted `{ awaited: true }`; the daemon timer runs `step`.
  const awaits = new AwaitTracker({ store: new FileAwaitStore(o.configDir), settings: settings(), now: () => Date.now(), self: o.self.uuid, probe: async (uuid) => (await probeOne(uuid)) !== undefined, audit: o.audit });
  // Node side: the report goes through the app-message OUTBOX (acked, or kept and retried while the origin is off), never through `neverQueuedWire`.
  const report = {
    send: async (to: string, payload: Uint8Array, lifetimeSeconds: number): Promise<void> => {
      const r = await sendAppMessage(o.senderDeps(), { to, topic: 'log-outcome', payload, lifetimeSeconds });
      if (r.state === 'waiting' && !QUEUED_REASONS.includes(r.reason)) {
        // kept in the outbox, but a retry will not fix it by itself: the cause names the fix (an older build, a missing registration)
        o.log(`[warn] log: the outcome report to ${to} waits in the outbox: ${r.message}`);
      }
    },
  };
  const nameOf = (uuid: string): string => (uuid === o.self.uuid ? o.self.name : (o.network().directory.find(uuid)?.name ?? uuid));
  const support = createAttachmentSupport({ configDir: o.configDir, targets: peerIds, ask: (uuids) => service.askPeers(uuids), nameOf, log: o.log });
  const service: LogNode = createLogService({
    support: support.heard,
    self: { uuid: o.self.uuid, privateKeyPkcs8: o.self.identity.privateKeyPkcs8 },
    stores: { voter: new FileVoterStore(o.configDir), counter: new FileCounterStore(o.configDir), decided: new FileDecidedStore(o.configDir), applied: new FileAppliedStore(o.configDir), pending: new FilePendingStore(o.configDir) },
    wire,
    report,
    awaits,
    // sleepers of an awaited call with the code `left-aside` (the machines of log-settings.json `leftAside`)
    asideMachines: () =>
      o
        .network()
        .directory.machines()
        .filter((m) => settings().leftAside.includes(m.name))
        .map((m) => m.uuid),
    ...(o.files === undefined ? {} : { files: o.files }),
    peers: peerIds,
    probe,
    resolveKey: originKeyResolver(o.self, o.network),
    nameOf,
    now: o.now,
    settings,
    random: Math.random,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: o.log,
  });
  // The handlers are registered BY CODE (hard rule 3). They need no message-rights entry: enrolment implies the 8 log topics, log-outcome included (D-LOG-13, D-LOG-OUTCOME-IMPLIED).
  for (const topic of LOG_TOPICS) o.handlers.register(topic, (m) => service.handle(m.topic, m.origin, m.payload));
  // `logSettings`: the re-reading settings above (a damaged file keeps the last valid ones and says so), for the daemon commands and the awaited-call timer
  return Object.assign(service, { awaits, logSettings: settings, support });
}

// ---- the local commands of the daemon (the CLI reaches them through the daemon-kit client: loopback HTTP + bearer token, like every other verb) ----

export type LogSubmitAnswer = { ok: true; id: string } | { ok: false; message: string };
export type LogResultAnswer = { ok: true; result: LogResult } | { ok: false; message: string };

const starting = (): { ok: false; message: string } => ({ ok: false, message: 'the log of the daemon is still starting: ask again in a moment' });

export type LogStatusAnswer = { ok: true; status: LogStatus } | { ok: false; message: string };
export type LogAcknowledgeAnswer = { ok: true; cleared?: DivergentSince } | { ok: false; message: string };

/** `audit`: the audit log of the daemon (the acknowledge of a divergent marker is written there BEFORE the marker is cleared). `actor`: the id of this machine, who the acknowledge is attributed to (a local act, see ordered-log.md "Divergent marker"). */
export function logCommands(
  service: () => Pick<LogNode, 'submit' | 'result' | 'status' | 'acknowledge'> | undefined,
  audit: (record: Record<string, Json>) => void,
  actor: string,
): { logSubmit: (payload?: unknown) => Promise<LogSubmitAnswer>; logResult: (payload?: unknown) => Promise<LogResultAnswer>; logStatus: () => Promise<LogStatusAnswer>; logAcknowledge: () => Promise<LogAcknowledgeAnswer> } {
  return {
    async logStatus() {
      const s = service();
      return s === undefined ? starting() : { ok: true, status: await s.status() };
    },
    async logAcknowledge() {
      const s = service();
      if (s === undefined) {
        return starting();
      }
      const marker = (await s.status()).divergentSince;
      if (marker === undefined) {
        return { ok: true };
      }
      try {
        audit({ ts: new Date().toISOString(), event: 'divergent-acknowledged', actor, index: marker.index, cause: marker.cause });
      } catch (e) {
        return { ok: false, message: `cannot write the audit line (${(e as Error).message}): the marker was NOT cleared. Fix the cause named here (the audit log of this daemon), then run the command again` };
      }
      return { ok: true, cleared: s.acknowledge() };
    },
    async logSubmit(payload) {
      const s = service();
      if (s === undefined) {
        return starting();
      }
      const p = typeof payload === 'object' && payload !== null ? (payload as { topic?: unknown; args?: unknown }) : {};
      if (typeof p.topic !== 'string') {
        return { ok: false, message: 'expected {"topic": "<topic>", "args": <json>}' };
      }
      try {
        return { ok: true, id: (await s.submit({ topic: p.topic, args: p.args })).id };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    },
    async logResult(payload) {
      const s = service();
      if (s === undefined) {
        return starting();
      }
      const id = typeof payload === 'object' && payload !== null ? (payload as { id?: unknown }).id : undefined;
      if (typeof id !== 'string') {
        return { ok: false, message: 'expected {"id": "<proposalId>"}' };
      }
      return { ok: true, result: s.result(id) };
    },
  };
}

export { DEFAULT_LOG_SETTINGS };
