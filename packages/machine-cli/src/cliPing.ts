import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { parseAddress, parsePingCount, resolveMachineRef } from '@wadeck-app/machine-core';
import { appVersion } from './version.js';
import { makeCommands } from './commands.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { readMachine } from './identity.js';
import { installRevocation, loadNetwork, recordRevocationSeen, revocationState, trustedRegistrations } from './network.js';
import { connectionOf, makeWakeEnv, pinnedOf, stderrSinks, wakeSettingsFor } from './cliWake.js';
import { connectToTarget, resolvePeerTarget } from './peerConnect.js';
import { connectWithWake, type WakeSummary } from './wakeConnect.js';
import { pingPeer, pingRelay, printRelayPing } from './ping.js';
import { createRelayClient } from './relayClient.js';
import { readRelayConfig } from './relayStore.js';
import { catchUpRevocations } from './revocationSync.js';
import { networkAliasMap } from './aliasesStore.js';
import { arityProblem, invalidAddressProblem, problem, usageFail } from './usageFail.js';

// `machine ping [<machine>] [--count <n>] [--address <host:port>] [--verbose] [--json]` (decision 61). Reads and connects only: no command is sent, no
// policy entry is needed, no right is widened, nothing is written to the audit log (see ping.ts).

/** A finished line goes where its marker says: failures and warnings on stderr, the rest on stdout (like every other command). */
const route = (ctx: CommandContext, text: string): void => {
  if (text.startsWith('[fail]') || text.startsWith('[warn]')) {
    ctx.io.stderr(`${text}\n`);
  } else {
    ctx.io.stdout(`${text}\n`);
  }
};

export async function runPingCommand(ctx: CommandContext): Promise<number> {
  const { args, rest, io, configDir, fail, emit } = ctx;
  const ref = rest[0];
  if (rest.length > 1) {
    return usageFail(ctx, arityProblem('ping', ref === undefined ? '' : ref, undefined, rest[1], 'usage: machine ping [<machine>] [--count <n>] [--address <host:port>] [--verbose] [--json]'));
  }
  const epochSeconds = (): number => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);

  // ---- machine ping: the path to the relay ----
  if (ref === undefined) {
    if (args.count !== undefined) {
      return usageFail(ctx, problem('--count only applies to `machine ping <machine>`.', `machine ping <machine> --count ${args.count}`, 'the relay form is one round of checks'));
    }
    if (args.address !== undefined) {
      return usageFail(ctx, problem('--address only applies to `machine ping <machine>`.', `machine ping <machine> --address ${args.address}`, 'it replaces the address the relay gives for that machine'));
    }
    if (args.wake || args.noWake) {
      return usageFail(ctx, problem(`${args.wake ? '--wake' : '--no-wake'} applies to \`machine ping <machine>\`.`, `machine ping <machine> ${args.wake ? '--wake' : '--no-wake'}`, 'the form without a machine only checks the path to the relay'));
    }
    const report = await pingRelay({
      now: epochSeconds,
      clock: () => performance.now(),
      readRelay: () => readRelayConfig(configDir),
      client: (config) => createRelayClient({ baseUrl: config.relayUrl, token: config.token }),
      self: () => {
        const m = readMachine(configDir);
        return { uuid: m.uuid, name: m.name, publicKey: m.identity.publicKey };
      },
      // The same check as the daemon client of every other command, but only the question: the daemon is never started by a ping.
      daemonRunning: () => createDaemonClient({ configDir, commands: makeCommands(configDir, appVersion) }).isRunning(),
    });
    // --json: the document is the output; the failure line stays on stderr.
    if (args.json) {
      emit({ ok: report.ok, checks: report.checks }, '');
      return report.ok ? EXIT.ok : ctx.out.fail(`ping: ${report.checks.filter((c) => c.status === 'fail').length} of ${report.checks.filter((c) => c.status !== 'info').length} checks failed`, 'read the failed checks in "checks" of the document, then run \`machine ping\` again', EXIT.failure);
    }
    return printRelayPing(report, ctx.out, io.stderr);
  }

  // ---- machine ping <machine>: the real channel to a peer ----
  const counted = parsePingCount(args.count);
  if (!counted.ok) {
    return usageFail(ctx, problem(counted.message.replace(/\.?$/, '.'), `machine ping ${ref} --count 4`));
  }
  if (args.address !== undefined && !parseAddress(args.address)) {
    return usageFail(ctx, invalidAddressProblem(args.address, `machine ping ${ref}`));
  }
  const self = readMachine(configDir);
  const network = loadNetwork(configDir, epochSeconds());
  const machines = [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()];
  const resolved = resolveMachineRef(ref, machines, networkAliasMap(configDir));
  if (!resolved.ok) {
    return fail(resolved.message, EXIT.reference);
  }
  if (resolved.uuid === self.uuid) {
    return fail('that is this machine: ping a peer, or run `machine ping` alone to check this machine\'s path to the relay', EXIT.failure);
  }
  const peer = network.directory.find(resolved.uuid);
  if (!peer) {
    return fail(`"${ref}" is not a trusted peer: see \`machine status\` for what was left out and why`, EXIT.failure);
  }
  const registered = trustedRegistrations(configDir, epochSeconds()).find((r) => r.body.uuid === peer.peerId);
  // How this machine reaches the peer (decision 62): pinned addresses, and whether a peer that cannot be reached is woken (the type, --wake, --no-wake).
  const read = connectionOf(ctx, peer);
  if (!read.ok) {
    return read.exit;
  }
  const wakeSettings = wakeSettingsFor(ctx, peer, read.connection);
  if (!wakeSettings.ok) {
    return ctx.out.fail(wakeSettings.message, wakeSettings.fix, EXIT.usage);
  }
  // One wake per ping: the rounds after a wake (answered or not) connect directly, so a count of 10 never means ten wakes.
  let wakeAllowed = wakeSettings.settings !== undefined;
  let wakeSummary: WakeSummary | undefined;
  const sinks = stderrSinks(ctx, true);

  const sleep = io.timing?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const report = await pingPeer({
    name: peer.name,
    uuid: peer.peerId,
    ...(registered ? { registration: { serial: registered.body.serial, adminKeyId: registered.body.adminKeyId, validTo: registered.body.validTo } } : {}),
    count: counted.count,
    now: epochSeconds,
    clock: () => performance.now(),
    sleep: (ms) => sleep(ms),
    // The relay is asked, or --address used, by the very code `machine run` uses. The warnings of the resolution are printed by pingPeer.
    resolveTarget: () => resolvePeerTarget(configDir, peer, { ...(args.address ? { address: args.address } : {}), pinned: pinnedOf(read.connection), now: epochSeconds(), allowLocal: io.allowLoopbackPeers === true, warn: () => undefined, info: ctx.out.detail }),
    connect: async (target, onAttempt) => {
      if (!wakeAllowed) {
        return await connectToTarget(self.identity, peer, target, onAttempt, undefined, io.wake?.simulateFailure);
      }
      const env = makeWakeEnv(ctx, { self, peer }, { requestedBy: 'ping', sinks, pinned: pinnedOf(read.connection), onAttempt });
      try {
        const result = await connectWithWake(env, target, wakeSettings.settings);
        if (result.wake) {
          wakeAllowed = false;
          wakeSummary = result.wake;
        }
        return result.connected;
      } catch (e) {
        // A wake that was tried (or refused) is not tried again by the next round.
        wakeAllowed = false;
        throw e;
      }
    },
    // The same revocation hello as before a `run`: the one authenticated request of the protocol that carries no command.
    catchUp: (session) =>
      catchUpRevocations(session, {
        state: () => revocationState(configDir),
        install: (signed) => installRevocation(configDir, signed, { now: epochSeconds() }),
        seen: (peerUuid, announced) => recordRevocationSeen(configDir, peerUuid, announced, epochSeconds(), (warning) => io.stderr(`[warn] ${warning}\n`)),
        peerId: peer.peerId,
        peerLabel: peer.name,
        peerTrusted: () => loadNetwork(configDir, epochSeconds()).directory.find(peer.peerId) !== undefined,
      }),
    verbose: args.verbose === true,
    say: (text) => {
      if (!args.json) {
        route(ctx, text);
      }
    },
    fail: (text) => {
      if (!args.json) {
        io.stderr(`${text}\n`);
      }
    },
    warn: (text) => {
      if (!args.json) {
        io.stderr(`[warn] ${text}\n`);
      }
    },
  });
  if (wakeSummary) {
    report.wake = wakeSummary;
  }
  if (args.json) {
    emit(report, '');
    if (!report.ok) {
      io.stderr(`[fail] ping: "${peer.name}" did not answer every round: see "rounds" and "error" in the JSON document\n`);
    }
  }
  return report.ok ? EXIT.ok : EXIT.failure;
}
