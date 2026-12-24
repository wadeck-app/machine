import {
  TOPIC_PATTERN,
  applyMessageRight,
  keyId,
  messageRightsWidenings,
  quorumK,
  resolveMachineRef,
  signMessageRights,
  type MessageRightsBody,
  type SignedMessageRights,
} from '@wadeck-app/machine-core';
import { readAdminPin, type Prompt } from './admin.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { networkAliasMap } from './aliasesStore.js';
import { adminMachineIdentity, requireAdminKeyFile } from './distribute.js';
import { loadNetwork, trustedRegistrations } from './network.js';
import { messageRightsFile, installMessageRights, readMessageRights } from './messageRightsStore.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';

// `machine admin message-rights` (distributed-mode.md step 5): who may send which topic to which machine, and the quorum K of task claims. Admin-signed (hard rule 4):
// the signature is the only way a right appears or widens; a message never grants one. The manifest is stored on THIS machine only: sending it to the others
// (a document kind, step 6) does not exist yet, and the output says so.

export type MessageRightsAction =
  | { kind: 'list' }
  | { kind: 'allow' | 'remove'; topic: string; origin: string; receiver: string }
  | { kind: 'k'; k: number };

export interface MessageRightsOptions {
  action: MessageRightsAction;
  prompt: Prompt;
  say: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
}

export interface MessageRightsResult {
  out: string;
  /** Absent for `list`, and when nothing changed. */
  signed?: SignedMessageRights;
}

const NOT_DISTRIBUTED = 'stored on this machine only: sending the manifest to the other machines is not built yet, so no other machine honours it';

/** Name, alias, uuid or unique prefix of a trusted machine, or this machine by its name. */
function resolveMachine(configDir: string, reference: string, now: number, self: { uuid: string; name: string }): { uuid: string; name: string } {
  const wanted = reference.toLowerCase();
  if (wanted === self.uuid || wanted === self.name.toLowerCase()) return self;
  const network = loadNetwork(configDir, now);
  const resolved = resolveMachineRef(reference, network.directory.machines(), networkAliasMap(configDir));
  if (!resolved.ok) throw new UnresolvedReferenceError(`${resolved.message} (message-rights takes machines this one trusts, or this machine; \`machine status\` lists them)`);
  return { uuid: resolved.uuid, name: network.directory.find(resolved.uuid)?.name ?? resolved.uuid };
}

export async function runMessageRights(configDir: string, o: MessageRightsOptions): Promise<MessageRightsResult> {
  const self = adminMachineIdentity(configDir);
  const pin = readAdminPin(configDir).adminPublicKey;
  const now = o.now();
  const names = new Map<string, string>();
  const nameOf = (uuid: string): string => names.get(uuid) ?? loadNetwork(configDir, now).directory.find(uuid)?.name ?? uuid;
  if (self !== null) names.set(self.uuid, self.name);
  const networkSize = trustedRegistrations(configDir, now).length + 1;
  const current = readMessageRights(configDir, pin);

  if (o.action.kind === 'list') {
    if (current === undefined) {
      return { out: `no message-rights manifest is held here (${messageRightsFile(configDir)} does not exist): every application message is refused. On the admin machine: machine admin message-rights k ${Math.min(2, networkSize)}, then machine admin message-rights allow <topic> <origin> <receiver>\n` };
    }
    const b = current.body;
    const lines = b.rights.map((e) => `  ${nameOf(e.origin)} -> ${nameOf(e.receiver)}: ${e.topics.join(', ')}`);
    return { out: `message rights (serial ${b.serial}), K = ${b.k} of ${networkSize} machines\n${lines.length > 0 ? lines.join('\n') : '  no right is allowed'}\n` };
  }

  requireAdminKeyFile(configDir);
  if (self === null) throw new Error('this machine has no identity (run `machine init`): it cannot sign the message rights');

  let k = current?.body.k;
  let rights = current?.body.rights ?? [];
  let summary: string;
  if (o.action.kind === 'k') {
    // Same bounds as the signed body; the machine count is checked here, where it is known.
    const check = quorumK({ k: o.action.k } as MessageRightsBody, networkSize);
    if (!check.ok) throw new Error(`${check.cause}. Fix: ${check.fix}`);
    k = o.action.k;
    summary = `K = ${k}`;
  } else {
    if (k === undefined) throw new Error(`no K is set yet: choose the quorum of task claims first with \`machine admin message-rights k <1..${networkSize}>\` (${networkSize} machines in this network), then allow the right`);
    if (!TOPIC_PATTERN.test(o.action.topic)) throw new Error(`topic ${JSON.stringify(o.action.topic)} is not valid: it must match ${TOPIC_PATTERN} (lower case letters, digits, '.', '_', '-', at most 64 characters)`);
    const origin = resolveMachine(configDir, o.action.origin, now, self);
    const receiver = resolveMachine(configDir, o.action.receiver, now, self);
    names.set(origin.uuid, origin.name);
    names.set(receiver.uuid, receiver.name);
    const next = applyMessageRight(rights, { kind: o.action.kind, receiver: receiver.uuid, origin: origin.uuid, topic: o.action.topic });
    if (JSON.stringify(next) === JSON.stringify(rights)) {
      return { out: `nothing changed: ${origin.name} ${o.action.kind === 'allow' ? 'may already send' : 'could not send'} ${o.action.topic} to ${receiver.name}; nothing was signed\n` };
    }
    rights = next;
    summary = o.action.kind === 'allow' ? `${origin.name} may send ${o.action.topic} to ${receiver.name}` : `${origin.name} may no longer send ${o.action.topic} to ${receiver.name}`;
  }
  const serial = Math.max(now, (current?.body.serial ?? 0) + 1);
  const body: MessageRightsBody = { v: 1, adminKeyId: keyId(pin), serial, issuedAt: now, k: k as number, rights };
  if (current !== undefined && JSON.stringify({ k: body.k, rights: body.rights }) === JSON.stringify({ k: current.body.k, rights: current.body.rights })) {
    return { out: `nothing changed: ${summary} is already the signed state; nothing was signed\n` };
  }
  const widened = messageRightsWidenings(current?.body, body);
  const key = await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say));
  o.say('Signing...\n');
  const signed = signMessageRights(body, key.privateKeyPkcs8);
  installMessageRights(configDir, signed, pin);
  const wideText = widened.length > 0 ? `widened (signed by the admin): ${widened.map((w) => nameWords(w, names)).join('; ')}\n` : '';
  return { out: `[ok] ${summary} (serial ${serial})\n${wideText}[warn] ${NOT_DISTRIBUTED}\n`, signed };
}

/** Widening lines carry uuids; show the names this command knows. */
function nameWords(text: string, names: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [uuid, name] of names) out = out.split(uuid).join(name);
  return out;
}
