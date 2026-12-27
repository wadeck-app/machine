import { readFileSync } from 'node:fs';
import {
  adminKeyHint,
  checkAdminKeyCopy,
  checkSharedPassphrase,
  decryptAdminKey,
  parseAdminKeyCopyText,
  reencryptAdminKey,
  SHARED_COPY_ITERATIONS,
  SHARED_PASSPHRASE_ADVISED_LENGTH,
  sharedPassphraseWarning,
  type AdminKeyEnvelope,
  type Json,
} from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin, type AdminPin, type Prompt } from './admin.js';
import { adminKeyCopyStatus, storeAdminKeyCopy } from './adminKeyCopy.js';
import { readCopyLedger } from './adminKeyCopyLedger.js';
import { copyCode, dropPendingCopy, findPendingCopy, keyFileState, KeyCopyRefusal, readPendingStore, type PendingCopy } from './adminKeyPending.js';
import { writeFileAtomic } from './fsutil.js';
import { whenText } from './humanTime.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { PromptTimeoutError } from './prompt.js';

// `machine admin key` (decision 177, WP4 and WP7): the machine that RECEIVES a copy of the encrypted admin key accepts or rejects it by hand, and the machine that
// SENDS one re-encrypts its file first and can time one unlock. Nothing here prints or logs a passphrase, the ciphertext, the salt or the iv (hard rule 8); the hint
// is shown only where the unlock itself shows it, as printable ASCII.

export interface KeyCommandOptions {
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  /** Writes one audit line (ids and results only). Resolves with a sentence when the line could NOT be written, undefined when it was. */
  audit: (entry: Record<string, Json>) => Promise<string | undefined>;
}

const printable = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');
const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
const MAX_ATTEMPTS = 3;

function senderText(configDir: string, from: string | null, now: number): string {
  if (from === null) {
    return 'a machine without an identity (the document does not name it)';
  }
  const name = ((): string | undefined => {
    try {
      return loadNetwork(configDir, now).directory.find(from)?.name;
    } catch {
      return undefined;
    }
  })();
  return name === undefined ? `${from} (not a machine this machine trusts: the document only claims it)` : `${printable(name)} (${from})`;
}

const hintOf = (file: AdminKeyEnvelope): string | undefined => {
  try {
    return adminKeyHint(file);
  } catch {
    return undefined;
  }
};

export interface PendingView {
  id: string;
  /** What a person types: the short code (letters and digits only). */
  code: string;
  from: string | null;
  adminKeyId: string;
  receivedAt: string;
  iterations: number;
  hasHint: boolean;
}

/** `machine admin key`: the copies that wait, and whether this machine holds the file. Reads only. */
export function runKeyList(configDir: string, now: number): { text: string; pending: PendingView[]; fileLine: string | undefined } {
  const { pending } = readPendingStore(configDir);
  const lines: string[] = [];
  if (pending.length === 0) {
    lines.push('no admin key copy is waiting on this machine');
  } else {
    lines.push(`${pending.length} admin key copy(ies) waiting (nothing is stored until you accept):`);
    for (const p of pending) {
      lines.push(`  ${copyCode(p)}  from ${senderText(configDir, p.from, now)}  received ${whenText(p.receivedAt, now)}  key ${printable(p.adminKeyId)}  ${p.file.kdf.iterations} KDF iterations`);
    }
    lines.push('  accept: machine admin key accept [<code>]   reject: machine admin key reject [<code>]   (no code: pick from the list)');
  }
  const status = adminKeyCopyStatus(configDir);
  return {
    text: `${[...lines, ...(status === undefined ? [] : [status.text])].join('\n')}\n`,
    pending: pending.map((p) => ({ id: p.id, code: copyCode(p), from: p.from, adminKeyId: p.adminKeyId, receivedAt: iso(p.receivedAt), iterations: p.file.kdf.iterations, hasHint: hintOf(p.file) !== undefined })),
    fileLine: status?.text,
  };
}

async function audited(o: KeyCommandOptions, entry: Record<string, Json>): Promise<void> {
  const warning = await o.audit(entry);
  if (warning !== undefined) {
    o.say(`[warn] ${warning}\n`);
  }
}

/** The sender as a person knows it: the machine name when this machine trusts it, else the uuid the document claims. */
function senderName(configDir: string, from: string | null, now: number): string {
  if (from === null) {
    return 'a machine without an identity';
  }
  try {
    const name = loadNetwork(configDir, now).directory.find(from)?.name;
    if (name !== undefined) {
      return `"${printable(name)}"`;
    }
  } catch {
    // The network cannot be read: the uuid below is the only fact there is.
  }
  return `${from} (not a machine this machine trusts)`;
}

const ownName = (configDir: string): string => {
  try {
    return readMachine(configDir).name;
  } catch {
    return '<this machine>';
  }
};

/** One line per waiting copy for the picker and the single-copy question. */
const copyLine = (configDir: string, copy: PendingCopy, now: number): string => `from ${senderName(configDir, copy.from, now)}, received ${whenText(copy.receivedAt, now)}, code ${copyCode(copy)}`;

/** A visible question; no terminal is a refusal that names the explicit command (the caller says which). */
async function askVisible(o: KeyCommandOptions, label: string, whenNoTerminal: () => KeyCopyRefusal): Promise<string> {
  try {
    return await o.ask(label);
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw whenNoTerminal();
  }
}

/**
 * The copy a `machine admin key accept|reject` acts on. With a reference: that copy. Without: the only waiting copy, or the one picked by NUMBER from a numbered list
 * (nobody has to copy an id), or a refusal that says what to do when none waits. `confirmed` is true when a question here already took the decision of the person.
 */
async function chooseCopy(configDir: string, reference: string | undefined, verb: 'accept' | 'reject', o: KeyCommandOptions): Promise<{ copy: PendingCopy; picked: boolean }> {
  if (reference !== undefined) {
    return { copy: findPendingCopy(configDir, reference, verb), picked: false };
  }
  const { pending } = readPendingStore(configDir);
  if (pending.length === 0) {
    throw new KeyCopyRefusal('no admin key copy is waiting on this machine', `ask the sender to run \`machine admin share-key --to ${ownName(configDir)}\` on the machine that holds the admin key`);
  }
  const now = o.now();
  if (pending.length === 1) {
    return { copy: pending[0] as PendingCopy, picked: false };
  }
  o.say(`${pending.length} admin key copies are waiting on this machine:\n${pending.map((p, i) => `  ${i + 1}  ${copyLine(configDir, p, now)}`).join('\n')}\n`);
  const noTerminal = (): KeyCopyRefusal =>
    new KeyCopyRefusal(`no terminal to pick a copy. Nothing was changed; ${pending.length} copies are still waiting`, `run \`machine admin key ${verb} <code>\` with one of the codes above, or run \`machine admin key ${verb}\` in a terminal window`);
  const answer = (await askVisible(o, `Which copy do you want to ${verb}? Type its number (1-${pending.length}), Enter to cancel: `, noTerminal)).trim();
  if (answer.length === 0) {
    throw new KeyCopyRefusal(`no copy chosen: nothing was changed; ${pending.length} copies are still waiting`, `run \`machine admin key ${verb}\` again and type a number from 1 to ${pending.length}`);
  }
  const index = /^\d{1,3}$/.test(answer) ? Number(answer) : 0;
  if (index < 1 || index > pending.length) {
    throw new KeyCopyRefusal(`"${printable(answer).slice(0, 40)}" is not a number from 1 to ${pending.length}: nothing was changed`, `run \`machine admin key ${verb}\` again and type one of 1 to ${pending.length}, or name the copy with its code: machine admin key ${verb} <code>`);
  }
  return { copy: pending[index - 1] as PendingCopy, picked: true };
}

/**
 * `machine admin key accept [<code>]`: pick the copy (the only one, a numbered choice, or the code given), show what arrived, ask y/N, test the passphrase if it is typed, store the file
 * without overwriting, remove the pending copy.
 */
export async function runKeyAccept(configDir: string, reference: string | undefined, o: KeyCommandOptions): Promise<void> {
  const pin = readAdminPin(configDir);
  const { copy } = await chooseCopy(configDir, reference, 'accept', o);
  const code = copyCode(copy);
  let file: AdminKeyEnvelope;
  try {
    // Checked again now: the pin may have changed since the copy arrived.
    file = checkAdminKeyCopy(copy.file, pin.adminPublicKey);
  } catch (e) {
    throw new KeyCopyRefusal(`${(e as Error).message}. The waiting copy ${code} was KEPT, nothing was stored`, `machine admin key reject ${code}`);
  }
  const held = keyFileState(configDir, file);
  if (held.state === 'same') {
    dropPendingCopy(configDir, copy.id);
    o.say(`[ok] this machine already holds exactly this file (${adminKeyFile(configDir)}): the waiting copy was removed, nothing else changed\n`);
    return;
  }
  if (held.state !== 'absent') {
    throw new KeyCopyRefusal(
      `this machine already holds an encrypted admin key file ${held.reason !== undefined ? `that ${held.reason}` : 'with other bytes than this copy'} (${adminKeyFile(configDir)}): it was KEPT and nothing was stored (a copy never overwrites). The copy ${code} is still waiting`,
      `machine admin key reject ${code}, or move your file away and accept again`,
    );
  }
  const hint = hintOf(file);
  o.say(
    [
      `An encrypted copy of the admin key was sent to this machine:`,
      `  code        ${code}`,
      `  from        ${senderText(configDir, copy.from, o.now())}`,
      `  received    ${whenText(copy.receivedAt, o.now())}`,
      `  admin key   ${printable(copy.adminKeyId)} (the one this machine pins)`,
      `  protection  PBKDF2-SHA256, ${file.kdf.iterations} iterations, AES-256-GCM`,
      ...(hint !== undefined ? [`  hint        ${printable(hint)} (written by whoever holds the file: a reminder, not a proof)`] : []),
      `  it will be written to ${adminKeyFile(configDir)}`,
      'Storing it lets this machine sign (approve, allow, invite) for the whole network to anyone who knows the passphrase. It is not tested unless you type the passphrase next.',
      '',
      '',
    ].join('\n'),
  );
  const answer = await askVisible(o, 'Store this copy on this machine? [y/N] ', () => new KeyCopyRefusal(`no terminal to confirm. Nothing was stored; the copy ${code} is still waiting`, `run \`machine admin key accept ${code}\` in a terminal window`));
  if (!/^\s*(y|yes)\s*$/i.test(answer)) {
    throw new KeyCopyRefusal(`not accepted: nothing was stored. The copy ${code} is still waiting`, `machine admin key accept ${code} stores it, machine admin key reject ${code} removes it`);
  }
  const typed = await o.prompt(`${hint !== undefined ? `Hint: ${printable(hint)}\n` : ''}Admin passphrase, to test the copy (Enter to skip the test): `);
  let tested = false;
  if (typed.length === 0) {
    o.say('[warn] the copy was not tested: if the passphrase of this file is not the one you know, you will only find out at the first signature\n');
  } else {
    try {
      const pair = decryptAdminKey(file, typed);
      pair.privateKeyPkcs8.fill(0);
      tested = true;
    } catch (e) {
      throw new KeyCopyRefusal(
        `${(e as Error).message}. The copy ${code} is still waiting, nothing was stored: it may be damaged, or the passphrase is not the one of this file`,
        `run \`machine admin key accept ${code}\` again with the passphrase of this file, or \`machine admin key reject ${code}\` to remove the copy`,
      );
    }
  }
  const outcome = storeAdminKeyCopy(configDir, file, pin);
  if (outcome.kind !== 'stored' && outcome.kind !== 'already-here') {
    throw new KeyCopyRefusal(`the copy could not be stored (${outcome.kind}${'reason' in outcome ? `: ${outcome.reason}` : ''}). It is still waiting`, `fix the cause, then run \`machine admin key accept ${code}\` again`);
  }
  dropPendingCopy(configDir, copy.id);
  o.say(`[ok] encrypted admin key stored: ${adminKeyFile(configDir)}${tested ? ' (the passphrase opens it)' : ' (the passphrase was not tested)'}. This machine can now approve, allow and invite when the passphrase is typed\n`);
  await audited(o, { event: 'admin-key-copy-accepted', id: copy.id, adminKeyId: copy.adminKeyId, tested });
}

/**
 * `machine admin key reject [<code>]`: remove a waiting copy. With a code it acts at once (the person named it). Without one, the copy is picked as in `accept` and a
 * y/N confirms it (nothing named it). Nothing is stored and the key file is never touched.
 */
export async function runKeyReject(configDir: string, reference: string | undefined, o: KeyCommandOptions): Promise<void> {
  const { copy, picked } = await chooseCopy(configDir, reference, 'reject', o);
  const code = copyCode(copy);
  if (reference === undefined) {
    const lead = picked ? '' : `One admin key copy is waiting: ${copyLine(configDir, copy, o.now())}.\n`;
    if (lead.length > 0) {
      o.say(lead);
    }
    const answer = await askVisible(o, `Reject the copy ${picked ? `${code} ` : ''}from ${senderName(configDir, copy.from, o.now())}? [y/N] `, () => new KeyCopyRefusal(`no terminal to confirm. Nothing was removed; the copy ${code} is still waiting`, `run \`machine admin key reject ${code}\` (naming the copy needs no question)`));
    if (!/^\s*(y|yes)\s*$/i.test(answer)) {
      throw new KeyCopyRefusal(`not rejected: nothing was removed. The copy ${code} is still waiting`, `machine admin key reject ${code} removes it, machine admin key accept ${code} stores it`);
    }
  }
  dropPendingCopy(configDir, copy.id);
  o.say(`[ok] the waiting copy ${code} was rejected and removed; the key file of this machine was not touched. The sender can send it again (it asks for nothing here until you accept)\n`);
  await audited(o, { event: 'admin-key-copy-rejected', id: copy.id, adminKeyId: copy.adminKeyId });
}

function readOwnKeyFile(configDir: string, pin: AdminPin): AdminKeyEnvelope {
  const file = adminKeyFile(configDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`no encrypted admin key on this machine (${file} does not exist): run this on a machine that holds it, or accept a copy first (\`machine admin key\`)`);
    }
    throw new Error(`cannot read ${file}: ${(e as Error).message}`);
  }
  return parseAdminKeyCopyText(text, pin.adminPublicKey);
}

const hintLine = (file: AdminKeyEnvelope): string => {
  const hint = hintOf(file);
  return hint === undefined ? '' : `Hint: ${printable(hint)}\n`;
};

/** The example of a valid KIND of passphrase shown before the first prompt (it is public: the text says not to use it). Tested against `checkSharedPassphrase`. */
export const PASSPHRASE_EXAMPLE = 'maple river stone lamp 4821';

/** The rule and the advice for a shared file, said BEFORE the first new-passphrase prompt (not after a refused attempt). Nothing here is a refusal beyond the general 12 characters. */
export const sharedPassphraseRule = (): string =>
  `Choose the new passphrase, or press Enter to keep the current one. The minimum is 12 characters; ${SHARED_PASSPHRASE_ADVISED_LENGTH} or more, or a generated one, is advised for a file that is copied (a stolen copy can be guessed offline). A sentence of unrelated words and a number works well, for example "${PASSPHRASE_EXAMPLE}" (do not use this one).`;

/** Time of one unlock at `iterations`, scaled to `target` (PBKDF2 time grows in proportion to the iterations). One place for `machine admin key measure` and `share-key`. */
export const estimateUnlockMs = (milliseconds: number, iterations: number, target: number = SHARED_COPY_ITERATIONS): number => Math.round((milliseconds * target) / iterations);

export interface ReencryptExtra {
  /** KDF iterations of the new file (default `SHARED_COPY_ITERATIONS`; tests lower it). */
  iterations?: number;
  /** The current passphrase when the caller has just checked it (`share-key`): it is not asked again. */
  currentPassphrase?: string;
  /** `rule`: only the passphrase rule is said (the caller explained the rest). Default `full`. */
  intro?: 'full' | 'rule';
}

/**
 * `machine admin key reencrypt` (OQ-2 option b): the same key under a new passphrase (or the same one) and the shared iteration count. It runs before the first
 * copy leaves this machine (`share-key` offers it itself). The new file is opened once before it replaces the old one, atomically: a crash keeps one or the other.
 * Returns the new passphrase so that `share-key` can go on without asking it a second time (it lives in memory only).
 */
export async function runKeyReencrypt(configDir: string, o: Pick<KeyCommandOptions, 'prompt' | 'say' | 'now'>, extra: ReencryptExtra = {}): Promise<string> {
  const pin = readAdminPin(configDir);
  const current = readOwnKeyFile(configDir, pin);
  const iterations = extra.iterations ?? SHARED_COPY_ITERATIONS;
  if (extra.intro !== 'rule') {
    o.say(
      [
        `Re-encrypting ${adminKeyFile(configDir)}: the same admin key under a new passphrase (or the same one) and ${iterations} KDF iterations (now ${current.kdf.iterations}).`,
        'A copy of this file keeps the passphrase and the cost it has when it leaves, so this is done before the first copy is sent. Copies already sent are NOT changed. If you choose a new passphrase, the current one no longer opens this file afterwards.',
        '',
        '',
      ].join('\n'),
    );
  }
  o.say(`${sharedPassphraseRule()}\n\n`);
  const old = extra.currentPassphrase ?? (await o.prompt(`${hintLine(current)}Current admin passphrase: `));
  try {
    // Fail fast on a wrong current passphrase, before a new one is asked.
    decryptAdminKey(current, old).privateKeyPkcs8.fill(0);
  } catch (e) {
    throw new Error(`${(e as Error).message}. The file was not changed`);
  }
  let chosen: string | undefined;
  let reason = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS && chosen === undefined; attempt++) {
    const first = await o.prompt('New admin passphrase (Enter keeps the current one): ');
    // Enter keeps the current passphrase: no second typing, nothing to confirm.
    if (first.length === 0) {
      chosen = old;
      continue;
    }
    const check = checkSharedPassphrase(first);
    if (!check.ok) {
      reason = check.message;
      o.say(`[warn] ${reason}. Try again (attempt ${attempt} of ${MAX_ATTEMPTS} used)\n`);
      continue;
    }
    if ((await o.prompt('Confirm new passphrase: ')) !== first) {
      reason = 'the two passphrases do not match';
      o.say(`[warn] ${reason}. Try again (attempt ${attempt} of ${MAX_ATTEMPTS} used)\n`);
      continue;
    }
    chosen = first;
  }
  if (chosen === undefined) {
    throw new Error(`${reason}. The file was not changed: run the command again`);
  }
  const kept = chosen === old;
  const warning = sharedPassphraseWarning(chosen);
  if (warning !== undefined) {
    o.say(`[warn] ${warning}\n`);
  }
  const next = reencryptAdminKey(current, old, chosen, { iterations });
  writeFileAtomic(adminKeyFile(configDir), `${JSON.stringify(next, null, 2)}\n`, 0o600);
  o.say(
    kept
      ? `[ok] ${adminKeyFile(configDir)} re-encrypted: ${next.kdf.iterations} KDF iterations, the passphrase is unchanged\n`
      : `[ok] ${adminKeyFile(configDir)} re-encrypted: ${next.kdf.iterations} KDF iterations, the new passphrase. The old passphrase no longer opens this file. Keep the new one: nothing else holds it\n`,
  );
  if (!kept && hintOf(next) !== undefined) {
    o.say('the hint was kept: check that it still reminds you of the NEW passphrase\n');
  }
  const holders = readCopyLedger(configDir);
  if (holders.length > 0) {
    o.say(
      `[warn] ${holders.map((h) => `${printable(h.name)} (sent ${iso(h.at)} via ${h.via})`).join(', ')} hold an older copy of this file: it keeps the OLD passphrase and ${current.kdf.iterations} iterations, this change does not reach it. If one of them is stolen or untrusted, re-initialize (new \`machine admin init\`, enroll every machine again)\n`,
    );
  }
  return chosen;
}

/**
 * `machine admin key measure`: ONE unlock of this file, timed, to fix `SHARED_COPY_ITERATIONS` from a measure and not from a guess. One derivation: it does not loop and does
 * not load the machine. The passphrase is typed at the prompt like every unlock. A failed unlock prints no time.
 */
export async function runKeyMeasure(
  configDir: string,
  o: { prompt: Prompt; say: (text: string) => void; clock?: () => number },
): Promise<{ iterations: number; milliseconds: number }> {
  const pin = readAdminPin(configDir);
  const file = readOwnKeyFile(configDir, pin);
  const clock = o.clock ?? ((): number => performance.now());
  const typed = await o.prompt(`${hintLine(file)}Admin passphrase (one unlock is timed, nothing is signed): `);
  const start = clock();
  try {
    decryptAdminKey(file, typed).privateKeyPkcs8.fill(0);
  } catch (e) {
    throw new Error(`${(e as Error).message} (${adminKeyFile(configDir)}): no time is reported for a failed unlock`);
  }
  const milliseconds = Math.round(clock() - start);
  const iterations = file.kdf.iterations;
  const estimate = estimateUnlockMs(milliseconds, iterations);
  o.say(
    [
      `one unlock took ${milliseconds} ms on this machine (PBKDF2-SHA256, ${iterations} iterations, one derivation, node in this process).`,
      `At SHARED_COPY_ITERATIONS (${SHARED_COPY_ITERATIONS}) the same unlock would take about ${estimate} ms: PBKDF2 time grows in proportion to the iterations (an estimate, run this again after \`machine admin key reencrypt\` for the real figure).`,
      'The final iteration count is not fixed: choose it from the slowest machine that must unlock the file (an unlock in the browser page may be slower than this one: not measured here), then change SHARED_COPY_ITERATIONS in machine-core/src/adminKeyShare.ts. A copy already sent keeps the cost it had.',
      '',
    ].join('\n'),
  );
  return { iterations, milliseconds };
}
