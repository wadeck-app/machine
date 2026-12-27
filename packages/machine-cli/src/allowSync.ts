import { packAllowView } from './allowCache.js';
import { APP_MESSAGE_MAX_PAYLOAD_BYTES, allowViewFor, type PolicyBody } from '@wadeck-app/machine-core';

// D-LOG-14, sender side: tells every registered peer what THIS machine allows it (topic `allow-sync`, one message per peer through the app-message outbox, so it is
// reliable until acknowledged). Called when a policy or a registration is installed, and once at daemon start so a new or late machine catches up. The peer keeps the
// newest `version` only, so a repeat is harmless. Failures are logged with the fix, never thrown: the allow list itself is unaffected.

export interface AllowSyncDeps {
  selfName: string;
  policy: () => PolicyBody | undefined;
  /** The other registered machines (revoked ones are not in the directory). */
  peers: () => ReadonlyArray<{ uuid: string; name: string }>;
  send: (to: string, payload: Uint8Array) => Promise<unknown>;
  log: (line: string) => void;
}

export async function syncAllowViews(d: AllowSyncDeps): Promise<void> {
  const policy = d.policy();
  if (policy === undefined) {
    return;
  }
  for (const peer of d.peers()) {
    const payload = packAllowView(allowViewFor(policy, peer.uuid));
    if (payload.length > APP_MESSAGE_MAX_PAYLOAD_BYTES) {
      d.log(`[warn] allow-sync: the view for ${peer.name} is ${payload.length} bytes, above the ${APP_MESSAGE_MAX_PAYLOAD_BYTES} bytes of an app message: it was not sent, so ${peer.name} cannot predict what ${d.selfName} allows it (machine distribute treats ${d.selfName} as unknown there). Fix: shorten the list that applies to ${peer.name} on ${d.selfName} (machine allowed ${d.selfName})`);
      continue;
    }
    try {
      await d.send(peer.uuid, payload);
    } catch (e) {
      d.log(`[warn] allow-sync: could not queue the view for ${peer.name} (${(e as Error).message}). Fix: check the machine is still registered here (machine list); the view is sent again at the next policy change or daemon start`);
    }
  }
}
