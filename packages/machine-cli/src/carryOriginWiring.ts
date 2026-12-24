import { createCarryFanOut, type CarryFanOut } from './carryOrigin.js';
import { putToCarrier } from './carrySync.js';
import { readMachine } from './identity.js';
import { installRevocation, loadNetwork, recordRevocationSeen, revocationState } from './network.js';
import { makeCarryConnect } from './noticeWiring.js';

// The real origin fan-out of a configuration directory (carriers.md WP-11): the trusted peers of this machine are the candidate carriers, one `carry-put` per carrier over the
// path of `machine run` (pinned addresses, signed record, mutual TLS, 4 s bound), never a wake (D-C18). Nothing is read until the first document is handed over: a
// machine without identity says so then (the caller turns it into a warning), instead of failing the command that asked.

export interface CarryFanOutOptions {
  now?: () => number;
  /** Tests only: let a record point to loopback. */
  allowLocal?: boolean;
}

export function carryFanOutFor(configDir: string, options: CarryFanOutOptions = {}): CarryFanOut {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  let inner: CarryFanOut | undefined;
  const build = (): CarryFanOut => {
    const self = readMachine(configDir);
    const connect = makeCarryConnect(configDir, self, now, options.allowLocal === true);
    const directory = () => loadNetwork(configDir, now()).directory;
    const sync = {
      self,
      peerOf: (uuid: string) => {
        const p = directory().find(uuid);
        return p === undefined ? undefined : { peerId: p.peerId, name: p.name, identityPublicKey: p.identityPublicKey, pairSecret: p.pairSecret };
      },
      connect,
      // The same revocation hello as before a `run`: a carrier refuses a frame before it.
      revocation: {
        state: () => revocationState(configDir),
        install: (signed: Parameters<typeof installRevocation>[1]) => installRevocation(configDir, signed, { now: now() }),
        seen: (peerUuid: string, announced: { version: number; digest: string }) => recordRevocationSeen(configDir, peerUuid, announced, now(), () => undefined),
      },
      peerTrusted: (uuid: string) => directory().find(uuid) !== undefined,
    };
    return createCarryFanOut({
      configDir,
      origin: self.uuid,
      now,
      peers: () => directory().machines().filter((m) => m.uuid !== self.uuid).map((m) => ({ uuid: m.uuid, name: m.name })),
      isRevoked: (uuid) => directory().find(uuid) === undefined,
      putTo: (peer, document) => putToCarrier(sync, peer.uuid, document),
      log: () => undefined,
    });
  };
  return {
    handOver: (input) => {
      inner ??= build();
      return inner.handOver(input);
    },
  };
}
