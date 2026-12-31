import { ConnectionsError, readConnections } from './connectionsStore.js';
import { connectWithWake, WakeError } from './wakeConnect.js';
import { makeWakeEnv, pinnedOf, stderrSinks, targetFor, wakeSettingsFor } from './cliWake.js';
import type { CommandContext } from './cliTypes.js';
import type { DirectDeliveryDeps } from './directDelivery.js';
import { readMachine } from './identity.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// Wake-on-LAN for the DELIVERY of a signed document (MACH-155, decision 62 extended): `machine admin allow`, `share-key`, `revoke`, ... hand the document to a
// sleeping target over the direct channel; with a wake setup (the same rules, settings and `--wake` / `--no-wake` as `machine run`) the target is woken first and the
// direct channel is tried again once it answers. When it still does not answer, the document goes to the relay inbox as before and the person is told it was only LEFT there.
// The daemon's page deliveries do not use this: only a command line registers it (cli.ts), for the length of one command. The page wakes before its policy read (MACH-260).

export type DeliveryWake = NonNullable<DirectDeliveryDeps['wake']>;

let current: DeliveryWake | undefined;

/** Registered by cli.ts for the length of one command line (undefined: no wake). */
export function useDeliveryWake(wake: DeliveryWake | undefined): void {
  current = wake;
}

/** What a CLI call site passes to `directDeliveryFor`: undefined for the daemon, the page and the tests that do not wake. */
export const currentDeliveryWake = (): DeliveryWake | undefined => current;

/** The wake of one command: the flags and the `connections.json` of THIS machine decide, per peer. Never throws: a wake that cannot be tried is a rejection that names the fix. */
export function deliveryWakeFor(ctx: CommandContext): DeliveryWake {
  return (peer) => {
    let connection;
    try {
      connection = readConnections(ctx.configDir).peers[peer.peerId];
    } catch (e) {
      if (e instanceof ConnectionsError) {
        return () => Promise.reject(e);
      }
      throw e;
    }
    const settings = wakeSettingsFor(ctx, peer, connection);
    const sinks = stderrSinks(ctx);
    if (!settings.ok) {
      // Said on the screen: the cause alone would only reach the command log, and the person asked for (or configured) a wake.
      return () => {
        ctx.out.warn(settings.message, settings.fix);
        return Promise.reject(new Error(`${settings.message} Fix: ${settings.fix}`));
      };
    }
    if (settings.settings === undefined) {
      return undefined;
    }
    const wake = settings.settings;
    return async () => {
      const env = makeWakeEnv(ctx, { self: readMachine(ctx.configDir), peer }, { requestedBy: 'deliver', sinks, pinned: pinnedOf(connection) });
      const target = await targetFor(ctx, peer, connection, sinks.warn);
      try {
        return (await connectWithWake(env, target, wake)).connected.session;
      } catch (e) {
        // The cause goes to the relay-inbox fallback (command log); the person sees why the wake did not work, once per target.
        if (e instanceof WakeError) {
          sinks.warn(getErrorMessage(e));
        }
        throw e;
      }
    };
  };
}
