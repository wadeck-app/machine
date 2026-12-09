import { RelayError, type RelayClient } from './relayClient.js';

// What a relay-free machine hands to code written for a relay (documents to deliver, deletions): every call fails at once with a message that names the cause and the fix. Never
// a silent success: a document that could not be delivered must be reported (P-2), and `put` records it as a failure with its retry command, without stopping the other machines.

const noRelayClients = new WeakSet<object>();

/** True for a client made by `noRelayClient`: the caller then skips what only a relay can do (removing a record) instead of reporting a failure. */
export const isNoRelayClient = (client: RelayClient): boolean => noRelayClients.has(client);

export function noRelayClient(): RelayClient {
  const refuse = (): Promise<never> =>
    Promise.reject(
      new RelayError({
        status: 400,
        code: 'no_relay',
        message: 'no relay is configured on this machine, and the machine could not be reached directly: the document was not delivered. It is sealed to its addressee and safe to send again: run the same command when that machine is online (`machine admin distribute <machine>`), or configure a relay (`machine join <relay>`)',
      }),
    );
  const client = new Proxy({} as RelayClient, {
    get: (_target, property) => (typeof property === 'string' ? refuse : undefined),
  });
  noRelayClients.add(client);
  return client;
}
