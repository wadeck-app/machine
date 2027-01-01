import { buildNoticeRecipients } from '@wadeck-app/machine-webcrypto';
import type { SignedNoticeRecipients, SignedRegistration } from '@wadeck-app/machine-core';
import { stagedApi, withFailureReport } from './adminFailure.js';
import { assertPinnedKey, trackSigning, withSignerOrKey, type AllowApi } from './allowFlow.js';
import { canRetryFromPage } from './deliveryOutcome.js';
import { postDeliveryRetry } from './deliveryRetry.js';
import { distributionOf, hasDeliveryShape, isObject, type PageDistribution } from './pageDelivery.js';

// The list of machines that receive request notices, from the page without React (request-notices.md, decisions 83 and 84; admin-ui.md). What `machine admin notify-to
// <machine>...` does, with the admin key unlocked ONLY in this page (the passphrase, or the key the page holds, decision 92) for ONE change:
//
//   1. context  (sensitive GET, after the PIN): the list this machine holds, the machines that may receive notices, the registrations to send the list to.
//   2. preview  (no key): who is added and who is removed, said before the passphrase is asked.
//   3. sign     (passphrase, or the held key): the whole new list and one sealed document per trusted peer; the key is locked (or kept by the holder) before anything is posted.
//   4. post     (sensitive POST): the daemon verifies against the pinned key, keeps the list, then delivers. A failed delivery never undoes the signature.
// The list is information only: it decides who receives the notices of held requests, it is never a right.

/** The answer of the daemon command `noticeRecipientsContext`, served by `GET /notice-recipients-context`. */
export interface NoticeRecipientsContext {
  ok: true;
  adminMachine: { uuid: string; name: string };
  adminPublicKey: string;
  adminKeyId: string;
  /** The signed list this machine holds, or null when none was ever signed. */
  current: SignedNoticeRecipients | null;
  /** The machines that may receive notices: this (admin) machine first, then the trusted peers. */
  machines: Array<{ uuid: string; name: string }>;
  /** The registrations of the machines the list is sent to (the trusted peers, not the admin machine). */
  recipients: SignedRegistration[];
  /** At most this many recipients (machine-core MAX_NOTICE_RECIPIENTS). */
  max: number;
}

const unexpected = (what: string): Error =>
  new Error(`the module backend sent an unexpected answer for ${what}: the page and the module are not the same version: update the machine module (\`app-core-cli update\`) and reload the page`);

const isRegistration = (v: unknown): v is SignedRegistration => isObject(v) && isObject(v['body']) && typeof v['signature'] === 'string';

function asContext(raw: unknown): NoticeRecipientsContext {
  const what = 'the notice recipients context';
  if (!isObject(raw) || raw['ok'] !== true || !isObject(raw['adminMachine']) || typeof raw['adminMachine']['uuid'] !== 'string' || typeof raw['adminPublicKey'] !== 'string' || typeof raw['adminKeyId'] !== 'string') {
    throw unexpected(what);
  }
  const current = raw['current'];
  if (current !== null && !(isObject(current) && isObject(current['body']) && Array.isArray(current['body']['recipients']) && typeof current['signature'] === 'string')) {
    throw unexpected(what);
  }
  const machines = raw['machines'];
  if (!Array.isArray(machines) || !machines.every((m) => isObject(m) && typeof m['uuid'] === 'string' && typeof m['name'] === 'string')) {
    throw unexpected(what);
  }
  if (!Array.isArray(raw['recipients']) || !raw['recipients'].every(isRegistration)) {
    throw unexpected(`${what} (the machines to inform are missing)`);
  }
  if (typeof raw['max'] !== 'number') {
    throw unexpected(what);
  }
  return raw as unknown as NoticeRecipientsContext;
}

/** The PIN first (so it is asked before anything is shown), then the context. */
export async function loadNoticeRecipientsContext(api: AllowApi): Promise<NoticeRecipientsContext> {
  await api.elevate();
  return asContext(await api.get('/notice-recipients-context'));
}

export interface NoticeChangePreview {
  added: Array<{ uuid: string; name: string }>;
  removed: Array<{ uuid: string; name: string }>;
  kept: Array<{ uuid: string; name: string }>;
  changed: boolean;
  /** Why this selection cannot be signed (cause and fix). Absent when it can. */
  problem?: string;
}

/** What the selection changes against the list this machine holds, or why it is refused. Signs nothing. Names follow the order of `context.machines`. */
export function previewNoticeChange(context: NoticeRecipientsContext, selected: string[]): NoticeChangePreview {
  const known = new Map(context.machines.map((m) => [m.uuid, m.name]));
  const now = new Set(selected);
  const before = new Set(context.current?.body.recipients ?? []);
  const pick = (test: (uuid: string) => boolean): Array<{ uuid: string; name: string }> => context.machines.filter((m) => test(m.uuid)).map((m) => ({ uuid: m.uuid, name: m.name }));
  const added = pick((u) => now.has(u) && !before.has(u));
  const removed = pick((u) => !now.has(u) && before.has(u));
  const kept = pick((u) => now.has(u) && before.has(u));
  // A recipient the list holds that this machine no longer knows (revoked since) leaves the list too: it is not shown by name, but it is a change.
  const gone = [...before].filter((u) => !known.has(u) && !now.has(u));
  const changed = added.length > 0 || removed.length > 0 || gone.length > 0;
  const unknown = selected.find((u) => !known.has(u));
  let problem: string | undefined;
  if (unknown !== undefined) {
    problem = `${unknown} is not a machine this one trusts (and not this machine): a recipient must be this machine or a trusted peer. Reload the page and try again`;
  } else if (now.size > context.max) {
    problem = `a list holds at most ${context.max} recipients, ${now.size} are selected: untick some, or choose fewer machines`;
  }
  return { added, removed, kept, changed, ...(problem === undefined ? {} : { problem }) };
}

export interface NoticeRecipientsResult {
  serial: number;
  /** The recipients of the new list, by name. */
  recipients: Array<{ uuid: string; name: string }>;
  distribution: PageDistribution;
  /** Sends again what was not delivered, WITHOUT the passphrase. Present only when the delivery is `partial`. Rejects with the sentence of whoever refused. */
  retryDelivery?: () => Promise<PageDistribution>;
}

export interface NoticeRecipientsHooks {
  /** The signatures are made and the key is locked or kept: the one event that happens before the network. */
  onSigned?: () => void;
}

/** The key the daemon keeps the documents of the list under for a retry: machine-core NOTICE_RECIPIENTS_SUBJECT_UUID (a value import of machine-core cannot be bundled for the browser; a test keeps them equal). */
export const NOTICE_RECIPIENTS_SUBJECT_UUID = '00000000-0000-4000-8000-0000000b07ce';

/** The terminal command that signs and sends the same list (it asks the admin passphrase). */
export const noticeRetryCommand = (names: string[]): string => `machine admin notify-to ${names.join(' ')}`.trimEnd();

/**
 * Sign the whole new list and the documents with the admin key (`passphrase`, or null for the key this page holds), then post. Throws with the actionable sentence of whoever
 * refused (a selection the preview refuses, a locked key, a wrong passphrase, another key than the pinned one, the module, the daemon: each says that nothing was installed). A delivery
 * that fails AFTER the daemon kept the list is part of the result, never a throw.
 */
export function signAndSetNoticeRecipients(api: AllowApi, context: NoticeRecipientsContext, selected: string[], passphrase: string | null, now: number, hooks: NoticeRecipientsHooks = {}): Promise<NoticeRecipientsResult> {
  // A refusal anywhere (the selection, the key, the passphrase, the module, the daemon) leaves ONE audit line (decision 125); the error is thrown again, with its note.
  return trackSigning(() => withFailureReport(api, { action: 'notice-recipients' }, (at) => signNow(stagedApi(api, at), context, selected, passphrase, now, hooks)));
}

async function signNow(api: AllowApi, context: NoticeRecipientsContext, selected: string[], passphrase: string | null, now: number, hooks: NoticeRecipientsHooks): Promise<NoticeRecipientsResult> {
  // Refused before the key is even read: a selection no machine would accept, or that changes nothing, is never signed.
  const preview = previewNoticeChange(context, selected);
  if (preview.problem !== undefined) {
    throw new Error(`${preview.problem}. Nothing was signed`);
  }
  if (!preview.changed) {
    throw new Error('the selected machines are already the list of notice recipients: nothing to sign');
  }
  const built = await withSignerOrKey(api, passphrase, context, async (key) => {
    assertPinnedKey(key, context);
    return buildNoticeRecipients({
      adminPrivateKey: key.privateKey,
      adminPublicKey: key.publicKey,
      adminUuid: context.adminMachine.uuid,
      current: context.current,
      recipients: selected,
      machines: context.machines,
      registrations: context.recipients,
      now,
    });
  });
  hooks.onSigned?.();

  const chosen = context.machines.filter((m) => selected.includes(m.uuid));
  const names = chosen.map((m) => m.name);
  const fallbackRetry = noticeRetryCommand(names);
  const answer = await api.post('/notice-recipients', { signed: built.signed, documents: built.documents });
  if (!hasDeliveryShape(answer)) {
    throw new Error(
      `the module backend sent an unexpected answer for the notice recipients (the list of machines is missing: an older module or daemon): the page and the module are not the same version. The list may already be installed on this machine: reload the Machines page to see who receives notices, update the machine module (\`app-core-cli update\`), then run \`${fallbackRetry}\` in a terminal to tell the other machines`,
    );
  }
  const retry = typeof answer['retry'] === 'string' ? answer['retry'] : fallbackRetry;
  const said = `Request notices now go to ${names.length === 0 ? 'nobody' : names.join(', ')}.`;
  const buildNotes = built.failures.map((f) => `[error] ${f.toName} (${f.toUuid}): ${f.kind} document not built: ${f.message}`);
  const standsNote = '[warn] the notice recipients stand: nothing was undone. A document could not be built in this page: only the terminal command can send it; it is safe to run again';
  const distribution = distributionOf({ failed: answer.failed, text: answer.text, machines: answer.machines, retry }, said, retry, buildNotes, standsNote);
  const base = { serial: built.signed.body.serial, recipients: chosen };
  if (!canRetryFromPage(distribution)) {
    return { ...base, distribution };
  }
  // The daemon holds what is left (in memory) and sends it again; the passphrase is not asked again.
  let last = distribution;
  return { ...base, distribution, retryDelivery: async () => (last = distributionOf(await postDeliveryRetry(api, NOTICE_RECIPIENTS_SUBJECT_UUID, last.machines), said, retry, [], standsNote)) };
}
