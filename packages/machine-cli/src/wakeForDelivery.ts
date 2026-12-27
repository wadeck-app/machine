import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveMachineRef, type PeerConnection, getErrorMessage } from '@wadeck-app/machine-core';
import { pinnedOf, realInterfaces, realSleep } from './cliWake.js';
import type { WakeIo } from './cliTypes.js';
import { ConnectionsError, readConnections } from './connectionsStore.js';
import { withFileLock, writeFileAtomic } from './fsutil.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { PeerAddressError } from './peerAddresses.js';
import { connectToTarget, resolvePeerTarget } from './peerConnect.js';
import { connectWithWake, settingsFromConfig, WakeError, type WakeEnv } from './wakeConnect.js';
import { WakeAuditError, writeWakeAudit } from './wakeAudit.js';
import { WakeStateError } from './wakeState.js';
import { createWakeSender, type WakeSender } from './wakeSender.js';
import { readWakeDeliverySettings, wakeDeliverySettingsFile, WakeDeliverySettingsError } from './wakeForDeliverySettings.js';

// MACH-260, D-K5b: the daemon wakes a machine before delivering a message to it, when it does not answer. The right to message a receiver implies the right to wake it, but
// only for a machine that has a wake setup (a MAC typed by the person, `machine peer connect <name> --wake-mac`) on THIS machine. Limited to `wakeRatePerHour` attempts per hour and
// per target (wake-settings.json, default 6), every attempt audited in wake-audit.log (never a payload). A carrier NEVER calls this (D-C18, tested): it is for the sender's own daemon.

export type WakeForDeliveryState = 'awake' | 'woken' | 'not-configured' | 'rate-limited' | 'failed';
export interface WakeForDeliveryResult {
  state: WakeForDeliveryState;
  message?: string;
}
export type WakeForDelivery = (peer: { uuid: string; name: string }) => Promise<WakeForDeliveryResult>;

export interface WakeForDeliveryDeps {
  configDir: string;
  /** Epoch seconds (the audit and the rate window). Default: the real clock. */
  nowSeconds?: () => number;
  /** The daemon's refresh of the reachability of ONE machine (`reachability.refreshPeer`, as the Wake button and `peerAwake` do). */
  refreshPeer: (uuid: string) => Promise<boolean>;
  /** Tests: fake sender, interfaces, clock. */
  wake?: Partial<WakeIo>;
  allowLoopbackPeers?: boolean;
}

const WINDOW_SECONDS = 3600;
const rateFile = (configDir: string): string => join(configDir, 'wake-delivery-rate.json');

interface RateState {
  v: 1;
  peers: Record<string, number[]>;
}

class RateStateError extends Error {}

function readRate(configDir: string): RateState {
  const file = rateFile(configDir);
  if (!existsSync(file)) {
    return { v: 1, peers: {} };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new RateStateError(`${file} cannot be used (not valid JSON): it counts the wake attempts of the last hour, nothing secret. Delete it: the count then starts again from nothing`);
  }
  const o = raw as { v?: unknown; peers?: unknown } | null;
  const valid = typeof o === 'object' && o !== null && o.v === 1 && typeof o.peers === 'object' && o.peers !== null && !Array.isArray(o.peers) && Object.values(o.peers).every((l) => Array.isArray(l) && l.every((n) => typeof n === 'number' && Number.isFinite(n)));
  if (!valid) {
    throw new RateStateError(`${file} cannot be used (unexpected shape): it counts the wake attempts of the last hour, nothing secret. Delete it: the count then starts again from nothing`);
  }
  return o as unknown as RateState;
}

const attemptsInWindow = (state: RateState, uuid: string, now: number): number => (state.peers[uuid] ?? []).filter((t) => t > now - WINDOW_SECONDS).length;

function recordAttempt(configDir: string, uuid: string, now: number): void {
  const file = rateFile(configDir);
  withFileLock(file, () => {
    const state = readRate(configDir);
    // Older entries are dropped here: the file never grows past the limit of an hour.
    state.peers[uuid] = [...(state.peers[uuid] ?? []).filter((t) => t > now - WINDOW_SECONDS), now];
    writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, 0o644);
  });
}

/** The wake the daemon runs before it delivers to a machine that does not answer. Never throws: every outcome is a state, and a failure carries its cause and fix. */
export function createWakeForDelivery(deps: WakeForDeliveryDeps): WakeForDelivery {
  const { configDir } = deps;
  const now = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const io = deps.wake ?? {};

  return async (target) => {
    const at = now();
    const audit = (peer: { uuid: string; name: string }, outcome: string, extra: Record<string, string | number> = {}): void =>
      writeWakeAudit(configDir, { event: 'wake.delivery', ts: new Date(at * 1000).toISOString(), requestedBy: 'deliver', peerUuid: peer.uuid, peerName: peer.name, outcome, ...extra });
    const done = (peer: { uuid: string; name: string }, result: WakeForDeliveryResult, extra?: Record<string, string | number>): WakeForDeliveryResult => {
      audit(peer, result.state, extra);
      return result;
    };
    try {
      const self = readMachine(configDir);
      const network = loadNetwork(configDir, at);
      const resolved = resolveMachineRef(target.uuid, [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()], {});
      const peer = resolved.ok && resolved.uuid !== self.uuid ? network.directory.find(resolved.uuid) : undefined;
      if (peer === undefined) {
        return { state: 'failed', message: `"${target.name}" (${target.uuid}) is not a trusted peer of this machine, so it cannot be woken: see \`machine list\`` };
      }
      const who = { uuid: peer.peerId, name: peer.name };
      let connection: PeerConnection | undefined;
      try {
        connection = readConnections(configDir).peers[peer.peerId];
      } catch (e) {
        if (e instanceof ConnectionsError) {
          return done(who, { state: 'failed', message: getErrorMessage(e) }, { reason: 'connections' });
        }
        throw e;
      }
      if (connection?.wake === undefined) {
        return done(who, { state: 'not-configured', message: `no MAC address is configured for "${peer.name}", so this machine does not wake it: run \`machine peer connect ${peer.name} --wake-mac aa:bb:cc:dd:ee:ff\` on this machine once (the MAC is typed by you, never learned from the relay)` });
      }
      const settings = settingsFromConfig(peer.name, connection.wake);
      if (!settings.ok) {
        return done(who, { state: 'not-configured', message: `${settings.message} Fix: ${settings.fix}` });
      }

      const limit = readWakeDeliverySettings(configDir).wakeRatePerHour;
      const used = attemptsInWindow(readRate(configDir), peer.peerId, at);
      const exhausted = used >= limit;
      let attempted = false;
      const warnings: string[] = [];
      const quiet = (): void => undefined;
      const realSender = io.sender ?? createWakeSender();
      // The attempt is counted when the first packet is about to leave (a machine that answers at once uses no budget).
      const sender: WakeSender = {
        send: async (method, packet, routes) => {
          if (!attempted) {
            attempted = true;
            recordAttempt(configDir, peer.peerId, at);
          }
          return realSender.send(method, packet, routes);
        },
      };
      const env: WakeEnv = {
        configDir,
        self: { uuid: self.uuid, name: self.name },
        peer,
        requestedBy: 'deliver',
        epochSeconds: now,
        nowMs: io.nowMs ?? (() => performance.now()),
        sleep: io.sleep ?? realSleep,
        interfaces: io.interfaces ?? realInterfaces,
        sender,
        info: quiet,
        ok: quiet,
        progress: quiet,
        warn: (line) => void warnings.push(line),
        resolveTarget: () => resolvePeerTarget(configDir, peer, { pinned: pinnedOf(connection), now: at, allowLocal: deps.allowLoopbackPeers === true, warn: (line) => void warnings.push(line) }),
        connect: (t, { timeoutMs }) => connectToTarget(self.identity, peer, t, undefined, timeoutMs, io.simulateFailure),
      };
      try {
        const resolvedTarget = await resolvePeerTarget(configDir, peer, { pinned: pinnedOf(connection), now: at, allowLocal: deps.allowLoopbackPeers === true, warn: (line) => void warnings.push(line) });
        // Budget spent: a plain connection only (settings undefined), so a machine that is awake is still found awake, and nothing is sent.
        const result = await connectWithWake(env, resolvedTarget, exhausted ? undefined : settings.settings);
        result.connected.session.close();
        if (result.wake === undefined) {
          return done(who, { state: 'awake' });
        }
        let message: string | undefined;
        try {
          await deps.refreshPeer(peer.peerId);
        } catch (e) {
          message = `"${peer.name}" answers, but the daemon could not refresh its reachability (${(e as Error).message}): the pages keep showing the old state until the next probe`;
        }
        return done(who, { state: 'woken', ...(message !== undefined ? { message } : {}) }, { packets: result.wake.packets });
      } catch (e) {
        if (exhausted) {
          return done(who, { state: 'rate-limited', message: `"${peer.name}" does not answer and was already woken ${used} time(s) in the last hour (limit wakeRatePerHour = ${limit}): no packet sent. Wait, or raise the limit in ${wakeDeliverySettingsFile(configDir)} ({"v": 1, "wakeRatePerHour": <n>})` }, { used, limit });
        }
        if (e instanceof WakeError) {
          return done(who, { state: 'failed', message: getErrorMessage(e) });
        }
        if (e instanceof PeerAddressError || e instanceof WakeStateError || e instanceof WakeAuditError || e instanceof ConnectionsError) {
          return done(who, { state: 'failed', message: getErrorMessage(e) });
        }
        return done(who, { state: 'failed', message: `cannot reach ${peer.name}: ${(e as Error).message}${warnings.length > 0 ? ` (${warnings.join('; ')})` : ''}` });
      }
    } catch (e) {
      if (e instanceof WakeDeliverySettingsError || e instanceof RateStateError || e instanceof WakeAuditError) {
        return { state: 'failed', message: getErrorMessage(e) };
      }
      return { state: 'failed', message: `wake of "${target.name}" failed: ${(e as Error).message}` };
    }
  };
}
