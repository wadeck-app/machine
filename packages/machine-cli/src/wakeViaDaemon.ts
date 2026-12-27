import { resolveMachineRef, getErrorMessage } from '@wadeck-app/machine-core';
import { pinnedOf, realInterfaces, realSleep } from './cliWake.js';
import type { WakeIo } from './cliTypes.js';
import { ConnectionsError, readConnections } from './connectionsStore.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { networkAliasMap } from './aliasesStore.js';
import { describeAddress, PeerAddressError } from './peerAddresses.js';
import { connectToTarget, resolvePeerTarget } from './peerConnect.js';
import { connectWithWake, settingsFromConfig, WakeError, type WakeEnv } from './wakeConnect.js';
import { WakeStateError } from './wakeState.js';
import { WakeAuditError } from './wakeAudit.js';
import { createWakeSender } from './wakeSender.js';

// The Wake button of the Requests page (MACH-250). The daemon and the page never wake by themselves (a wake is a packet on the network, so only a person asks for it); this runs the same wake as
// `machine wake <machine>` for ONE peer, when the person clicks. The wake settings are the ones of `machine peer connect --wake-mac`: nothing is guessed, a machine with none is refused with the fix.

export type WakePeerAnswer =
  | { ok: true; peer: { uuid: string; name: string }; /** False: the machine already answered, no packet was sent. */ woke: boolean; address: string }
  | { ok: false; reason: string; message: string };

const fail = (reason: string, message: string): WakePeerAnswer => ({ ok: false, reason, message });

export async function wakePeerCommand(configDir: string, payload: unknown, now: number, deps: { wake?: Partial<WakeIo>; allowLoopbackPeers?: boolean } = {}): Promise<WakePeerAnswer> {
  const p = typeof payload === 'object' && payload !== null ? (payload as { peer?: unknown }) : {};
  if (typeof p.peer !== 'string') {
    return fail('bad-payload', 'expected {"peer": "<machine>"}');
  }
  const self = readMachine(configDir);
  const network = loadNetwork(configDir, now);
  const resolved = resolveMachineRef(p.peer, [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()], networkAliasMap(configDir));
  if (!resolved.ok) {
    return fail('unknown-peer', resolved.message);
  }
  const peer = network.directory.find(resolved.uuid);
  if (resolved.uuid === self.uuid || peer === undefined) {
    return fail('unknown-peer', `"${p.peer}" is not a trusted peer of this machine: see \`machine list\``);
  }
  let connection;
  try {
    connection = readConnections(configDir).peers[peer.peerId];
  } catch (e) {
    if (e instanceof ConnectionsError) {
      return fail('failed', getErrorMessage(e));
    }
    throw e;
  }
  if (connection?.wake === undefined) {
    return fail('no-wake-setup', `no MAC address is configured for "${peer.name}": run \`machine peer connect ${peer.name} --wake-mac aa:bb:cc:dd:ee:ff\` on this machine once (the MAC is typed by you, never learned from the relay; \`ip link\` or \`ipconfig /all\` on ${peer.name} shows it)`);
  }
  const settings = settingsFromConfig(peer.name, connection.wake);
  if (!settings.ok) {
    return fail('no-wake-setup', `${settings.message} Fix: ${settings.fix}`);
  }
  const io = deps.wake ?? {};
  // The facts of the wake (addresses, packets) are not the page's business: only a warning that changes what the person can do is kept, and said in the answer.
  const warnings: string[] = [];
  const quiet = (): void => undefined;
  const env: WakeEnv = {
    configDir,
    self: { uuid: self.uuid, name: self.name },
    peer,
    requestedBy: 'wake',
    // The person asked now: the cooldown of the automatic wakes does not apply (the packet limits still do).
    bypassCooldown: true,
    epochSeconds: () => now,
    nowMs: io.nowMs ?? (() => performance.now()),
    sleep: io.sleep ?? realSleep,
    interfaces: io.interfaces ?? realInterfaces,
    sender: io.sender ?? createWakeSender(),
    info: quiet,
    ok: quiet,
    progress: quiet,
    warn: (line) => void warnings.push(line),
    resolveTarget: () => resolvePeerTarget(configDir, peer, { pinned: pinnedOf(connection), now, allowLocal: deps.allowLoopbackPeers === true, warn: (line) => void warnings.push(line) }),
    connect: (target, { timeoutMs }) => connectToTarget(self.identity, peer, target, undefined, timeoutMs, io.simulateFailure),
  };
  try {
    const target = await resolvePeerTarget(configDir, peer, { pinned: pinnedOf(connection), now, allowLocal: deps.allowLoopbackPeers === true, warn: (line) => void warnings.push(line) });
    const result = await connectWithWake(env, target, settings.settings);
    result.connected.session.close();
    return { ok: true, peer: { uuid: peer.peerId, name: peer.name }, woke: result.wake !== undefined, address: describeAddress(result.connected.address) };
  } catch (e) {
    if (e instanceof WakeError) {
      return fail('no-answer', getErrorMessage(e));
    }
    if (e instanceof PeerAddressError || e instanceof WakeStateError || e instanceof WakeAuditError || e instanceof ConnectionsError) {
      return fail('failed', getErrorMessage(e));
    }
    // A connection failure that waking cannot cure (not registered there, another key...): the original message says which.
    return fail('unreachable', `cannot reach ${peer.name}: ${(e as Error).message}${warnings.length > 0 ? ` (${warnings.join('; ')})` : ''}`);
  }
}
