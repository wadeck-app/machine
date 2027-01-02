import { entryExpansion, entryText, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { readAdminPin } from './admin.js';
import { readVerifiedBase, type SessionRunner } from './editBase.js';
import { NotInitializedError } from './errors.js';
import { heldByWrite, keptByWrites } from './heldByWrites.js';
import { exportMachineInfo, loadNetwork } from './network.js';
import { readPolicyRecord } from './policyRecord.js';

// MACH-382: `admin sign-policy` signs a whole policy, and a command allowed by a signed write is applied on top of it. A draft that drops such a command is refused
// before the signature: the target itself says which ones they are. What cannot be checked is said, never assumed.

export interface DroppedCheckInput {
  /** The unlocked admin key: it signs the read of the target. */
  privateKeyPkcs8: Uint8Array;
  withSession: (targetUuid: string) => SessionRunner;
  warn: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
}

/** Throws when `body` drops an entry that would stay allowed on the target. */
export async function checkDroppedEntries(configDir: string, body: PolicyBody, o: DroppedCheckInput): Promise<void> {
  let self: { uuid: string; name: string };
  try {
    self = exportMachineInfo(configDir);
  } catch (e) {
    // No identity on this machine: it signs no write and holds none (file mode).
    if (e instanceof NotInitializedError) {
      return;
    }
    throw e;
  }
  const toSelf = body.target === self.uuid;
  const network = loadNetwork(configDir, o.now());
  const name = network.directory.machines().find((m) => m.uuid === body.target)?.name ?? (toSelf ? self.name : body.target);
  const pin = readAdminPin(configDir);
  let previous: PolicyBody | undefined;
  try {
    previous = toSelf ? (network.policy ?? undefined) : readPolicyRecord(configDir, body.target, pin.adminPublicKey)?.body;
  } catch (e) {
    o.warn(`[warn] the policy on record for ${name} could not be read (${(e as Error).message}): what this draft removes cannot be checked, and a whole policy does not remove allows signed without a read`);
    return;
  }
  const expansion = (e: PolicyEntry, policy: PolicyBody): string => entryExpansion(e, policy.aliases ?? [])?.text ?? entryText(e);
  const dropped = (entries: readonly PolicyEntry[], of: PolicyBody): PolicyEntry[] => entries.filter((d) => !body.defaults.some((e) => e.shell === d.shell && expansion(e, body) === expansion(d, of)));
  const removed = previous === undefined ? [] : dropped(previous.defaults, previous);
  // Nothing known to be dropped: no read (it may have to wake the target).
  if (previous === undefined || removed.length === 0) {
    return;
  }
  const byText = (entries: readonly PolicyEntry[]): string => entries.map((e) => `\`${heldByWrite(name, e).removeWith}\``).join(', ');
  const refuse = (kept: readonly PolicyEntry[], where: string): void => {
    if (kept.length > 0) {
      throw new Error(`this draft does not remove ${kept.map((e) => JSON.stringify(entryText(e))).join(', ')} from "${name}": it was allowed without a read, and that stays on top of any whole policy. Nothing was signed. ${where} ${byText(kept)}, then sign the draft again`);
    }
  };
  if (toSelf) {
    const held = keptByWrites(configDir, previous, o.now()).map((at) => (previous as PolicyBody).defaults[at] as PolicyEntry);
    refuse(dropped(held, previous), 'On another admin machine run');
    return;
  }
  const fetched = await readVerifiedBase(configDir, { pin, target: { uuid: body.target, name } }, { withSession: o.withSession(body.target), key: o.privateKeyPkcs8, now: o.now });
  if (fetched.ok && fetched.kept !== undefined) {
    if (fetched.base !== undefined) {
      refuse(dropped(fetched.kept, fetched.base.body), 'Run');
    }
    return;
  }
  const why = fetched.ok ? `${name} runs a build that does not say` : `${name} could not be read: ${fetched.cause}`;
  o.warn(`[warn] it is not known whether ${name} got what this draft removes from an allow signed without a read (${why}): a whole policy does not remove those. To be sure, run ${byText(removed)}`);
}
