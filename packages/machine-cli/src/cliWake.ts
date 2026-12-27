import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import {
  CONNECTION_TYPES,
  MAX_ADDRESSES,
  WAKE_TUNING_DEFAULTS,
  WAKE_TUNING_FIELDS,
  WAKE_TUNING_LIMITS,
  DEFAULT_NETWORK,
  addNetworkCommand,
  checkTuning,
  networkNameProblem,
  parseAddress,
  parseMac,
  resolveMachineRef,
  resolveRunShell,
  resolveTuning,
  SHELLS,
  type Shell,
  type AddressEntry,
  type ConnectionType,
  type LocalInterface,
  type PeerConnection,
  type WakeConfig,
  type WakeTuningField, getErrorMessage,
} from '@wadeck-app/machine-core';
import { EXIT, type CommandContext } from './cliTypes.js';
import { connectionsFileOf, networksWithPeer, readActiveNetwork, readConnections, removeConnection, updateConnection, ConnectionsError } from './connectionsStore.js';
import { readMachine, type MachineIdentity } from './identity.js';
import { defaultNamingHint } from './cliNetworkSets.js';
import { loadNetwork } from './network.js';
import { describeAddress, PeerAddressError, readPeerRecords } from './peerAddresses.js';
import { wakeInfoText } from './wakeInfo.js';
import { connectToTarget, resolvePeerTarget, type PeerTarget, type PeerToReach } from './peerConnect.js';
import { networkAliasMap } from './aliasesStore.js';
import { NotInitializedError } from './errors.js';
import { WakeStateError } from './wakeState.js';
import { WakeAuditError } from './wakeAudit.js';
import { connectWithWake, settingsFromConfig, WakeError, wakeEnabled, type WakeEnv, type WakeSettings } from './wakeConnect.js';
import { createWakeSender } from './wakeSender.js';
import { tellDaemonAwake } from './wakeNotifyDaemon.js';
import { selfMachineMessage, SELF_ADVICE, type SelfAdvice } from './selfAdvice.js';
import { arityProblem, invalidAddressProblem, problem, unknownShellProblem, usageFail } from './usageFail.js';

// `machine peer connect` (how this machine reaches a peer), `machine wake`, and the wake plumbing of `machine run` and `machine ping`
// (decision 62). The pure parts are in machine-core (wake.ts, wakeSequence.ts, connections.ts) and wakeConnect.ts.

/** The IPv4 interfaces of this machine. */
export function realInterfaces(): LocalInterface[] {
  const out: LocalInterface[] = [];
  for (const [name, infos] of Object.entries(networkInterfaces())) {
    for (const info of infos ?? []) if (info.family === 'IPv4') {
      out.push({ name, address: info.address, netmask: info.netmask, internal: info.internal });
    }
  }
  return out;
}

const epochSecondsOf = (ctx: CommandContext): number => Math.floor((ctx.io.now?.() ?? new Date()).getTime() / 1000);

export interface TrustedPeer {
  self: MachineIdentity;
  peer: PeerToReach;
}

/** The machine reference of a command as `run` and `ping` resolve it. A failure is returned as the exit code already reported. */
export function resolveTrustedPeer(ctx: CommandContext, ref: string, codes: { reference: number; failure: number }, selfAdvice: SelfAdvice): TrustedPeer | { exit: number } {
  const { configDir, fail } = ctx;
  const self = readMachine(configDir);
  const network = loadNetwork(configDir, epochSecondsOf(ctx));
  const machines = [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()];
  const resolved = resolveMachineRef(ref, machines, networkAliasMap(configDir));
  if (!resolved.ok) {
    return { exit: fail(resolved.message, codes.reference) };
  }
  if (resolved.uuid === self.uuid) {
    return { exit: fail(selfMachineMessage(self.name, selfAdvice), codes.failure) };
  }
  const peer = network.directory.find(resolved.uuid);
  if (!peer) {
    return { exit: fail(`"${ref}" is not a trusted peer: see \`machine status\` for what was left out and why`, codes.failure) };
  }
  return { self, peer };
}

export interface WakeSinks {
  info: (line: string) => void;
  ok: (line: string) => void;
  progress: (line: string) => void;
  warn: (line: string) => void;
}

/**
 * What a connection that may wake the peer says. Facts (`info`: addresses, packets, timings) go to the command log only (`--verbose` shows them); the person sees
 * `progress` (one line when a wait starts, on stderr), `ok` (the result: stdout for ping and wake, else stderr; stdout belongs to the document with --json) and `warn`.
 */
export function stderrSinks(ctx: CommandContext, okOnStdout = false): WakeSinks {
  const { io, args, out } = ctx;
  return {
    info: (line) => out.detail(line),
    ok: (line) => (okOnStdout && !args.json ? out.say(`[ok] ${line}`) : io.stderr(`[ok] ${line}\n`)),
    progress: (line) => out.progress(line),
    warn: (line) => out.warn(line),
  };
}

export interface WakeEnvOptions {
  requestedBy: WakeEnv['requestedBy'];
  sinks: WakeSinks;
  /** `--address`, the pinned addresses: what `resolveTarget` uses again. */
  pinned: AddressEntry[] | undefined;
  /** Told each address just before it is tried (the timing of `machine ping`). */
  onAttempt?: ((address: AddressEntry) => void) | undefined;
}

/** A timer that a signal cancels: the timer is cleared and the promise resolves (no handle left on the event loop). */
export function realSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** What `connectWithWake` needs from this process: the real clock, interfaces and UDP sender, or the test ones. */
export function makeWakeEnv(ctx: CommandContext, trusted: TrustedPeer, options: WakeEnvOptions): WakeEnv {
  const { io, args, configDir } = ctx;
  const { self, peer } = trusted;
  return {
    configDir,
    self: { uuid: self.uuid, name: self.name },
    peer,
    requestedBy: options.requestedBy,
    // An explicit `machine wake` is the user asking now: the cooldown of the automatic wakes does not apply (the packet limits still do).
    bypassCooldown: options.requestedBy === 'wake',
    epochSeconds: () => epochSecondsOf(ctx),
    nowMs: io.wake?.nowMs ?? (() => performance.now()),
    sleep: io.wake?.sleep ?? realSleep,
    interfaces: io.wake?.interfaces ?? realInterfaces,
    sender: io.wake?.sender ?? createWakeSender(),
    ...options.sinks,
    resolveTarget: () => resolvePeerTarget(configDir, peer, { ...(args.address ? { address: args.address } : {}), pinned: options.pinned, now: epochSecondsOf(ctx), allowLocal: io.allowLoopbackPeers === true, warn: options.sinks.warn, info: options.sinks.info }),
    connect: (target, { timeoutMs }) => connectToTarget(self.identity, peer, target, options.onAttempt, timeoutMs, io.wake?.simulateFailure),
  };
}

/** The wake settings of a peer for `run` and `ping`: undefined when the connection does not wake (the type and the flags decide). Failures are returned as a message. */
export function wakeSettingsFor(ctx: CommandContext, peer: PeerToReach, connection: PeerConnection | undefined, retry?: (flag: string) => string): { ok: true; settings: WakeSettings | undefined } | { ok: false; message: string; fix: string } {
  const decision = wakeEnabled({ connection, wake: ctx.args.wake, noWake: ctx.args.noWake, peerName: peer.name, ...(retry !== undefined ? { retry } : {}) });
  if (!decision.ok) {
    return decision;
  }
  if (!decision.enabled || connection?.wake === undefined) {
    return { ok: true, settings: undefined };
  }
  const settings = settingsFromConfig(peer.name, connection.wake);
  return settings.ok ? { ok: true, settings: settings.settings } : settings;
}

/** `connections.json` for `peer`, or a failure already reported. */
export function connectionOf(ctx: CommandContext, peer: PeerToReach): { ok: true; connection: PeerConnection | undefined } | { ok: false; exit: number } {
  try {
    const connection = readConnections(ctx.configDir).peers[peer.peerId];
    if (connection === undefined) {
      // Only the active network is read (decision 198): if the peer has settings elsewhere, say so instead of silently using the relay record.
      const active = readActiveNetwork(ctx.configDir);
      const elsewhere = networksWithPeer(ctx.configDir, peer.peerId, active);
      if (elsewhere.length > 0) {
        ctx.io.stderr(`[warn] "${peer.name}" has no settings in the active network "${active}" (it has some in: ${elsewhere.join(', ')}): the relay record is used. Switch with \`machine network use <name>\` or add them with \`${addNetworkCommand(active).replace('<machine>', peer.name)}\`\n`);
      }
    }
    return { ok: true, connection };
  } catch (e) {
    if (e instanceof ConnectionsError) {
      return { ok: false, exit: ctx.fail(getErrorMessage(e)) };
    }
    throw e;
  }
}

const pinnedOf = (connection: PeerConnection | undefined): AddressEntry[] | undefined => (connection?.addresses !== undefined && connection.addresses.length > 0 ? connection.addresses : undefined);

/** Resolves the target of `run`: `--address`, else the pinned addresses, else the relay record. */
export const targetFor = async (ctx: CommandContext, peer: PeerToReach, connection: PeerConnection | undefined, warn: (line: string) => void): Promise<PeerTarget> =>
  await resolvePeerTarget(ctx.configDir, peer, { ...(ctx.args.address ? { address: ctx.args.address } : {}), pinned: pinnedOf(connection), now: epochSecondsOf(ctx), allowLocal: ctx.io.allowLoopbackPeers === true, warn });

export { pinnedOf };

// ---------------------------------------------------------------------------------------------------------------------
// machine peer connect

const TYPE_NOTE = 'ping-if-not-reachable-magic-packet';

const LABELS: Record<WakeTuningField, { label: string; flag: string; unit: string }> = {
  probeSeconds: { label: 'probe window', flag: '--wake-probe', unit: ' s' },
  waitSeconds: { label: 'total wait', flag: '--wake-wait', unit: ' s' },
  maxUnicast: { label: 'max unicast', flag: '--wake-max-unicast', unit: '' },
  maxBroadcast: { label: 'max broadcast', flag: '--wake-max-broadcast', unit: '' },
  connectTimeoutMs: { label: 'connect timeout', flag: '--wake-connect-timeout', unit: ' ms' },
  settleSeconds: { label: 'settle', flag: '--wake-settle', unit: ' s' },
  hedgeMs: { label: 'hedge', flag: '--wake-hedge', unit: ' ms' },
};

const valueText = (field: WakeTuningField, value: number | undefined): string => (value === undefined ? 'default' : `${value}${LABELS[field].unit}`);

const platformShell = (): Shell => resolveRunShell({ platform: process.platform }).shell;

/** The default shell of `machine run <name>`: set by `--shell`, or the platform of this machine. */
const shellLine = (name: string, shell: Shell | undefined): string =>
  `  ${'shell'.padEnd(16)}  ${shell === undefined ? `(default) ${platformShell()}, the platform of this machine: machine peer connect ${name} --shell <cmd|ps|bash|sh>` : `${shell} (machine run ${name} uses it unless --shell is given)`}`;

function showLines(name: string, uuid: string, file: string, connection: PeerConnection): string[] {
  const lines = [`${name} (${uuid})  ${file}`, `  ${'type'.padEnd(16)}  ${connection.type}`];
  const addresses = connection.addresses ?? [];
  lines.push(`  ${'addresses'.padEnd(16)}  ${addresses.length === 0 ? '(none pinned) the relay record is used' : `${addresses.map(describeAddress).join(', ')} (pinned: the relay record is not used)`}`);
  lines.push(shellLine(name, connection.shell));
  const wake = connection.wake;
  if (wake === undefined) {
    lines.push(`  ${'wake'.padEnd(16)}  not configured: machine peer connect ${name} --wake-mac <aa:bb:cc:dd:ee:ff>`);
    return lines;
  }
  lines.push(`  ${'wake mac'.padEnd(16)}  ${wake.mac}`);
  lines.push(`  ${'wake broadcast'.padEnd(16)}  ${wake.broadcast ?? '(default) the directed broadcast of the local network shared with the peer'}`);
  for (const field of WAKE_TUNING_FIELDS) {
    const set = wake[field];
    const effective = set ?? WAKE_TUNING_DEFAULTS[field];
    lines.push(`  ${LABELS[field].label.padEnd(16)}  ${effective}${LABELS[field].unit}${set === undefined ? ' (default)' : ''}  ${LABELS[field].flag}: ${WAKE_TUNING_LIMITS[field].meaning}`);
  }
  return lines;
}

function showDocument(name: string, uuid: string, connection: PeerConnection | undefined): Record<string, unknown> {
  const wake = connection?.wake;
  const effective = { ...WAKE_TUNING_DEFAULTS };
  const defaulted: WakeTuningField[] = [];
  for (const field of WAKE_TUNING_FIELDS) {
    const v = wake?.[field];
    if (v === undefined) {
      defaulted.push(field);
    } else {
      effective[field] = v;
    }
  }
  const shell = resolveRunShell({ peerDefault: connection?.shell, platform: process.platform });
  return { uuid, name, entry: connection ?? null, shell: { effective: shell.shell, source: shell.source }, effective, defaulted };
}

export async function runPeerConnect(ctx: CommandContext): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  const ref = rest[1];
  const detail = 'usage: machine peer connect <machine> [--shell cmd|ps|bash|sh | --no-shell] [--type direct|ping-if-not-reachable-magic-packet] [--address <host:port>]... [--wake-mac <mac>] [--wake-broadcast <ipv4>] [--wake-probe <s>] [--wake-wait <s>] [--wake-max-unicast <n>] [--wake-max-broadcast <n>] [--wake-connect-timeout <ms>] [--wake-settle <s>] [--wake-hedge <ms>] | machine peer connect <machine> --show | --remove';
  if (ref === undefined || rest.length > 2) {
    return usageFail(ctx, arityProblem('peer connect', ref === undefined ? '<machine> --show' : `${ref} --show`, ref === undefined ? 'a machine' : undefined, rest[2], detail));
  }

  const wakeFlags: Array<[WakeTuningField, string | undefined]> = [
    ['probeSeconds', args.wakeProbe],
    ['waitSeconds', args.wakeWait],
    ['maxUnicast', args.wakeMaxUnicast],
    ['maxBroadcast', args.wakeMaxBroadcast],
    ['connectTimeoutMs', args.wakeConnectTimeout],
    ['settleSeconds', args.wakeSettle],
    ['hedgeMs', args.wakeHedge],
  ];
  const settingFlags = [args.type, args.wakeMac, args.wakeBroadcast, args.shell, ...(args.noShell ? ['x'] : []), ...wakeFlags.map(([, v]) => v), ...(args.addressList.length > 0 ? ['x'] : [])].filter((v) => v !== undefined);
  if (args.shell !== undefined && args.noShell) {
    return usageFail(ctx, problem('--shell and --no-shell cannot be combined.', `machine peer connect ${ref} --shell <cmd|ps|bash|sh>`, '--shell sets the default shell of that peer, --no-shell forgets it'));
  }
  if (args.show && args.remove) {
    return usageFail(ctx, problem('--show and --remove cannot be combined.', `machine peer connect ${ref} --show`, '--show only reads, --remove deletes the settings of the peer'));
  }
  if ((args.show || args.remove) && settingFlags.length > 0) {
    return usageFail(ctx, problem(`${args.show ? '--show' : '--remove'} takes no setting.`, `machine peer connect ${ref} ${args.show ? '--show' : '--remove'}`, 'give the settings in one command, then `--show`'));
  }
  if (args.network !== undefined) {
    const badName = networkNameProblem(args.network);
    if (badName !== undefined) {
      return usageFail(ctx, problem(`--network: ${badName}`, `machine peer connect ${ref} --network <name> ...`, "a name is 1 to 24 of a-z 0-9 and single hyphens"));
    }
  }
  if (!args.show && !args.remove && settingFlags.length === 0) {
    return usageFail(ctx, problem('nothing to set.', `machine peer connect ${ref} --address <host:port>`, `${detail} (give --shell, --address, --type, --wake-mac or a timing flag: --wake-probe, --wake-wait, --wake-max-unicast, --wake-max-broadcast, --wake-connect-timeout, --wake-settle, --wake-hedge; or --show / --remove)`));
  }

  // The flags are validated before anything is read or written: a typo costs nothing.
  const given: { type?: ConnectionType; addresses?: AddressEntry[]; mac?: string; broadcast?: string; shell?: Shell; tuning: Partial<Record<WakeTuningField, number>> } = { tuning: {} };
  if (args.shell !== undefined) {
    if (!(SHELLS as readonly string[]).includes(args.shell)) {
      return usageFail(ctx, unknownShellProblem(args.shell, `machine peer connect ${ref}`));
    }
    given.shell = args.shell as Shell;
  }
  if (args.type !== undefined) {
    if (!(CONNECTION_TYPES as readonly string[]).includes(args.type)) {
      return usageFail(ctx, problem(`--type must be one of ${CONNECTION_TYPES.join(', ')}, got "${args.type}".`, `machine peer connect ${ref} --type ${CONNECTION_TYPES[0]}`));
    }
    given.type = args.type as ConnectionType;
  }
  if (args.addressList.length > 0) {
    if (args.addressList.length > MAX_ADDRESSES) {
      return usageFail(ctx, problem(`at most ${MAX_ADDRESSES} --address can be pinned, got ${args.addressList.length}.`, `machine peer connect ${ref} --address <host:port>`));
    }
    const parsed: AddressEntry[] = [];
    for (const text of args.addressList) {
      const entry = parseAddress(text);
      if (!entry) {
        return usageFail(ctx, invalidAddressProblem(text, `machine peer connect ${ref}`));
      }
      if (!parsed.some((p) => p.host === entry.host && p.port === entry.port)) {
        parsed.push(entry);
      }
    }
    given.addresses = parsed;
  }
  if (args.wakeMac !== undefined) {
    const mac = parseMac(args.wakeMac);
    if (!mac.ok) {
      return usageFail(ctx, problem(`--wake-mac: ${mac.message.replace(/\.?$/, '.')}`, `machine peer connect ${ref} --wake-mac aa:bb:cc:dd:ee:ff`));
    }
    given.mac = mac.mac;
  }
  if (args.wakeBroadcast !== undefined) {
    if (!isIPv4(args.wakeBroadcast)) {
      return usageFail(ctx, problem(`--wake-broadcast must be an IPv4 address, got "${args.wakeBroadcast}".`, `machine peer connect ${ref} --wake-broadcast 192.168.1.255`, 'the broadcast address of the LAN of the peer'));
    }
    given.broadcast = args.wakeBroadcast;
  }
  for (const [field, text] of wakeFlags) {
    if (text === undefined) {
      continue;
    }
    const checked = checkTuning(field, text);
    if (!checked.ok) {
      return usageFail(ctx, problem(`${LABELS[field].flag}: ${checked.message.replace(/\.?$/, '.')}`, `machine peer connect ${ref} --wake-mac <mac> ${LABELS[field].flag} <value>`));
    }
    given.tuning[field] = checked.value;
  }

  const trusted = resolveTrustedPeer(ctx, ref, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.connect);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  const { peer } = trusted;

  try {
    // --network selects the file (decision 198), else the active network's. A file that does not exist yet is created by a write, never by --show.
    const network = args.network ?? readActiveNetwork(configDir);
    const file = connectionsFileOf(configDir, network);
    const current = readConnections(configDir, args.network).peers[peer.peerId];
    if (args.show) {
      if (args.json) {
        emit(showDocument(peer.name, peer.peerId, current), '');
      } else if (current === undefined) {
        io.stdout(`${peer.name} (${peer.peerId}): no connection settings: direct, the address comes from the relay record. Pin an address or set up Wake-on-LAN with: machine peer connect ${peer.name} --address <host:port> --wake-mac <aa:bb:cc:dd:ee:ff>\n`);
      } else {
        io.stdout(`${showLines(peer.name, peer.peerId, file, current).join('\n')}\n`);
      }
      if (!args.json && args.network === undefined) {
        const hint = defaultNamingHint(configDir);
        if (hint !== undefined) {
          io.stderr(hint);
        }
      }
      return EXIT.ok;
    }
    if (args.remove) {
      const removed = removeConnection(configDir, peer.peerId, args.network);
      if (args.json) {
        emit({ removed, uuid: peer.peerId, name: peer.name }, '');
      } else {
        io.stdout(removed ? `[ok] "${peer.name}": connection settings removed (addresses come from the relay record again, no Wake-on-LAN)\n` : `[info] "${peer.name}" has no connection settings: nothing to remove\n`);
      }
      return EXIT.ok;
    }

    // ---- set ----
    if (args.noShell && current?.shell === undefined) {
      if (args.json) {
        emit({ saved: false, ...showDocument(peer.name, peer.peerId, current) }, '');
      } else {
        io.stdout(`[info] "${peer.name}" has no default shell: nothing to remove (\`machine run\` uses the platform of this machine, ${platformShell()}, or --shell)\n`);
      }
      return EXIT.ok;
    }
    const wakeKeys = Object.keys(given.tuning);
    const mac = given.mac ?? current?.wake?.mac;
    if (mac === undefined && (wakeKeys.length > 0 || given.broadcast !== undefined)) {
      const flag = given.broadcast !== undefined ? '--wake-broadcast' : LABELS[wakeKeys[0] as WakeTuningField].flag;
      const value = given.broadcast !== undefined ? given.broadcast : given.tuning[wakeKeys[0] as WakeTuningField];
      return usageFail(ctx, problem(`${flag} needs the MAC address of "${peer.name}", and none is configured.`, `machine peer connect ${peer.name} --wake-mac aa:bb:cc:dd:ee:ff ${flag} ${String(value)}`, 'give --wake-mac in the same command: the MAC is typed by you, never learned from the relay'));
    }
    let type = given.type ?? current?.type;
    let autoType = false;
    if (type === undefined || (current?.wake === undefined && given.mac !== undefined && given.type === undefined)) {
      type = given.mac !== undefined ? TYPE_NOTE : 'direct';
      autoType = given.mac !== undefined;
    }
    if (type === TYPE_NOTE && mac === undefined) {
      return usageFail(ctx, problem(`--type ${TYPE_NOTE} needs the MAC address of "${peer.name}".`, `machine peer connect ${peer.name} --type ${TYPE_NOTE} --wake-mac aa:bb:cc:dd:ee:ff`, 'the MAC is typed by you, never learned from the relay'));
    }

    const next: PeerConnection = { type: type as ConnectionType };
    const shell = args.noShell ? undefined : (given.shell ?? current?.shell);
    if (shell !== undefined) {
      next.shell = shell;
    }
    const addresses = given.addresses ?? current?.addresses;
    if (addresses !== undefined && addresses.length > 0) {
      next.addresses = addresses;
    }
    if (mac !== undefined) {
      const wake: WakeConfig = { mac };
      const broadcast = given.broadcast ?? current?.wake?.broadcast;
      if (broadcast !== undefined) {
        wake.broadcast = broadcast;
      }
      for (const field of WAKE_TUNING_FIELDS) {
        const v = given.tuning[field] ?? current?.wake?.[field];
        if (v !== undefined) {
          wake[field] = v;
        }
      }
      next.wake = wake;
      try {
        resolveTuning(Object.fromEntries(WAKE_TUNING_FIELDS.filter((f) => wake[f] !== undefined).map((f) => [f, wake[f]])));
      } catch (e) {
        return usageFail(ctx, problem((e as Error).message.replace(/\.?$/, '.'), `machine peer connect ${peer.name} --show`, 'the current wake settings are listed by --show; each timing has its own --wake-* flag'));
      }
    }

    if (autoType) {
      io.stderr(`[info] type set to ${TYPE_NOTE}: "${peer.name}" is woken when it cannot be reached (keep it off with --type direct)\n`);
    }
    // The names of what changed are said; the before and after go to the log (--verbose).
    const changed: string[] = [];
    const newNetwork = !existsSync(file);
    const saved = updateConnection(configDir, peer.peerId, () => next, args.network);
    if (newNetwork && args.network !== undefined && network !== DEFAULT_NETWORK) {
      io.stderr(`[info] network "${network}" created (${basename(file)})${network === readActiveNetwork(configDir) ? '' : `; it is not the active one: \`machine network use ${network}\` switches`}\n`);
    }
    if (current !== undefined) {
      const was = (value: string | undefined): string => value ?? 'none';
      const change = (label: string, before: string | undefined, after: string | undefined): void => {
        if (before === after) {
          return;
        }
        changed.push(label);
        ctx.out.detail(`${label}: ${was(before)} -> ${was(after)}`);
      };
      change('type', current.type, saved.type);
      change('shell', current.shell, saved.shell);
      change('addresses', current.addresses?.map(describeAddress).join(', '), saved.addresses?.map(describeAddress).join(', '));
      change('wake mac', current.wake?.mac, saved.wake?.mac);
      change('wake broadcast', current.wake?.broadcast, saved.wake?.broadcast);
      for (const field of WAKE_TUNING_FIELDS) change(LABELS[field].label, current.wake === undefined ? undefined : valueText(field, current.wake[field]), saved.wake === undefined ? undefined : valueText(field, saved.wake[field]));
    }
    if (args.json) {
      emit({ saved: true, ...showDocument(peer.name, peer.peerId, saved) }, '');
    } else {
      ctx.out.say(`[ok] "${peer.name}": connection settings saved${args.network !== undefined ? ` in network "${network}" (${file})` : ""} (${current === undefined ? `\`machine peer connect ${peer.name} --show\` lists them` : changed.length === 0 ? 'unchanged' : `changed: ${changed.join(', ')}`})`);
    }
    return EXIT.ok;
  } catch (e) {
    if (e instanceof ConnectionsError || e instanceof NotInitializedError) {
      return fail(getErrorMessage(e));
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// machine wake

/** Sends the wake now and waits for the peer to answer: 0 it answers, 1 it does not (or cannot be woken from here). */
export async function runWake(ctx: CommandContext): Promise<number> {
  const { rest, fail, emit } = ctx;
  const ref = rest[0];
  if (ref === undefined || rest.length > 1) {
    return usageFail(ctx, arityProblem('wake', ref === undefined ? '<machine>' : ref, ref === undefined ? 'a machine' : undefined, rest[1], 'usage: machine wake <machine> [--address <host:port>] [--json]'));
  }
  const trusted = resolveTrustedPeer(ctx, ref, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.wake);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  const { peer } = trusted;
  const read = connectionOf(ctx, peer);
  if (!read.ok) {
    return read.exit;
  }
  const { connection } = read;
  if (connection?.wake === undefined) {
    return fail(`no MAC address is configured for "${peer.name}": run \`machine peer connect ${peer.name} --wake-mac aa:bb:cc:dd:ee:ff\` once (the MAC is typed by you, never learned from the relay; \`ip link\` or \`ipconfig /all\` on that machine shows it)`);
  }
  const settings = settingsFromConfig(peer.name, connection.wake);
  if (!settings.ok) {
    return ctx.out.fail(settings.message, settings.fix, EXIT.failure);
  }
  const sinks = stderrSinks(ctx, true);
  try {
    const target = await targetFor(ctx, peer, connection, sinks.warn);
    const env = makeWakeEnv(ctx, trusted, { requestedBy: 'wake', sinks, pinned: pinnedOf(connection) });
    const result = await connectWithWake(env, target, settings.settings);
    result.connected.session.close();
    if (result.wake === undefined) {
      sinks.ok(`"${peer.name}" already answers on ${describeAddress(result.connected.address)}: no packet was sent`);
    }
    emit({ name: peer.name, uuid: peer.peerId, awake: true, address: describeAddress(result.connected.address), wake: result.wake ?? null }, '');
    await tellDaemonAwake(ctx, { uuid: peer.peerId, name: peer.name });
    return EXIT.ok;
  } catch (e) {
    if (e instanceof WakeError || e instanceof PeerAddressError || e instanceof WakeStateError || e instanceof WakeAuditError || e instanceof ConnectionsError) {
      return fail(getErrorMessage(e));
    }
    // A connection failure that waking cannot cure (not registered there, another key...): the original message says which.
    return fail((e as Error).message);
  }
}


// ---------------------------------------------------------------------------------------------------------------------
// machine wake-info

/** The checklist that prepares the target of a wake. Local files only: no connection, no packet, nothing written. */
export function runWakeInfo(ctx: CommandContext): number {
  const { args, rest, io, fail } = ctx;
  const ref = rest[0];
  if (args.json) {
    return usageFail(ctx, problem('--json does not apply to `machine wake-info`: it is a checklist for a person.', `machine wake-info ${ref ?? '<machine>'}`));
  }
  if (ref === undefined || rest.length > 1) {
    return usageFail(ctx, arityProblem('wake-info', ref === undefined ? '<machine>' : ref, ref === undefined ? 'a machine' : undefined, rest[1], 'usage: machine wake-info <machine>'));
  }
  const trusted = resolveTrustedPeer(ctx, ref, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.wake);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  const { peer } = trusted;
  const read = connectionOf(ctx, peer);
  if (!read.ok) {
    return read.exit;
  }
  try {
    const remembered = readPeerRecords(ctx.configDir)[peer.peerId]?.addresses ?? [];
    io.stdout(
      wakeInfoText({
        name: peer.name,
        uuid: peer.peerId,
        pinned: (read.connection?.addresses ?? []).map(describeAddress),
        remembered: remembered.map(describeAddress),
        mac: read.connection?.wake?.mac,
        ...(read.connection?.wake !== undefined ? { hedgeMs: read.connection.wake.hedgeMs ?? WAKE_TUNING_DEFAULTS.hedgeMs, hedgeIsDefault: read.connection.wake.hedgeMs === undefined } : {}),
      }),
    );
    return EXIT.ok;
  } catch (e) {
    if (e instanceof PeerAddressError) {
      return fail(getErrorMessage(e));
    }
    throw e;
  }
}
