import { buildPolicyOp, OP_DEFAULT_WINDOW_SECONDS, POLICY_OP_LEVEL, restrictionItems, signPolicyOp, type OpItem, type RestrictionRequest,type SignedPolicyOp } from '@wadeck-app/machine-core';
import type { Prompt } from './admin.js';
import { adminRelayAccess, adminMachineUuid, distributePolicyOp, formatForCli } from './distribute.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { directDeliveryFor } from './directDelivery.js';
import type { SessionRunner } from './editBase.js';
import { clockText, relativeText } from './humanTime.js';
import { recordOp } from './opOutbox.js';
import { ensureOpsCapability } from './opsCapabilityProbe.js';
import { exportMachineInfo } from './network.js';
import { noteOpsLevel } from './opsCapabilityStore.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';

// A restriction (`admin allow --remove`, `admin block`) to a target known to hold ops (policy-deltas-candidate.md section 1, hybrid, user decision): ONE signed op, with no read
// of the target and no base version. Everything this cannot do goes back to the caller as `whole-policy` with the reason said (never silently): the caller then builds the
// whole policy on a read, as it always did. Nothing here widens rights.

export interface RestrictionOpInput {
  reference: string;
  target: { uuid: string; name: string };
  adminKeyId: string;
  /** `remove` or `block`; the shell of a block is already chosen. */
  request: RestrictionRequest;
  /** The sentence that says why this invocation cannot be an op (an option an op does not carry), or undefined. */
  unsupported?: string | undefined;
  /** The verb of the question: `Remove` or `Block`. */
  verb: 'Remove' | 'Block';
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  warn?: ((text: string) => void) | undefined;
  detail?: ((text: string) => void) | undefined;
  /** Epoch seconds. */
  now: () => number;
  client?: RelayClient | undefined;
  withSession: SessionRunner | undefined;
  /** Tests only: replaces the delivery of the signed op. */
  distributeOp?: typeof distributePolicyOp | undefined;
  /**
   * A removal whose entries were named from a READ of the target (`--index`, a command alias) on a target that takes allow writes (MACH-381): the items are given, the
   * key is already unlocked, and no capability is asked (the caller established it). A whole policy cannot remove a written command, so there is no fallback here.
   */
  read?: { items: OpItem[]; pair: Awaited<ReturnType<typeof unlockAdminKeyRetry>> } | undefined;
}

export type RestrictionOpOutcome =
  | {
      kind: 'signed-op';
      uuid: string;
      name: string;
      opId: string;
      delivery: 'inbox' | 'direct' | 'offline';
      failed: boolean;
      out: string;
    }
  | { kind: 'whole-policy'; /** The connection error of a target that could not be reached: the whole-policy path does not try again. */ unreachable?: string };

const itemLines = (request: RestrictionRequest, items: Array<{ shell: string; text: string }>): string[] =>
  request.kind === 'block'
    ? items.map((i) => `+ block ${i.shell}  ${JSON.stringify(i.text)}`)
    : request.shell === undefined
      ? [`- remove ${JSON.stringify(request.command)} (every shell)`]
      : items.map((i) => `- remove ${i.shell}  ${JSON.stringify(i.text)}`);

export async function tryRestrictionOp(configDir: string, o: RestrictionOpInput): Promise<RestrictionOpOutcome> {
  const { target } = o;
  const whole = (why: string, extra: { unreachable?: string } = {}): RestrictionOpOutcome => {
    o.say(`[info] ${why}: this change goes as a whole policy, built on a read of "${target.name}"\n`);
    return { kind: 'whole-policy', ...extra };
  };
  let items: OpItem[];
  if (o.read !== undefined) {
    items = o.read.items;
  } else {
    if (o.unsupported !== undefined) {
      return whole(o.unsupported);
    }
    if (o.withSession === undefined) {
      return whole('no way to reach the machine was given to this command');
    }
    const built = restrictionItems(o.request);
    // A text that is wrong whatever the target says is reported by the whole-policy path with its own words (the same refusal as before).
    if (!built.ok) {
      return built.reason === 'invalid' ? { kind: 'whole-policy' } : whole(built.message);
    }

    const capability = await ensureOpsCapability(configDir, { target, withSession: o.withSession, now: o.now() });
    if (capability.kind === 'unreachable') {
      return { kind: 'whole-policy', unreachable: capability.error };
    }
    if (capability.kind === 'not-capable') {
      // A build that predates restrictions is the normal case of a network being updated: the whole policy goes as it always did, the fact is for the command log (decision 62).
      if (capability.reason === 'peer-too-old') {
        o.detail?.(`${target.name} does not know restrictions (older build): this change goes as a whole policy. ${capability.message}`);
        return { kind: 'whole-policy' };
      }
      return whole(capability.message);
    }
    items = built.items;
  }

  const at = o.now();
  const body = buildPolicyOp({ target: target.uuid, adminKeyId: o.adminKeyId, signer: exportMachineInfo(configDir).uuid, now: at, items });
  o.say(`${(o.read !== undefined ? items.map((i) => `- remove ${i.shell}  ${JSON.stringify(i.text)}`) : itemLines(o.request, items)).join('\n')}\n`);
  const signedHow = o.read !== undefined ? `sent as a restriction, not as a whole policy: ${target.name} takes allows signed without a read, and a whole policy does not remove those` : `signed WITHOUT reading ${target.name}`;
  o.say(
    `[info] ${signedHow}: it is applied as soon as ${target.name} receives it, valid until ${clockText(body.notAfter, at)} (${relativeText(body.notAfter, at)}); after that a new one is signed. \`machine admin policy ops ${target.name}\` shows what ${target.name} reports\n`,
  );
  if (o.request.kind === 'remove' && o.read === undefined) {
    o.say(`[info] nothing was read: the entry is matched by its text on ${target.name} (an equivalent text, as an alias expands to, is matched too); if ${target.name} holds none, the restriction is kept and has no effect now\n`);
  }
  o.detail?.(`restriction op ${body.id} for "${target.name}" (${target.uuid}): ${items.length} item(s), window ${OP_DEFAULT_WINDOW_SECONDS / 86_400} days, level ${POLICY_OP_LEVEL}`);

  let answer: string;
  try {
    answer = await o.ask(`${o.verb} this on "${target.name}": sign a restriction${o.read !== undefined ? '' : ` WITHOUT reading ${target.name}`} (valid ${OP_DEFAULT_WINDOW_SECONDS / 86_400} days) and send it? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new Error(`no terminal to confirm the restriction: run \`machine admin ${o.request.kind === 'block' ? 'block' : 'allow'} ${o.reference} ...\` in a terminal window. Nothing was signed`);
  }
  if (!/^\s*(y|yes)\s*$/i.test(answer)) {
    throw new Error('not confirmed: the restriction was not confirmed. Nothing was signed or sent');
  }

  const pair = o.read?.pair ?? (await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say)));
  o.say('Signing...\n');
  const signed: SignedPolicyOp = signPolicyOp(body, pair.privateKeyPkcs8);
  // Written BEFORE the delivery: `machine admin policy ops` asks the target about it and sends it again when the target does not know it.
  recordOp(configDir, signed);

  const access = adminRelayAccess(configDir, o.client);
  const deliver = o.distributeOp ?? distributePolicyOp;
  const report = await deliver(signed, {
    client: access.client,
    adminPrivateKeyPkcs8: pair.privateKeyPkcs8,
    adminUuid: adminMachineUuid(configDir),
    now: o.now,
    configDir,
    direct: directDeliveryFor(configDir, { now: o.now, wake: currentDeliveryWake() }),
  });
  const retry = `machine admin policy ops ${target.name} --resend`;
  const formatted = formatForCli(report, 'the restriction', retry, { configDir, detail: o.detail });
  let out = formatted.out;
  let err = formatted.err;
  const direct = (report.direct ?? []).some((d) => d.kind === 'policy-op');
  const delivery: 'inbox' | 'direct' | 'offline' = direct ? 'direct' : (report.offline ?? []).some((x) => x.kind === 'policy-op') && !formatted.failed ? 'offline' : 'inbox';
  if (direct) {
    out += `[ok] ${target.name} acknowledged the restriction\n`;
    // An acknowledged op proves the target admits ops (decision 49: positive knowledge, learned from an admitted op).
    try {
      noteOpsLevel(configDir, { target: target.uuid, level: POLICY_OP_LEVEL, source: 'admitted', now: o.now() });
    } catch (e) {
      err += `[warn] what ${target.name} supports could not be remembered: ${(e as Error).message}\n`;
    }
  } else if (!formatted.failed) {
    out += `[warn] the restriction is NOT in force on "${target.name}" yet: it applies when ${target.name} receives it (until ${clockText(body.notAfter, o.now())}); \`machine admin policy ops ${target.name}\` shows where it stands\n`;
  }
  o.say(out);
  if (err !== '') {
    (o.warn ?? o.say)(err);
  }
  return { kind: 'signed-op', uuid: target.uuid, name: target.name, opId: body.id, delivery, failed: formatted.failed, out: out + err };
}
