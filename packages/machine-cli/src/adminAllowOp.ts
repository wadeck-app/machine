import { buildPolicyOp, entryText, signPolicyOp, OP_DEFAULT_WINDOW_SECONDS, POLICY_OP_LEVEL, type OpItem, type PolicyEntry, type SignedPolicyOp } from '@wadeck-app/machine-core';
import type { Prompt } from './admin.js';
import { adminRelayAccess, adminMachineUuid, distributePolicyOp, formatForCli } from './distribute.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { directDeliveryFor } from './directDelivery.js';
import type { SessionRunner } from './editBase.js';
import { clockText, relativeText } from './humanTime.js';
import { recordOp } from './opOutbox.js';
import { ensureWritesCapability } from './opsCapabilityProbe.js';
import { exportMachineInfo } from './network.js';
import { noteOpsLevel } from './opsCapabilityStore.js';
import { confirmYes, ConfirmRefusedError } from './confirmYes.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';
import { entryLine, expansionLines, inputSummary, typedSummary } from './allowText.js';
import { refuseUnsafePathTokens, unsafeTypedWarnings } from './allowSafety.js';

// `machine admin allow <machine> -- <command>` to a target KNOWN to take allows (MACH-239, convergent-policy-model.md 13, D-237-1): ONE signed format 2 op, with NO
// read of the target and no base version. The command is stamped with the date of signing; on the machine the latest write on a command wins, whatever the order of
// arrival. Everything this cannot do goes back to the caller as `whole-policy`, with the cause and the fix SAID on the screen (never a silent fallback): the caller then
// builds the whole policy on a read, as it always did. Signing needs the admin passphrase: this widens rights (hard rule 4).

export interface AllowOpInput {
  reference: string;
  target: { uuid: string; name: string };
  adminKeyId: string;
  /** The entry as built from the command line and the lifetime flags (alias-free: an alias text never gets here). */
  entry: PolicyEntry | undefined;
  /** The sentence that says why this invocation cannot be an op (an option an op does not carry), or undefined. */
  unsupported?: string | undefined;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  warn?: ((text: string) => void) | undefined;
  detail?: ((text: string) => void) | undefined;
  /** The `--stdin` families that the format added to what was typed (shown with the summary of the input). */
  inputAdded?: readonly string[] | undefined;
  /** Epoch seconds. */
  now: () => number;
  client?: RelayClient | undefined;
  withSession: SessionRunner | undefined;
  /** Tests only: replaces the delivery of the signed op. */
  distributeOp?: typeof distributePolicyOp | undefined;
}

export type AllowOpOutcome =
  | { kind: 'signed-op'; uuid: string; name: string; opId: string; delivery: 'inbox' | 'direct' | 'offline'; failed: boolean; out: string }
  | { kind: 'whole-policy'; /** The connection error of a target that could not be reached: the whole-policy path does not try again. */ unreachable?: string };

/** The item of an allow: the entry as the target will hold it (the shell, the text or the template, the limits, the input). */
export function allowItemOf(entry: PolicyEntry): OpItem {
  const text = entryText(entry);
  return { list: 'defaults', shell: entry.shell, text, action: 'put', expanded: text, ...(entry.limits === undefined ? {} : { limits: entry.limits }), ...(entry.input === undefined ? {} : { input: entry.input }) };
}

export async function tryAllowOp(configDir: string, o: AllowOpInput): Promise<AllowOpOutcome> {
  const { target } = o;
  const whole = (why: string, extra: { unreachable?: string } = {}): AllowOpOutcome => {
    o.say(`[info] ${why}: this change goes as a whole policy, built on a read of "${target.name}"\n`);
    return { kind: 'whole-policy', ...extra };
  };
  if (o.unsupported !== undefined || o.entry === undefined) {
    return whole(o.unsupported ?? 'the text cannot be signed without reading the machine');
  }
  if (o.withSession === undefined) {
    return whole('no way to reach the machine was given to this command');
  }

  const capability = await ensureWritesCapability(configDir, { target, withSession: o.withSession, now: o.now() });
  if (capability.kind === 'unreachable') {
    return { kind: 'whole-policy', unreachable: capability.error };
  }
  if (capability.kind === 'not-capable') {
    // A build that predates ops is the normal case of a network being updated (decision 62, as for restrictions): the whole policy goes as it always did and the advice is for the command log.
    if (capability.reason === 'peer-too-old') {
      o.detail?.(`${capability.message}`);
      return { kind: 'whole-policy' };
    }
    return whole(capability.message);
  }

  // Everything the person must see before the question, as for a whole policy (the typed summary, the unsafe cases, the input), shown BEFORE the passphrase.
  const entry = o.entry;
  refuseUnsafePathTokens(entry, []);
  const at = o.now();
  const body = buildPolicyOp({ target: target.uuid, adminKeyId: o.adminKeyId, signer: exportMachineInfo(configDir).uuid, now: at, items: [allowItemOf(entry)] });
  const expansion = expansionLines(entry, [], '    ');
  o.say(`+ ${entryLine(entry, at)}\n${expansion.length > 0 ? `${expansion.join('\n')}\n` : ''}`);
  const summary = typedSummary(entry, at, []);
  if (summary.length > 0) {
    o.say(`${summary.join('\n')}\n\n`);
  }
  for (const warning of unsafeTypedWarnings(entry, [])) o.say(warning);
  if (entry.input !== undefined) {
    o.say(`${inputSummary(entry.input, o.inputAdded ?? []).join('\n')}\n\n`);
  }
  o.say(
    `[info] signed WITHOUT reading ${target.name}: it is applied as soon as ${target.name} receives it, dated now (the latest write on a command wins, whatever the order of arrival), valid for delivery until ${clockText(body.notAfter, at)} (${relativeText(body.notAfter, at)}). \`machine admin policy ops ${target.name}\` shows what ${target.name} reports\n`,
  );
  o.detail?.(`allow op ${body.id} for "${target.name}" (${target.uuid}): 1 item, window ${OP_DEFAULT_WINDOW_SECONDS / 86_400} days, format ${body.v}`);

  let confirmed: boolean;
  try {
    confirmed = await confirmYes(o.ask, `Allow this on "${target.name}": sign it WITHOUT reading ${target.name} (valid ${OP_DEFAULT_WINDOW_SECONDS / 86_400} days for delivery) and send it? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError || e instanceof ConfirmRefusedError) {
      throw e;
    }
    throw new Error(`no terminal to confirm the allow: run \`machine admin allow ${o.reference} ...\` in a terminal window. Nothing was signed`);
  }
  if (!confirmed) {
    throw new Error('not confirmed: the allow was not confirmed. Nothing was signed or sent');
  }

  const pair = await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say));
  o.say('Signing...\n');
  const signed: SignedPolicyOp = signPolicyOp(body, pair.privateKeyPkcs8, { allowWrites: true });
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
  const formatted = formatForCli(report, 'the allow', retry, { configDir, detail: o.detail });
  let out = formatted.out;
  let err = formatted.err;
  const direct = (report.direct ?? []).some((d) => d.kind === 'policy-op');
  const delivery: 'inbox' | 'direct' | 'offline' = direct ? 'direct' : (report.offline ?? []).some((x) => x.kind === 'policy-op') && !formatted.failed ? 'offline' : 'inbox';
  if (direct) {
    out += `[ok] ${target.name} acknowledged the allow\n`;
    // An acknowledged format 2 op proves the target takes allow writes (positive knowledge, learned from an admitted op).
    try {
      noteOpsLevel(configDir, { target: target.uuid, level: POLICY_OP_LEVEL, source: 'admitted', now: o.now(), writes: true });
    } catch (e) {
      err += `[warn] what ${target.name} supports could not be remembered: ${(e as Error).message}\n`;
    }
  } else if (!formatted.failed) {
    out += `[warn] the allow is NOT in force on "${target.name}" yet: it applies when ${target.name} receives it (until ${clockText(body.notAfter, o.now())}); \`machine admin policy ops ${target.name}\` shows where it stands\n`;
  }
  o.say(out);
  if (err !== '') {
    (o.warn ?? o.say)(err);
  }
  return { kind: 'signed-op', uuid: target.uuid, name: target.name, opId: body.id, delivery, failed: formatted.failed, out: out + err };
}
